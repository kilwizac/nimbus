import { randomUUID } from 'node:crypto'
import {
  agents,
  type AgentId, type Answer, type ApplyResult, type Attachment, type HandoffSuggestion,
  type PromptContextPayload, type PromptOutcome, type Resolution, type SessionUpdate,
  type Settings, type Steer, type SubagentRun, type SubagentSpawnRequest,
  type SubagentStatus, type SubagentUpdate, type WorktreeDiffResult,
  type WorktreeInfo, type WorktreeOptions
} from '../shared/bridge'
import type { Launch } from './agents'
import type { Checkpoints } from './checkpoints'
import { extractToolLocations, hasGitHead } from './handoff'
import type { SavedSession } from './history'
import type {
  ApplySubagentToolArgs, CancelSubagentToolArgs, GetSubagentToolArgs, McpSessionContext,
  MessageSubagentToolArgs, NimbusMcpServer, NimbusMcpToolHandlers, SpawnSubagentToolArgs,
  SuggestHandoffToolArgs
} from './mcp'
import { Session, type NativeSubagentEvent } from './session'

export const MAX_SUBAGENT_DEPTH = 2
const MAX_RESULT_CHARS = 50_000
const MAX_TOUCHED_FILES = 100
const DEFAULT_WAIT_TIMEOUT_MS = 300_000

type RunPatch = Partial<Omit<SubagentRun, 'id' | 'parentThreadId'>>

export interface SubagentWorktreeManager {
  createWorktree(parentProject: string, label: string, options?: WorktreeOptions): Promise<WorktreeInfo>
  diffWorktree(worktreePath: string): Promise<WorktreeDiffResult>
  applyWorktree(worktreePath: string, resolution?: Resolution): Promise<ApplyResult>
  discardWorktree(worktreePath: string): Promise<void>
}

export interface SubagentManagerDeps {
  getLaunch: (agent: AgentId) => Launch | undefined
  worktrees: SubagentWorktreeManager
  checkpoints: Checkpoints
  mcpServer?: NimbusMcpServer
  onUpdate: (update: SubagentUpdate) => void
  onHandoffSuggestion?: (suggestion: HandoffSuggestion) => void
  onLimitsTouch?: (agent: AgentId) => void
  isProjectBusy?: (project: string, ignoreSessionId?: string) => boolean
  getParentSession?: (sessionId: string) => Session | undefined
}

export type SessionMcpHandle = (() => void) & {
  token?: string
  update: (patch: Partial<McpSessionContext>) => void
  dispose: () => void
}

export interface PromotedSubagent {
  session: Session
  worktree?: WorktreeInfo
  settings: Settings
  run: SubagentRun
  mcpHandle?: SessionMcpHandle
}

interface ManagedEntry {
  kind: 'managed'
  run: SubagentRun
  session: Session
  depth: number
  mcpHandle?: SessionMcpHandle
  activeTurn?: Promise<PromptOutcome | void>
  waiters: Set<() => void>
  turnText: string
  lastError?: string
  touchedFiles: Set<string>
  pendingReviews: Set<string>
  promoted: boolean
}

interface PersistedEntry {
  kind: 'persisted'
  run: SubagentRun
  saved: SavedSession
}

interface NativeEntry {
  kind: 'native'
  key: string
  run: SubagentRun
  parentSessionId: string
  nativeSessionId: string
  waiters: Set<() => void>
  text: string
  touchedFiles: Set<string>
}

function defaultTitle(task: string, agent: AgentId): string {
  const compact = task.replace(/\s+/g, ' ').trim()
  if (!compact) return `${agents[agent].name} subagent`
  return compact.length <= 64 ? compact : compact.slice(0, 63).trimEnd() + '…'
}

function cloneRun(run: SubagentRun): SubagentRun {
  return {
    ...run,
    ...(run.worktree && { worktree: { ...run.worktree } }),
    ...(run.usage && { usage: { ...run.usage } }),
    ...(run.touchedFiles && { touchedFiles: [...run.touchedFiles] }),
    ...(run.changes && { changes: { ...run.changes } })
  }
}

function isTerminal(status: SubagentStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled'
}

function appendCapped(current: string, delta: string): string {
  return current.length < MAX_RESULT_CHARS ? (current + delta).slice(0, MAX_RESULT_CHARS) : current
}

function buildSubagentSystemPrompt(run: SubagentRun): string {
  const lines = [
    `You are running as a Nimbus subagent ("${run.title}") delegated from a parent session.`,
    run.mode === 'read-only'
      ? 'Mode: strictly read-only. Inspect files and analyze without editing files or running mutating commands. Permission prompts are automatically declined.'
      : run.worktree
        ? `Mode: edit (isolated Git worktree on branch "${run.worktree.branch}"). Make only the requested changes inside this worktree; Nimbus handles merging them back into the parent project.`
        : 'Mode: edit (shared project directory). Keep edits tightly scoped to the assigned task and avoid touching unrelated files.',
    'Do not ask unnecessary clarifying questions unless genuinely blocked. End with a clear, concise summary of what you found or changed, referencing exact file paths and symbols.'
  ]
  return lines.join('\n')
}

