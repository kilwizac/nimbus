import type { PlanUpdateContent } from '@agentclientprotocol/sdk'
import {
  agents,
  type AgentId,
  type Attachment,
  type Command,
  type ContextMode,
  type HandoffCapsule,
  type HandoffMode,
  type Project,
  type PromptOutcome,
  type Review,
  type SessionUpdate,
  type Settings,
  type Tool,
  type Usage,
  type WorktreeInfo
} from '../../shared/bridge'

export { agents }

export interface ParticipantSession {
  sessionId: string
  agent: AgentId
  role: 'driver' | 'cold-read'
  settings?: Settings
  commands?: Command[]
  usage?: Usage
  steerable?: boolean
  configuring?: boolean
  preloading?: boolean
  busy: boolean
  stopping?: boolean
  closed: boolean
  outcome?: PromptOutcome
  lastSeenTurnIndex: number
}

export interface ThreadHandoffMeta {
  parentThreadId: string
  parentTitle: string
  parentAgents: AgentId[]
  mode: HandoffMode
  fromMessageId?: string
  worktree?: WorktreeInfo
}

export interface AttachedThreadRef {
  threadId: string
  title: string
  agents: AgentId[]
  summary: string
  touchedFiles: string[]
}

export interface Message {
  id: string
  type: 'user' | 'text' | 'thought' | 'error' | 'status' | 'tool' | 'plan' | 'divider'
  text: string
  attachments?: Attachment[]
  // Sent into a turn that was already running.
  steered?: boolean
  agent?: AgentId
  sessionId?: string
  messageId?: string
  expanded?: boolean
  // When it was added, or when its tool call started or finished.
  since?: number
  tool?: Tool
  output?: string
  plan?: PlanUpdateContent
  contextMode?: ContextMode
  contextDetail?: string
  promoted?: boolean
}

export interface TaggedReview {
  type: 'review'
  id: string
  review: Review
  refreshed?: boolean
  agent?: AgentId
  sessionId?: string
}

export interface QueuedMessage {
  id: string
  text: string
  attachments?: Attachment[]
  steering?: boolean
}

export interface Draft {
  id: string
  agent: AgentId
  draft: string
  attachments?: Attachment[]
  steerable?: boolean
  settings?: Settings
  commands?: Command[]
  usage?: Usage
  notices?: Message[]
  configuring?: boolean
  preloading?: boolean
  customized?: boolean
}

export type ThreadAttention = 'ready' | 'problem' | 'terminal'
export type ThreadState = 'waiting' | 'stopping' | 'working' | 'problem' | 'ready' | 'ended' | 'settled'
export type AttentionSignal = 'waiting' | 'problem' | 'ready'

export interface Thread extends Draft {
  terminal?: boolean
  project: Project
  title: string
  messages: Message[]
  reviews?: TaggedReview[]
  busy: boolean
  stopping?: boolean
  closed: boolean
  archived?: boolean
  archivedAt?: number
  outcome?: PromptOutcome
  attention?: ThreadAttention
  sessions?: Partial<Record<AgentId, ParticipantSession>>
  participants?: AgentId[]
  pendingContextMode?: ContextMode
  handoff?: ThreadHandoffMeta
  attachedThreads?: AttachedThreadRef[]
  // Messages to send once the current turn finishes.
  queue?: QueuedMessage[]
  queuePaused?: boolean
  terminalBanner?: string
}

// What an agent joining a thread sees along with your next message.
export const contextModes: Record<ContextMode, { label: string; about: string; readOnly?: boolean }> = {
  relay: { label: 'Summary', about: 'The goal, the plan, code changes and what went wrong.' },
  'cold-read': { label: 'Changes only', about: 'Code changes and what went wrong. Good for an unbiased review.', readOnly: true },
  full: { label: 'Recent messages', about: 'The last 24 messages, code changes and what went wrong.' }
}

export type ThreadNavigation =
  | { mode: 'peek'; thread?: Thread }
  | { mode: 'cycle'; thread: Thread }

export function hasContent({ draft, attachments }: Pick<Draft, 'draft' | 'attachments'>) {
  return !!draft.trim() || !!attachments?.length
}

export function turnCount(thread: Thread) {
  let count = 0
  for (const m of thread.messages) {
    if (m.type === 'user' && !m.steered) count++
  }
  return count
}