function summarizeRunForMcp(run: SubagentRun, includeFullResult = false) {
  return {
    id: run.id,
    origin: run.origin,
    agent: run.agent,
    title: run.title,
    mode: run.mode,
    status: run.status,
    outcome: run.outcome,
    currentStep: run.currentStep,
    worktreeBranch: run.worktree?.branch,
    worktreeApplied: run.worktreeApplied,
    touchedFiles: run.touchedFiles ?? [],
    changes: run.changes,
    error: run.error,
    ...(includeFullResult
      ? { result: run.result ?? '' }
      : run.result
        ? { resultPreview: run.result.length <= 600 ? run.result : run.result.slice(0, 599) + '…' }
        : {})
  }
}

export class SubagentManager {
  private managed = new Map<string, ManagedEntry>()
  private persisted = new Map<string, PersistedEntry>()
  private native = new Map<string, NativeEntry>()
  private depthBySession = new Map<string, number>()

  constructor(private readonly deps: SubagentManagerDeps) {
    this.deps.mcpServer?.setHandlers(this.createMcpHandlers())
  }

  getManagedSessionIds(parentThreadId?: string): string[] {
    const ids: string[] = []
    for (const entry of [...this.managed.values(), ...this.persisted.values()]) {
      if (!parentThreadId || entry.run.parentThreadId === parentThreadId) ids.push(entry.run.id)
    }
    return ids
  }

  getSession(id: string): Session | undefined {
    return this.managed.get(id)?.session
  }

  get(id: string): SubagentRun | undefined {
    const entry = this.findEntry(id)
    return entry ? cloneRun(entry.run) : undefined
  }

  list(parentThreadId: string): SubagentRun[] {
    const items: SubagentRun[] = []
    for (const entry of this.managed.values()) {
      if (entry.run.parentThreadId === parentThreadId) items.push(cloneRun(entry.run))
    }
    for (const entry of this.persisted.values()) {
      if (entry.run.parentThreadId === parentThreadId && !this.managed.has(entry.run.id)) {
        items.push(cloneRun(entry.run))
      }
    }
    for (const entry of this.native.values()) {
      if (entry.run.parentThreadId === parentThreadId) items.push(cloneRun(entry.run))
    }
    return items.sort((a, b) => a.startedAt - b.startedAt)
  }

  hasActiveForProject(project: string, ignoreSessionId?: string, includeChildWorktrees = false): boolean {
    for (const entry of this.managed.values()) {
      if (entry.run.id === ignoreSessionId) continue
      const matchesProject = entry.run.project === project
        || (includeChildWorktrees && entry.run.worktree?.parentProject === project)
      if (matchesProject && (entry.session.running || !!entry.activeTurn)) return true
    }
    return false
  }

  markWorktreeApplied(worktreePath: string) {
    for (const entry of [...this.managed.values(), ...this.persisted.values()]) {
      if (entry.run.worktree?.path === worktreePath && !entry.run.worktreeApplied) {
        this.patchRun(entry.run, { worktreeApplied: true })
      }
    }
  }

  registerPersisted(run: SubagentRun, saved: SavedSession) {
    if (run.origin === 'native' || run.promotedThreadId || this.managed.has(run.id)) return
    this.persisted.set(run.id, {
      kind: 'persisted',
      run: cloneRun({
        ...run,
        ...(isTerminal(run.status) ? {} : { status: 'cancelled' })
      }),
      saved: { ...saved, choices: { ...saved.choices } }
    })
  }

  attachMcpToSession(
    session: Session,
    ctx: Omit<McpSessionContext, 'depth'> & { depth?: number }
  ): SessionMcpHandle {
    const mcp = this.deps.mcpServer
    if (!mcp) {
      const noop = (() => {}) as SessionMcpHandle
      noop.update = () => {}
      noop.dispose = () => {}
      return noop
    }
    const depth = ctx.depth ?? this.depthBySession.get(ctx.sessionId) ?? 0
    this.depthBySession.set(ctx.sessionId, depth)
    const { token, update: updateToken, dispose: revoke } = mcp.registerSession({ ...ctx, depth })
    session.configureOptions({
      mcpServers: capabilities => {
        const server = mcp.serverConfigFor(token, capabilities)
        return server ? [server] : []
      }
    })
    const dispose = () => {
      revoke()
      session.configureOptions({ mcpServers: undefined })
      this.depthBySession.delete(ctx.sessionId)
    }
    const update = (patch: Partial<McpSessionContext>) => {
      if (patch.depth !== undefined) this.depthBySession.set(ctx.sessionId, patch.depth)
      updateToken(patch)
    }
    return Object.assign(dispose, { token, update, dispose })
  }

  async spawn(request: SubagentSpawnRequest, parentDepth?: number): Promise<SubagentRun> {
    const resolvedParentDepth = parentDepth ?? this.depthBySession.get(request.parentSessionId) ?? 0
    if (resolvedParentDepth >= MAX_SUBAGENT_DEPTH) {
      throw new Error(`Maximum subagent nesting depth (${MAX_SUBAGENT_DEPTH}) reached.`)
    }
    const launch = this.requireLaunch(request.agent)

    const id = request.id ?? randomUUID()
    if (this.managed.has(id)) throw new Error('Subagent already exists.')

    const title = request.title?.trim() || defaultTitle(request.task, request.agent)
    const childDepth = resolvedParentDepth + 1

    let isolate = request.isolateWorktree
    let seedDirty = request.seedDirtyChanges
    if (isolate === undefined) {
      if (request.origin === 'agent' && request.mode === 'edit') {
        isolate = await hasGitHead(request.project)
        if (isolate && seedDirty === undefined) seedDirty = true
      } else {
        isolate = false
      }
    }

    let worktree: WorktreeInfo | undefined
    if (isolate) {
      worktree = await this.deps.worktrees.createWorktree(request.project, title, {
        ...(seedDirty !== undefined && { seedDirtyChanges: seedDirty })
      })
    }

    const cwd = worktree?.path ?? request.project
    const run: SubagentRun = {
      id,
      parentThreadId: request.parentThreadId,
      parentSessionId: request.parentSessionId,
      canCancel: true,
      origin: request.origin,
      agent: request.agent,
      title,
      task: request.task,
      mode: request.mode,
      status: 'starting',
      project: cwd,
      ...(worktree && { worktree }),
      startedAt: Date.now(),
      touchedFiles: []
    }

    const saved = request.choices && Object.keys(request.choices).length
      ? { choices: request.choices }
      : undefined
    const entry = this.createManagedEntry(run, launch, childDepth, saved, true)
    this.managed.set(id, entry)
    this.deps.onUpdate({ type: 'created', run: cloneRun(run) })

    entry.activeTurn = this.runTurn(entry, request.task, request.context)
    return cloneRun(run)
  }

  async awaitRun(id: string, timeoutMs = DEFAULT_WAIT_TIMEOUT_MS): Promise<{ run: SubagentRun; timedOut: boolean }> {
    const entry = this.findEntry(id)
    if (!entry) throw new Error('Subagent not found.')
    if (entry.kind === 'persisted' || isTerminal(entry.run.status) || (entry.kind === 'managed' && !entry.activeTurn)) {
      return { run: cloneRun(entry.run), timedOut: false }
    }
    return this.waitUntilSettled(entry, timeoutMs)
  }

  async message(request: Steer): Promise<PromptOutcome | void> {
    const { steered, turn } = await this.startMessage(request)
    if (steered) return undefined
    return turn
  }

  async cancel(id: string): Promise<void> {
    const managed = this.managed.get(id)
    if (managed) {
      managed.session.cancel()
      return
    }
    const native = this.findNativeEntry(id)
    if (native) {
      const parent = this.deps.getParentSession?.(native.parentSessionId)
        ?? this.managed.get(native.parentSessionId)?.session
      if (parent) await parent.cancelChild(native.nativeSessionId)
    }
  }

  async close(id: string): Promise<void> {
    const managed = this.managed.get(id)
    if (managed) {
      this.teardownManaged(managed)
      if (!managed.promoted && managed.run.worktree) {
        await this.deps.worktrees.discardWorktree(managed.run.worktree.path).catch(() => {})
      }
      if (!managed.promoted) {
        await this.deps.checkpoints.delete(id).catch(() => {})
      }
      this.deps.onUpdate({ type: 'removed', id, parentThreadId: managed.run.parentThreadId })
      return
    }

    const persisted = this.persisted.get(id)
    if (persisted) {
      this.persisted.delete(id)
      if (!persisted.run.promotedThreadId && persisted.run.worktree) {
        await this.deps.worktrees.discardWorktree(persisted.run.worktree.path).catch(() => {})
      }
      await this.deps.checkpoints.delete(id).catch(() => {})
      this.deps.onUpdate({ type: 'removed', id, parentThreadId: persisted.run.parentThreadId })
      return
    }

    const native = this.findNativeEntry(id)
    if (native) {
      this.native.delete(native.key)
      this.notifyWaiters(native)
      this.deps.onUpdate({ type: 'removed', id: native.run.id, parentThreadId: native.run.parentThreadId })
    }
  }