function anySessionBusy(thread: Thread) {
  if (thread.busy) return true
  if (!thread.sessions) return false
  for (const session of Object.values(thread.sessions)) {
    if (session?.busy) return true
  }
  return false
}

function anySessionStopping(thread: Thread) {
  if (thread.stopping) return true
  if (!thread.sessions) return false
  for (const session of Object.values(thread.sessions)) {
    if (session?.stopping) return true
  }
  return false
}

function allSessionsClosed(thread: Thread) {
  if (!thread.sessions) return thread.closed
  const list = Object.values(thread.sessions).filter((s): s is ParticipantSession => !!s)
  if (!list.length) return thread.closed
  return list.every(s => s.closed)
}

export function ensureSessions(thread: Thread): Partial<Record<AgentId, ParticipantSession>> {
  if (!thread.sessions) thread.sessions = {}
  const existing = Object.values(thread.sessions).filter((s): s is ParticipantSession => !!s)
  if (!thread.sessions[thread.agent]) {
    const hasPrimaryId = existing.some(s => s.sessionId === thread.id)
    const isInitial = existing.length === 0 && !hasPrimaryId
    thread.sessions[thread.agent] = {
      sessionId: hasPrimaryId ? crypto.randomUUID() : thread.id,
      agent: thread.agent,
      role: 'driver',
      settings: isInitial ? thread.settings : undefined,
      commands: isInitial ? thread.commands : undefined,
      usage: isInitial ? thread.usage : undefined,
      steerable: isInitial ? thread.steerable : undefined,
      configuring: isInitial ? thread.configuring : undefined,
      preloading: isInitial ? thread.preloading : undefined,
      busy: isInitial ? thread.busy : false,
      stopping: isInitial ? thread.stopping : undefined,
      closed: isInitial ? thread.closed : false,
      outcome: isInitial ? thread.outcome : undefined,
      lastSeenTurnIndex: isInitial ? turnCount(thread) : 0
    }
  }
  if (!thread.participants) {
    thread.participants = Object.keys(thread.sessions) as AgentId[]
  } else if (!thread.participants.includes(thread.agent)) {
    thread.participants.push(thread.agent)
  }
  return thread.sessions
}

export function activeSession(thread: Thread): ParticipantSession {
  const sessions = ensureSessions(thread)
  return sessions[thread.agent]!
}

export function threadSessionIds(thread: Thread): string[] {
  const ids = new Set<string>([thread.id])
  if (thread.sessions) {
    for (const session of Object.values(thread.sessions)) {
      if (session?.sessionId) ids.add(session.sessionId)
    }
  }
  return [...ids]
}

export function findThreadBySession(
  threads: Thread[],
  sessionId: string
): { thread: Thread; agent: AgentId; sessionId: string } | undefined {
  for (const thread of threads) {
    if (thread.sessions) {
      for (const [agent, session] of Object.entries(thread.sessions)) {
        if (session?.sessionId === sessionId) {
          return { thread, agent: agent as AgentId, sessionId }
        }
      }
    }
  }
  for (const thread of threads) {
    if (thread.id === sessionId) {
      return { thread, agent: thread.agent, sessionId: thread.id }
    }
  }
  return undefined
}

export function needsContextBridge(thread: Thread, targetAgent: AgentId): boolean {
  if (thread.terminal) return false
  const turns = turnCount(thread)
  if (turns === 0) return false
  const session = thread.sessions?.[targetAgent]
  if (!session) return thread.agent !== targetAgent
  return session.lastSeenTurnIndex < turns
}

export function nextContextMode(thread: Thread): ContextMode {
  return thread.pendingContextMode ?? (thread.sessions?.[thread.agent]?.role === 'cold-read' ? 'cold-read' : 'relay')
}

export function threadParticipants(thread: Thread): AgentId[] {
  const seen = new Set<AgentId>()
  for (const agent of thread.participants ?? []) seen.add(agent)
  for (const agent of Object.keys(thread.sessions ?? {}) as AgentId[]) seen.add(agent)
  for (const message of thread.messages) {
    if (message.type !== 'divider' && message.agent) seen.add(message.agent)
  }
  if (!seen.size) seen.add(thread.agent)
  return [...seen]
}