  // Closes and detaches any idle managed/persisted subagents bound to a worktree being discarded.
  detachWorktree(worktreePath: string): void {
    for (const entry of [...this.managed.values(), ...this.persisted.values()]) {
      if (entry.run.worktree?.path !== worktreePath && entry.run.project !== worktreePath) continue
      const parentProject = entry.run.worktree?.parentProject ?? entry.run.project
      if (entry.kind === 'managed') this.teardownManaged(entry)
      else entry.saved = { agent: entry.saved.agent, choices: entry.saved.choices, project: parentProject }
      this.patchRun(entry.run, { worktree: undefined, worktreeApplied: undefined, project: parentProject })
    }
  }

  // Closes all idle managed subagents tied to a forgotten project (or its worktrees), returning their saved state.
  closeForProject(projectPath: string): [string, SavedSession][] {
    const saved: [string, SavedSession][] = []
    for (const entry of this.managed.values()) {
      if (entry.run.project !== projectPath && entry.run.worktree?.parentProject !== projectPath) continue
      saved.push([entry.run.id, entry.session.saved])
      this.teardownManaged(entry)
    }
    for (const [id, entry] of this.persisted) {
      if (entry.run.project !== projectPath && entry.run.worktree?.parentProject !== projectPath) continue
      saved.push([id, entry.saved])
      this.persisted.delete(id)
    }
    return saved
  }

  async applyWorktree(id: string, requesterSessionId?: string, resolution?: Resolution): Promise<ApplyResult> {
    const entry = this.managed.get(id) ?? this.persisted.get(id)
    if (!entry) throw new Error('Managed subagent not found.')
    const worktree = entry.run.worktree
    if (!worktree) throw new Error('This subagent does not have an isolated Git worktree.')
    if (entry.kind === 'managed' && this.isBusy(entry)) {
      throw new Error('Wait for the subagent to finish or stop it before applying its worktree.')
    }
    if (this.deps.isProjectBusy?.(worktree.parentProject, requesterSessionId)
      || this.hasActiveForProject(worktree.parentProject, requesterSessionId)) {
      throw new Error('Another agent is working in the parent project. Wait for it to finish, or stop it first.')
    }

    const result = await this.deps.worktrees.applyWorktree(worktree.path, resolution)
    if (result.applied) this.patchRun(entry.run, { worktreeApplied: true })
    return result
  }

  promote(id: string, newThreadId: string): PromotedSubagent {
    const live = this.managed.get(id)
    let run: SubagentRun
    let session: Session
    let mcpHandle: SessionMcpHandle | undefined
    if (live) {
      if (this.isBusy(live)) {
        throw new Error('Wait for this subagent to finish or stop it before opening it as a thread.')
      }
      live.promoted = true
      this.managed.delete(id)
      // Preserve the live ACP session's existing MCP token and update its context in place.
      live.mcpHandle?.update({ threadId: newThreadId, depth: 0, readOnly: false })
      live.session.configureOptions({ permissionPolicy: 'ask', reviewSource: undefined })
      ;({ run, session, mcpHandle } = live)
    } else {
      const persisted = this.persisted.get(id)
      if (!persisted) throw new Error('Managed subagent not found.')
      const launch = this.requireLaunch(persisted.saved.agent)
      this.persisted.delete(id)
      run = persisted.run
      session = new Session(
        persisted.saved.agent,
        persisted.saved.project,
        launch,
        () => {},
        persisted.saved,
        { permissionPolicy: 'ask' }
      )
      mcpHandle = this.deps.mcpServer?.running
        ? this.attachMcpToSession(session, {
          sessionId: id,
          threadId: newThreadId,
          agent: persisted.saved.agent,
          project: persisted.saved.project,
          depth: 0,
          readOnly: false
        })
        : undefined
    }
    this.depthBySession.set(id, 0)
    this.patchRun(run, { promotedThreadId: newThreadId })
    if (live) this.notifyWaiters(live)
    return {
      session,
      worktree: run.worktree ? { ...run.worktree } : undefined,
      settings: session.settingsValue,
      run: cloneRun(run),
      mcpHandle
    }
  }

  answerReview(sessionId: string, requestId: string, answer: Answer): boolean {
    const entry = this.managed.get(sessionId)
    if (!entry) return false
    entry.session.answer(requestId, answer)
    return true
  }

  suggestHandoff(ctx: McpSessionContext, args: SuggestHandoffToolArgs): HandoffSuggestion {
    const suggestion: HandoffSuggestion = {
      id: randomUUID(),
      threadId: ctx.threadId,
      sessionId: ctx.sessionId,
      fromAgent: ctx.agent,
      ...(args.targetAgent && { targetAgent: args.targetAgent }),
      ...(args.mode && { mode: args.mode }),
      goal: args.goal,
      reason: args.reason,
      ...(args.isolateWorktree !== undefined && { isolateWorktree: args.isolateWorktree }),
      ...(args.seedDirtyChanges !== undefined && { seedDirtyChanges: args.seedDirtyChanges }),
      ...(args.brief && { brief: args.brief }),
      createdAt: Date.now()
    }
    this.deps.onHandoffSuggestion?.(suggestion)
    return suggestion
  }

  handleNativeEvent(
    parentThreadId: string,
    parentSessionId: string,
    agent: AgentId,
    parentProject: string,
    event: NativeSubagentEvent
  ) {
    const key = `${parentSessionId}:${event.sessionId}`
    let entry = this.native.get(key)
    let created = false
    if (!entry) {
      entry = {
        kind: 'native',
        key,
        parentSessionId,
        nativeSessionId: event.sessionId,
        waiters: new Set(),
        text: '',
        touchedFiles: new Set(),
        run: {
          id: event.sessionId,
          parentThreadId,
          parentSessionId,
          nativeSessionId: event.sessionId,
          origin: 'native',
          agent,
          title: `${agents[agent].name} subagent`,
          task: '',
          mode: 'edit',
          status: 'running',
          project: parentProject,
          startedAt: Date.now(),
          touchedFiles: []
        }
      }
      this.native.set(key, entry)
      created = true
    }

    const patch: RunPatch = {}

    if (event.type === 'reference') {
      if (entry.run.parentToolCallId !== event.toolCallId) patch.parentToolCallId = event.toolCallId
      Object.assign(entry.run, patch)
      if (created) this.deps.onUpdate({ type: 'created', run: cloneRun(entry.run) })
      else if (Object.keys(patch).length) this.patchRun(entry.run, patch)
      return
    }

    if (event.type === 'status') {
      let terminal = false
      if (event.title && event.title !== entry.run.title) patch.title = event.title
      if (event.description && event.description !== entry.run.task) {
        patch.task = event.description
        if ((patch.title ?? entry.run.title) === `${agents[agent].name} subagent`) {
          patch.title = defaultTitle(event.description, agent)
        }
      }
      if (event.cwd && event.cwd !== entry.run.project) patch.project = event.cwd
      if (event.canCancel !== undefined && event.canCancel !== entry.run.canCancel) patch.canCancel = event.canCancel
      if (event.state) {
        const nextStatus: SubagentStatus =
          event.state === 'running' ? 'running'
            : event.state === 'requires_action' ? 'waiting'
            : event.state === 'idle'
              ? event.stopReason === 'cancelled' ? 'cancelled'
                : event.stopReason === 'error' ? 'failed'
                : 'completed'
              : entry.run.status
        if (nextStatus !== entry.run.status) patch.status = nextStatus
        if (isTerminal(nextStatus)) {
          terminal = true
          patch.finishedAt = Date.now()
          patch.currentStep = undefined
          if (entry.text.trim()) patch.result = entry.text.trim()
        }
      }
      Object.assign(entry.run, patch)
      if (terminal) this.notifyWaiters(entry)
      if (created) this.deps.onUpdate({ type: 'created', run: cloneRun(entry.run) })
      else if (Object.keys(patch).length) this.patchRun(entry.run, patch)
      return
    }

    // event.type === 'update'
    if (created) this.deps.onUpdate({ type: 'created', run: cloneRun(entry.run) })
    const { update } = event
    if (update.type === 'text' && update.text) {
      entry.text = appendCapped(entry.text, update.text)
    } else if (update.type === 'user' && update.text && !entry.run.task) {
      patch.task = update.text.slice(0, 1_000)
    } else {
      this.applyCommonUpdate(entry.run, entry.touchedFiles, update, patch)
    }

    this.emitSession(entry.run, update)
    if (Object.keys(patch).length) this.patchRun(entry.run, patch)
  }

  async closeForParent(parentThreadId: string): Promise<void> {
    const ids = this.getManagedSessionIds(parentThreadId)
    for (const entry of this.native.values()) {
      if (entry.run.parentThreadId === parentThreadId) ids.push(entry.key)
    }
    await Promise.allSettled(ids.map(id => {
      const native = this.native.get(id)
      if (native) {
        this.native.delete(id)
        this.notifyWaiters(native)
        return Promise.resolve()
      }
      return this.close(id)
    }))
  }

  async closeAll(): Promise<void> {
    const managedEntries = [...this.managed.values()]
    this.managed.clear()
    this.persisted.clear()
    this.depthBySession.clear()
    for (const native of this.native.values()) this.notifyWaiters(native)
    this.native.clear()

    await Promise.allSettled(managedEntries.map(async entry => {
      this.teardownManaged(entry, false)
    }))
  }