function collectTouchedFiles(thread: Thread): string[] {
  const files = new Set<string>()
  for (const message of thread.messages) {
    const tool = message.tool
    if (!tool) continue
    for (const loc of tool.locations ?? []) {
      if (loc.path) files.add(loc.path)
    }
    for (const item of tool.content ?? []) {
      if (item.type === 'diff' && item.path) files.add(item.path)
    }
    if (files.size >= 20) break
  }
  return [...files].slice(0, 20)
}

export function summarizeThreadForAttachment(thread: Thread): AttachedThreadRef {
  if (thread.terminal) {
    return {
      threadId: thread.id,
      title: thread.title,
      agents: threadParticipants(thread),
      summary: 'Claude Code terminal session.',
      touchedFiles: []
    }
  }
  const firstUser = thread.messages.find(m => m.type === 'user')?.text.trim()
  const lastReply = thread.messages.findLast(m => m.type === 'text' && m.text.trim())?.text.trim()
  const parts: string[] = []
  if (firstUser) parts.push(`Goal: ${firstUser.slice(0, 180)}`)
  if (lastReply) parts.push(`Latest: ${lastReply.slice(0, 260)}`)
  return {
    threadId: thread.id,
    title: thread.title,
    agents: threadParticipants(thread),
    summary: parts.join('\n') || thread.title,
    touchedFiles: collectTouchedFiles(thread)
  }
}

export function formatCapsuleMarkdown(
  capsule: HandoffCapsule,
  selectedDecisions: string[],
  selectedNegativeSpace: string[],
  includeGit: boolean
): string {
  const sourceLabel = capsule.sourceAgents.map(id => agents[id].name).join(' → ')
  const lines: string[] = [
    `# Handoff: ${capsule.sourceTitle}`,
    '',
    `- **From:** ${sourceLabel || 'Previous session'} (${capsule.turnCount} turn${capsule.turnCount === 1 ? '' : 's'})`,
    `- **Project:** ${capsule.project}`
  ]
  if (capsule.objective.trim()) {
    lines.push('', '## Objective', capsule.objective.trim())
  }
  if (includeGit && capsule.git.isRepo) {
    lines.push('', '## Workspace state')
    if (capsule.git.branch) lines.push(`- **Branch:** \`${capsule.git.branch}\``)
    if (capsule.git.changedFiles.length) {
      lines.push(`- **Changed files (${capsule.git.changedFiles.length}):** ${capsule.git.changedFiles.join(', ')}`)
    } else {
      lines.push('- **Working tree:** clean')
    }
    if (capsule.git.diffStat.trim()) {
      lines.push('', '```', capsule.git.diffStat.trim(), '```')
    }
    if (capsule.git.diffExcerpt.trim()) {
      lines.push('', '```diff', capsule.git.diffExcerpt.trim(), '```')
    }
  }
  const decisions = capsule.decisions.filter(item => selectedDecisions.includes(item.id))
  if (decisions.length) {
    lines.push('', '## Decisions & plan')
    for (const { summary } of decisions) lines.push(`- ${summary}`)
  }
  const negativeSpace = capsule.negativeSpace.filter(item => selectedNegativeSpace.includes(item.id))
  if (negativeSpace.length) {
    lines.push('', '## Negative space (avoid / failed)')
    for (const { summary } of negativeSpace) lines.push(`- ${summary}`)
  }
  if (capsule.touchedFiles.length) {
    lines.push('', '## Touched files')
    for (const file of capsule.touchedFiles) lines.push(`- \`${file}\``)
  }
  return lines.join('\n')
}

export function threadState(thread: Thread): ThreadState {
  if (thread.reviews?.length) return 'waiting'
  if (anySessionStopping(thread)) return 'stopping'
  if (anySessionBusy(thread)) return 'working'
  if (thread.attention === 'terminal') return 'waiting'
  if (thread.attention === 'problem') return 'problem'
  if (thread.attention === 'ready') return 'ready'
  if (allSessionsClosed(thread)) return 'ended'
  return 'settled'
}

export function threadStatusLabel(thread: Thread) {
  switch (threadState(thread)) {
    case 'waiting': return thread.terminal ? 'Needs attention' : 'Needs review'
    case 'stopping': return 'Stopping'
    case 'working': return 'Running'
    case 'problem': return thread.outcome === 'incomplete' ? 'Stopped early' : 'Ran into a problem'
    case 'ready': return 'Finished'
    case 'ended': return 'Ended'
    case 'settled': return ''
  }
}