  createMcpHandlers(): NimbusMcpToolHandlers {
    return {
      spawnSubagent: async (ctx, args: SpawnSubagentToolArgs) => {
        if (ctx.readOnly && args.mode === 'edit') {
          throw new Error('Read-only sessions cannot spawn edit subagents. Use mode="read-only" or nimbus_suggest_handoff instead.')
        }
        const run = await this.spawn({
          parentThreadId: ctx.threadId,
          parentSessionId: ctx.sessionId,
          origin: 'agent',
          agent: args.agent ?? ctx.agent,
          title: args.title,
          task: args.task,
          mode: args.mode,
          project: ctx.project,
          isolateWorktree: args.isolateWorktree,
          seedDirtyChanges: args.seedDirtyChanges
        }, ctx.depth)
        return this.waitOrSummarize(run.id, run, args.wait, args.timeoutSeconds)
      },

      listSubagents: async ctx => ({
        subagents: this.list(ctx.threadId).map(run => summarizeRunForMcp(run, false))
      }),

      getSubagent: async (ctx, args: GetSubagentToolArgs) => {
        const entry = this.requireScopedEntry(ctx.threadId, args.id)
        const { run, timedOut } = args.wait
          ? await this.awaitRun(entry.run.id, args.timeoutSeconds * 1000)
          : { run: cloneRun(entry.run), timedOut: false }
        let worktreeDiff: WorktreeDiffResult | undefined
        if (run.worktree) {
          worktreeDiff = await this.deps.worktrees.diffWorktree(run.worktree.path).catch(() => undefined)
        }
        return {
          ...summarizeRunForMcp(run, true),
          ...(timedOut && { timedOut: true }),
          ...(worktreeDiff && { diffStat: worktreeDiff.diffStat, worktreeChangedFiles: worktreeDiff.changedFiles })
        }
      },

      messageSubagent: async (ctx, args: MessageSubagentToolArgs) => {
        const entry = this.requireScopedEntry(ctx.threadId, args.id)
        if (entry.kind === 'native') {
          throw new Error('Only Nimbus-managed subagents can receive follow-up messages.')
        }
        const { turn } = await this.startMessage({ id: entry.run.id, text: args.message })
        void turn.catch(() => {})
        return this.waitOrSummarize(entry.run.id, this.get(entry.run.id) ?? entry.run, args.wait, args.timeoutSeconds)
      },

      cancelSubagent: async (ctx, args: CancelSubagentToolArgs) => {
        const entry = this.requireScopedEntry(ctx.threadId, args.id)
        await this.cancel(entry.run.id)
        return { cancelled: true, id: entry.run.id, status: entry.run.status }
      },

      applySubagent: async (ctx, args: ApplySubagentToolArgs) => {
        if (ctx.readOnly) {
          throw new Error('Read-only sessions cannot apply worktree changes to the project.')
        }
        const entry = this.requireScopedEntry(ctx.threadId, args.id)
        if (entry.kind === 'native') {
          throw new Error('Native CLI subagents do not have a Nimbus-managed worktree to apply.')
        }
        return this.applyWorktree(entry.run.id, ctx.sessionId)
      },

      suggestHandoff: async (ctx, args: SuggestHandoffToolArgs) => {
        const suggestion = this.suggestHandoff(ctx, args)
        return {
          suggested: true,
          id: suggestion.id,
          message: 'Handoff suggestion shown to the user for review and approval.'
        }
      }
    }
  }

  private createManagedEntry(
    run: SubagentRun,
    launch: Launch,
    depth: number,
    saved: Pick<SavedSession, 'sessionId' | 'choices' | 'modeBeforeReadOnly'> | undefined,
    includeSystemPrompt: boolean
  ): ManagedEntry {
    const systemPrompt = includeSystemPrompt ? buildSubagentSystemPrompt(run) : undefined
    let entry!: ManagedEntry
    const session = new Session(
      run.agent,
      run.project,
      launch,
      update => this.handleManagedSessionUpdate(entry, update),
      saved,
      {
        readOnly: run.mode === 'read-only',
        permissionPolicy: run.mode === 'read-only' ? 'reject' : 'ask',
        ...(systemPrompt && { systemPrompt }),
        reviewSource: {
          subagentId: run.id,
          subagentTitle: run.title,
          agent: run.agent,
          project: run.project
        },
        onNativeSubagent: event => this.handleNativeEvent(
          run.parentThreadId,
          run.id,
          run.agent,
          run.project,
          event
        )
      }
    )

    entry = {
      kind: 'managed',
      run,
      session,
      depth,
      waiters: new Set(),
      turnText: '',
      touchedFiles: new Set(run.touchedFiles ?? []),
      pendingReviews: new Set(),
      promoted: false
    }

    if (this.deps.mcpServer?.running) {
      entry.mcpHandle = this.attachMcpToSession(session, {
        sessionId: run.id,
        threadId: run.parentThreadId,
        agent: run.agent,
        project: run.project,
        depth,
        readOnly: run.mode === 'read-only'
      })
    } else {
      this.depthBySession.set(run.id, depth)
    }
    return entry
  }

  private ensureManagedEntry(id: string): ManagedEntry {
    const live = this.managed.get(id)
    if (live) return live
    const persisted = this.persisted.get(id)
    if (!persisted) throw new Error('Managed subagent not found.')
    const launch = this.requireLaunch(persisted.saved.agent)
    this.persisted.delete(id)
    const entry = this.createManagedEntry(persisted.run, launch, 1, persisted.saved, !persisted.saved.sessionId)
    this.managed.set(id, entry)
    return entry
  }

  private async startMessage(request: Steer): Promise<{ steered: boolean; turn: Promise<PromptOutcome | void> }> {
    const entry = this.ensureManagedEntry(request.id)

    if (entry.activeTurn || entry.session.running) {
      if (entry.session.running && entry.session.steerable) {
        const injected = await entry.session.steer(request.text, request.attachments)
        if (injected) {
          this.emitSession(entry.run, { type: 'user', text: request.text })
          return { steered: true, turn: entry.activeTurn ?? Promise.resolve(undefined) }
        }
      }
      if (entry.session.running) {
        throw new Error('This subagent is currently working. Wait for it to finish or cancel it first.')
      }
      if (entry.activeTurn) {
        // The prompt ended, but checkpoint finalization is still wrapping up; serialize cleanly.
        await entry.activeTurn.catch(() => {})
      }
    }

    this.emitSession(entry.run, { type: 'user', text: request.text })
    const turn = this.runTurn(entry, request.text, undefined, request.attachments)
    entry.activeTurn = turn
    return { steered: false, turn }
  }

  private async runTurn(
    entry: ManagedEntry,
    text: string,
    context?: PromptContextPayload,
    attachments: Attachment[] = []
  ): Promise<PromptOutcome | void> {
    const turnId = randomUUID()
    entry.turnText = ''
    entry.lastError = undefined
    this.patchRun(entry.run, {
      status: 'running',
      finishedAt: undefined,
      outcome: undefined,
      error: undefined
    })

    const note = this.deps.checkpoints.note(entry.run.id)
    const ready = this.deps.checkpoints.begin(entry.run.id, turnId, {
      project: entry.run.project,
      agent: entry.run.agent,
      text
    }).then(problem => {
      if (problem && this.managed.get(entry.run.id) === entry) {
        this.emitSession(entry.run, { type: 'status', text: problem })
      }
    })

    let sent = true
    let outcome: PromptOutcome = 'failed'
    try {
      outcome = await entry.session.prompt(text, context, attachments, { ready, note })
      sent = outcome !== 'unsent'
      return outcome
    } catch (error) {
      sent = false
      outcome = 'failed'
      entry.lastError = error instanceof Error ? error.message : 'Subagent failed.'
      if (this.managed.get(entry.run.id) === entry) {
        this.emitSession(entry.run, { type: 'error', text: entry.lastError })
      }
      return 'failed'
    } finally {
      this.deps.onLimitsTouch?.(entry.run.agent)
      await ready.catch(() => {})
      const changes = await this.deps.checkpoints.finish(entry.run.id, turnId, sent).catch(() => undefined)
      if (changes && this.managed.get(entry.run.id) === entry) {
        this.emitSession(entry.run, { type: 'changes', turn: changes })
      }
      entry.activeTurn = undefined
      if (this.managed.get(entry.run.id) === entry) {
        const finalStatus: SubagentStatus =
          outcome === 'completed' || outcome === 'incomplete' ? 'completed'
            : outcome === 'stopped' ? 'cancelled'
            : 'failed'
        const finalResult = entry.turnText.trim() || entry.run.result
        this.patchRun(entry.run, {
          status: finalStatus,
          outcome,
          finishedAt: Date.now(),
          currentStep: undefined,
          ...(finalResult !== undefined && { result: finalResult }),
          ...(finalStatus === 'failed' && { error: entry.lastError ?? 'Subagent could not complete the task.' }),
          ...(changes && { changes: { files: changes.files, added: changes.added, removed: changes.removed } })
        })
      }
      this.notifyWaiters(entry)
    }
  }

  private handleManagedSessionUpdate(entry: ManagedEntry, update: SessionUpdate) {
    if (this.managed.get(entry.run.id) !== entry) return
    const patch: RunPatch = {}

    if (update.type === 'text' && update.text) {
      entry.turnText = appendCapped(entry.turnText, update.text)
    } else if (update.type === 'review') {
      entry.pendingReviews.add(update.id)
      if (entry.run.status !== 'waiting') patch.status = 'waiting'
    } else if (update.type === 'dismiss') {
      entry.pendingReviews.delete(update.id)
      if (!entry.pendingReviews.size && entry.run.status === 'waiting' && entry.activeTurn) {
        patch.status = 'running'
      }
    } else {
      if (update.type === 'error') entry.lastError = update.text
      this.applyCommonUpdate(entry.run, entry.touchedFiles, update, patch)
    }

    this.emitSession(entry.run, update)
    if (Object.keys(patch).length) this.patchRun(entry.run, patch)
  }