export function isRunning(thread: Thread) {
  return anySessionBusy(thread) || (!!thread.terminal && !thread.closed)
}

export function canArchive(thread: Thread) {
  return !thread.terminal && !thread.archived && !anySessionBusy(thread) && !thread.reviews?.length
}

export function isSettledForArchive(thread: Thread) {
  return canArchive(thread) && !thread.attention && !hasContent(thread) && !thread.queue?.length
}

export function highestAttention(threads: Thread[]): AttentionSignal | undefined {
  let signal: AttentionSignal | undefined
  for (const thread of threads) {
    if (thread.archived) continue
    const state = threadState(thread)
    if (state === 'waiting') return 'waiting'
    if (state === 'problem') signal = 'problem'
    else if (state === 'ready' && !signal) signal = 'ready'
  }
  return signal
}

export function append(
  thread: Draft | Thread,
  update:
    | SessionUpdate
    | { type: 'user'; text: string; attachments?: Attachment[]; steered?: boolean }
    | { type: 'divider'; text: string; agent?: AgentId; contextMode?: ContextMode; contextDetail?: string },
  meta?: { agent?: AgentId; sessionId?: string }
) {
  const isThread = 'messages' in thread
  let targetSession: ParticipantSession | undefined
  if (isThread && thread.sessions) {
    if (meta?.sessionId) {
      targetSession = Object.values(thread.sessions).find(s => s?.sessionId === meta.sessionId)
    }
    if (!targetSession && meta?.agent) {
      targetSession = thread.sessions[meta.agent]
    }
    if (!targetSession && !meta?.agent && !meta?.sessionId) {
      targetSession = thread.sessions[thread.agent]
    }
  }
  const speaker = meta?.agent ?? targetSession?.agent ?? thread.agent
  const sessionId = meta?.sessionId ?? targetSession?.sessionId ?? (isThread ? thread.id : undefined)
  const mirrorsThread = !isThread || !targetSession || speaker === thread.agent

  if (update.type === 'settings') {
    if (targetSession) targetSession.settings = update.settings
    if (mirrorsThread) thread.settings = update.settings
  } else if (update.type === 'steerable') {
    if (targetSession) targetSession.steerable = true
    if (mirrorsThread) thread.steerable = true
  } else if (update.type === 'commands') {
    if (targetSession) targetSession.commands = update.commands
    if (mirrorsThread) thread.commands = update.commands
  } else if (update.type === 'usage') {
    // Usage reports are snapshots. A context-only update doesn't reset cost.
    if (targetSession) {
      targetSession.usage = { ...update.usage, cost: update.usage.cost ?? targetSession.usage?.cost }
    }
    if (mirrorsThread) {
      thread.usage = { ...update.usage, cost: update.usage.cost ?? thread.usage?.cost }
    }
  } else if (!isThread) {
    if (update.type === 'status' || update.type === 'error') {
      thread.notices = [...thread.notices ?? [], { id: crypto.randomUUID(), ...update, agent: speaker }]
    }
  } else if (update.type === 'closed') {
    if (targetSession) {
      targetSession.closed = true
      targetSession.busy = false
      targetSession.stopping = false
    }
    if (thread.sessions && sessionId) {
      thread.reviews = thread.reviews?.filter(item => item.sessionId !== sessionId)
      thread.closed = mirrorsThread ? true : allSessionsClosed(thread)
    } else {
      thread.closed = true
      thread.reviews = []
    }
  } else if (update.type === 'review') {
    const tagged: TaggedReview = {
      ...update,
      agent: speaker,
      sessionId
    }
    thread.reviews = [...thread.reviews ?? [], tagged]
  } else if (update.type === 'dismiss') {
    // Time spent waiting for approval isn't time spent running.
    const review = thread.reviews?.find(item => item.id === update.id)?.review
    const command = review?.kind === 'permission' && thread.messages.findLast(m => m.tool?.toolCallId === review.tool.toolCallId)
    if (command) command.since = Date.now()
    thread.reviews = thread.reviews?.filter(item => item.id !== update.id)
  } else if (update.type === 'divider') {
    thread.messages.push({
      id: crypto.randomUUID(),
      type: 'divider',
      text: update.text,
      agent: update.agent ?? meta?.agent,
      contextMode: update.contextMode,
      contextDetail: update.contextDetail
    })
  } else if (update.type === 'tool') {
    const { tool } = update
    const existing = thread.messages.findLast(
      m => (m.type === 'user' && !m.steered) || (m.tool?.toolCallId === tool.toolCallId && (!sessionId || !m.sessionId || m.sessionId === sessionId))
    )
    const text = tool.title ?? tool.name ?? 'Tool call'
    if (existing?.type === 'tool') {
      if (isToolRunning(existing.tool) !== isToolRunning(tool)) existing.since = Date.now()
      Object.assign(existing, { text, tool })
    } else {
      thread.messages.push({ id: crypto.randomUUID(), type: 'tool', text, tool, agent: speaker, sessionId, since: Date.now() })
    }
  } else if (update.type === 'output') {
    const command = thread.messages.findLast(
      m => m.tool?.toolCallId === update.toolCallId && (!sessionId || !m.sessionId || m.sessionId === sessionId)
    )
    if (command) command.output = ((update.replace ? '' : command.output ?? '') + update.text).slice(-maxOutput)
  } else if (update.type === 'plan') {
    const { plan } = update
    const existing = thread.messages.find(
      m => m.plan?.planId === plan.planId && (!sessionId || !m.sessionId || m.sessionId === sessionId)
    )
    const text = plan.type === 'items' ? plan.entries.map(item => item.content).join('\n') : plan.content
    if (existing) Object.assign(existing, { text, plan })
    else thread.messages.push({ id: crypto.randomUUID(), type: 'plan', text, plan, agent: speaker, sessionId })
  } else if (update.type === 'removePlan') {
    thread.messages = thread.messages.filter(
      m => !(m.plan?.planId === update.planId && (!sessionId || !m.sessionId || m.sessionId === sessionId))
    )
  } else {
    const last = thread.messages.at(-1)
    const coldRead = update.type === 'text' && targetSession?.role === 'cold-read'
    if (
      (update.type === 'text' || update.type === 'thought') &&
      last?.type === update.type &&
      last.messageId === update.messageId &&
      (last.agent ?? thread.agent) === speaker &&
      (last.sessionId ?? thread.id) === sessionId &&
      (update.type !== 'text' || (last.contextMode === 'cold-read') === coldRead)
    ) {
      last.text += update.text
      return
    }
    thread.messages.push({
      id: crypto.randomUUID(),
      ...update,
      agent: speaker,
      sessionId,
      since: Date.now(),
      ...(coldRead ? { contextMode: 'cold-read' as const } : {})
    })
  }
}

// The end of a command's output is the useful part, and the page has to lay all of it out.
export const maxOutput = 100_000

export function plainOutput(output: string) {
  return output
    // Colors, cursor moves and window titles, including one that's still arriving.
    .replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\|$)|\[[0-?]*[ -/]*(?:[@-~]|$)|[ -/]*(?:[0-~]|$))/g, '')
    // A progress bar returns to the start of its line and writes over it.
    .split('\n').map(line => line.trimEnd()).map(line => line.slice(line.lastIndexOf('\r') + 1)).join('\n')
    .trimEnd()
}

export function isToolRunning(tool?: Tool) {
  return tool?.status === 'pending' || tool?.status === 'in_progress'
}

// What the agent is doing right now, and since when.
export function currentStep(thread: Thread) {
  let since = 0
  for (const message of thread.messages.toReversed()) {
    // Anything still running from before the latest text is in the background.
    if (message.type === 'user' || message.type === 'text' || message.type === 'thought') {
      return { text: message.type === 'thought' && !since ? 'Thinking' : undefined, since: since || message.since }
    }
    if (isToolRunning(message.tool)) {
      return { text: (message.tool?.kind === 'execute' ? 'Running ' : '') + message.text, since: message.since }
    }
    since = Math.max(since, message.since ?? 0)
  }
  return { text: undefined, since: since || undefined }
}

export function duration(ms: number) {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  if (!minutes) return seconds + 's'
  return minutes < 60 ? minutes + 'm ' + seconds % 60 + 's' : Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm'
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(error)
}