  private applyCommonUpdate(run: SubagentRun, touchedFiles: Set<string>, update: SessionUpdate, patch: RunPatch) {
    if (update.type === 'tool') {
      const beforeSize = touchedFiles.size
      for (const filePath of extractToolLocations(update.tool)) {
        if (touchedFiles.size < MAX_TOUCHED_FILES) touchedFiles.add(filePath)
      }
      if (touchedFiles.size !== beforeSize) patch.touchedFiles = [...touchedFiles]
      if (update.tool.status === 'pending' || update.tool.status === 'in_progress') {
        const step = update.tool.title?.trim() || update.tool.name?.trim() || update.tool.kind || undefined
        if (step && step !== run.currentStep) patch.currentStep = step
      }
    } else if (update.type === 'usage') {
      patch.usage = update.usage
    } else if (update.type === 'error') {
      patch.error = update.text
    }
  }

  private requireLaunch(agent: AgentId): Launch {
    const launch = this.deps.getLaunch(agent)
    if (!launch) {
      throw new Error(`${agents[agent].name} is unavailable. Check Settings → Agents for setup instructions.`)
    }
    return launch
  }

  private isBusy(entry: ManagedEntry): boolean {
    return entry.session.running || !!entry.activeTurn
      || entry.run.status === 'starting' || entry.run.status === 'running' || entry.run.status === 'waiting'
  }

  private teardownManaged(entry: ManagedEntry, deleteFromMaps = true) {
    if (deleteFromMaps) {
      this.managed.delete(entry.run.id)
      this.depthBySession.delete(entry.run.id)
    }
    entry.mcpHandle?.dispose()
    entry.mcpHandle = undefined
    entry.session.close()
    this.notifyWaiters(entry)
  }

  private async waitOrSummarize(id: string, fallback: SubagentRun, wait: boolean, timeoutSeconds: number) {
    if (!wait) return summarizeRunForMcp(fallback, false)
    const { run, timedOut } = await this.awaitRun(id, timeoutSeconds * 1000)
    return { ...summarizeRunForMcp(run, true), ...(timedOut && { timedOut: true }) }
  }

  private emitSession(run: SubagentRun, update: SessionUpdate) {
    this.deps.onUpdate({ type: 'session', id: run.id, parentThreadId: run.parentThreadId, update })
  }

  private patchRun(run: SubagentRun, patch: RunPatch) {
    Object.assign(run, patch)
    this.deps.onUpdate({ type: 'patch', id: run.id, parentThreadId: run.parentThreadId, patch })
  }

  private notifyWaiters(entry: ManagedEntry | NativeEntry) {
    for (const wake of entry.waiters) wake()
    entry.waiters.clear()
  }

  private waitUntilSettled(entry: ManagedEntry | NativeEntry, timeoutMs: number): Promise<{ run: SubagentRun; timedOut: boolean }> {
    return new Promise(resolve => {
      const done = (timedOut: boolean) => {
        clearTimeout(timer)
        entry.waiters.delete(onDone)
        resolve({ run: cloneRun(entry.run), timedOut })
      }
      const onDone = () => done(false)
      const timer = setTimeout(() => done(true), Math.max(100, timeoutMs))
      entry.waiters.add(onDone)
    })
  }

  private findNativeEntry(idOrKey: string, parentThreadId?: string): NativeEntry | undefined {
    const direct = this.native.get(idOrKey)
    if (direct && (!parentThreadId || direct.run.parentThreadId === parentThreadId)) return direct
    for (const entry of this.native.values()) {
      if (entry.run.id === idOrKey && (!parentThreadId || entry.run.parentThreadId === parentThreadId)) {
        return entry
      }
    }
    return undefined
  }

  private findEntry(id: string, parentThreadId?: string): ManagedEntry | PersistedEntry | NativeEntry | undefined {
    const managed = this.managed.get(id)
    if (managed && (!parentThreadId || managed.run.parentThreadId === parentThreadId)) return managed
    const persisted = this.persisted.get(id)
    if (persisted && (!parentThreadId || persisted.run.parentThreadId === parentThreadId)) return persisted
    return this.findNativeEntry(id, parentThreadId)
  }

  private requireScopedEntry(parentThreadId: string, id: string): ManagedEntry | PersistedEntry | NativeEntry {
    const entry = this.findEntry(id, parentThreadId)
    if (!entry) throw new Error('Subagent not found in this thread.')
    return entry
  }
}
