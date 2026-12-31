import {
  client, CreateElicitationRequest, methods, RequestError,
  type ClientConnection, type ContentBlock, type McpServer, type RequestPermissionRequest,
  type RequestPermissionResponse, type NewSessionRequest, type SessionConfigOption,
  type SessionMessage as AcpSessionMessage, type SessionMessageChunk as AcpSessionMessageChunk,
  type SessionModeState, type SessionNotification, type SessionUpdate as AcpUpdate,
  type SubagentUpdate as AcpSubagentUpdate, type ToolCallUpdate
} from '@agentclientprotocol/sdk/unstable'
import {
  agents, type AgentId, type Answer, type Attachment, type Configuration, type Cursor, type ForkSessionResult,
  type PromptContextPayload, type PromptOutcome, type ReviewSource, type SessionUpdate, type Setting,
  type Settings, type Tool
} from '../shared/bridge'
import { agentFailure, connect, initializeChat } from './acp'
import type { Launch } from './agents'
import { sentText, withAttachments } from './attachments'
import { parseForm } from './forms'
import { buildPromptBlocks, contextBlock, escapeTag } from './handoff'
import type { SavedSession } from './history'
import { Reviews } from './reviews'
import { readOnlyMode, SessionSettings } from './settings'

export interface SessionMcpCapabilities {
  http: boolean
  sse: boolean
  acp: boolean
}

export type McpServersProvider = McpServer[] | ((capabilities: SessionMcpCapabilities) => McpServer[])
export type PermissionPolicy = 'ask' | 'reject'
export type NativeSubagentState = 'running' | 'idle' | 'requires_action' | 'unknown'

export type NativeSubagentEvent =
  | {
    type: 'status'
    sessionId: string
    title?: string
    description?: string
    state?: NativeSubagentState
    stopReason?: string
    canCancel?: boolean
    cwd?: string
  }
  | { type: 'reference'; sessionId: string; toolCallId: string }
  | { type: 'update'; sessionId: string; update: SessionUpdate }

export interface SessionOptions {
  readOnly?: boolean
  systemPrompt?: string
  permissionPolicy?: PermissionPolicy
  mcpServers?: McpServersProvider
  reviewSource?: ReviewSource
  onNativeSubagent?: (event: NativeSubagentEvent) => void
}

interface NativeChildState {
  sessionId: string
  title?: string
  description?: string
  cwd?: string
  state?: NativeSubagentState
  canCancel?: boolean
  tools: Map<string, Tool>
  outputs: Map<string, { text: string; replace: boolean }>
  outputTimer?: NodeJS.Timeout
  messageKinds: Map<string, 'user' | 'text'>
}

export class Session {
  private connection?: ClientConnection
  private sessionId?: string
  private resumable = false
  private _canFork = false
  private _canSystemPrompt = false
  private _canEmbeddedContext = false
  private canReadImages = false
  private canSteer = false
  private _mcpCapabilities: SessionMcpCapabilities = { http: false, sse: false, acp: false }
  private mcpServersProvider?: McpServersProvider
  private permissionPolicy: PermissionPolicy = 'ask'
  private reviewSource?: ReviewSource
  private onNativeSubagent?: (event: NativeSubagentEvent) => void
  private readOnly = false
  // The mode Nimbus switched away from to make this session read-only.
  private modeBeforeReadOnly?: { from: string; to: string }
  private systemPrompt?: string
  private systemPromptInjected = false
  private settings = new SessionSettings(settings => this.emit({ type: 'settings', settings }))
  private tools = new Map<string, Tool>()
  private outputs = new Map<string, { text: string; replace: boolean }>()
  private outputTimer?: NodeJS.Timeout
  private pendingReviewSource?: ReviewSource
  private reviewSourcesByTool = new Map<string, ReviewSource>()
  private reviews = new Reviews(update => {
    if (update.type === 'review') {
      const source = this.pendingReviewSource
        ?? (update.review.kind === 'permission' ? this.reviewSourcesByTool.get(update.review.tool.toolCallId) : undefined)
        ?? this.reviewSource
      this.emit(source ? { ...update, source } : update)
      return
    }
    this.emit(update)
  })
  private nativeChildren = new Map<string, NativeChildState>()
  private announcedRefs = new Set<string>()
  private operation?: 'configuring' | 'connecting' | 'prompting'
  // Connected, but the prompt is waiting for something else. Stopping doesn't need to end the connection.
  private preparing = false
  private startup?: Promise<void>
  private prompted = false
  private stopping = false
  private stopTimer?: NodeJS.Timeout
  private closed = false
  private _canSetTitle = false
  // Settings from before a restart or an edit, until the agent has them again.
  private choices?: SavedSession['choices']
  // The permission mode the agent should be in but isn't. The next message waits until the person knows.
  private lostMode?: { mode?: string }
  // The history an agent sends back while Nimbus imports a session.
  private replay?: SessionUpdate[]
  // Where a conversation can branch before each of the person's messages.
  private cursors = new Map<string, Cursor>()

  constructor(
    readonly agent: AgentId,
    readonly project: string,
    private readonly launch: Launch,
    private send: (update: SessionUpdate) => void,
    saved?: Pick<SavedSession, 'sessionId' | 'choices' | 'modeBeforeReadOnly'>,
    options?: SessionOptions
  ) {
    this.choices = saved?.choices
    if (options) this.configureOptions(options)
    if (!saved?.sessionId) return
    this.sessionId = saved.sessionId
    this.modeBeforeReadOnly = saved.modeBeforeReadOnly
    this.resumable = true
    this.prompted = true
  }

  private emit(update: SessionUpdate) {
    if (this.replay) this.replay.push(update)
    else this.send(update)
  }

  get saved(): SavedSession {
    const choices = { ...this.choices }
    for (const [setting, choice] of Object.entries(this.settings.value)) choices[setting as Setting] = choice.current
    if (this.lostMode?.mode) choices.mode = this.lostMode.mode
    return {
      agent: this.agent, project: this.project, choices,
      ...(this.resumable && this.prompted && this.sessionId && {
        sessionId: this.sessionId, modeBeforeReadOnly: this.modeBeforeReadOnly
      })
    }
  }

  get canFork(): boolean {
    return this._canFork
  }

  get canSystemPrompt(): boolean {
    return this._canSystemPrompt
  }

  get canEmbeddedContext(): boolean {
    return this._canEmbeddedContext
  }

  get mcpCapabilities(): SessionMcpCapabilities {
    return { ...this._mcpCapabilities }
  }

  get settingsValue(): Settings {
    return this.settings.value
  }

  get steerable(): boolean {
    return this.canSteer
  }

  get running(): boolean {
    return this.operation === 'connecting' || this.operation === 'prompting'
  }

  get acpSessionId(): string | undefined {
    return this.sessionId
  }

  setSink(send: (update: SessionUpdate) => void) {
    this.send = send
  }

  setMcpServers(provider?: McpServersProvider) {
    this.mcpServersProvider = provider
  }

  configureOptions(options: SessionOptions) {
    if (options.readOnly !== undefined) this.readOnly = options.readOnly
    if ('systemPrompt' in options) {
      this.systemPrompt = options.systemPrompt
      this.systemPromptInjected = false
    }
    if (options.permissionPolicy !== undefined) this.permissionPolicy = options.permissionPolicy
    if ('mcpServers' in options) this.mcpServersProvider = options.mcpServers
    if ('reviewSource' in options) this.reviewSource = options.reviewSource
    if ('onNativeSubagent' in options) this.onNativeSubagent = options.onNativeSubagent
  }

  private resolveMcpServers(): McpServer[] {
    if (!this.mcpServersProvider) return []
    return typeof this.mcpServersProvider === 'function'
      ? this.mcpServersProvider(this._mcpCapabilities)
      : this.mcpServersProvider
  }

  private async applyReadOnlyMode(connection: ClientConnection, sessionId: string) {
    const { mode } = this.settings.value
    const choice = mode && readOnlyMode(mode.options)
    if (!this.readOnly || !choice || mode.current === choice.value) return
    await this.settings.change(connection, sessionId, { setting: 'mode', value: choice.value })
    this.modeBeforeReadOnly = { from: mode.current, to: choice.value }
  }

  private async leaveReadOnlyMode(connection: ClientConnection, sessionId: string) {
    const previous = this.modeBeforeReadOnly
    if (this.readOnly || !previous) return
    this.modeBeforeReadOnly = undefined
    // Keep a mode chosen since, by the person or by approving Claude's plan.
    if (this.settings.value.mode?.current !== previous.to) return
    await this.settings.change(connection, sessionId, { setting: 'mode', value: previous.from })
  }

  private createApp(
    isActive: () => boolean,
    isReady: () => boolean,
    early: SessionNotification[]
  ) {
    const canAsk = (sessionId: string) => {
      if (!isActive() || this.stopping) return false
      if (sessionId === this.sessionId) return this.operation === 'prompting'
      return this.nativeChildren.has(sessionId)
    }
    return client({ name: 'Nimbus' })
      .onNotification(methods.client.session.update, ({ params }) => {
        if (!isActive()) return
        if (!isReady()) early.push(params)
        else this.dispatchUpdate(params)
      })
      .onRequest(methods.client.session.requestPermission, ({ params, signal }) => {
        if (!canAsk(params.sessionId) || signal.aborted) return { outcome: { outcome: 'cancelled' } }
        if (this.permissionPolicy === 'reject') {
          const option = params.options.find(item => item.kind === 'reject_once')
          return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } }
        }
        return this.permission(params, signal)
      })
      .onRequest(methods.client.elicitation.create, async ({ params, signal }) => {
        if (!CreateElicitationRequest.isForm(params) || !('sessionId' in params) || !canAsk(params.sessionId)) {
          return { action: 'cancel' }
        }
        if (this.permissionPolicy === 'reject') return { action: 'cancel' }
        const child = params.sessionId !== this.sessionId ? this.nativeChildren.get(params.sessionId) : undefined
        const form = parseForm(params.requestedSchema)
        if (!form) {
          const notice: SessionUpdate = { type: 'status', text: 'The agent requested an unsupported form. No answers were sent.' }
          if (child) this.emitChild(child, notice)
          else this.emit(notice)
          return { action: 'cancel' }
        }
        const source = child ? this.nativeChildReviewSource(child) : this.reviewSource
        const answer = await this.askReview(
          { kind: 'form', form, message: params.message },
          signal,
          source,
          params.toolCallId ?? undefined
        )
        if (signal.aborted || !canAsk(params.sessionId) || answer === undefined) return { action: 'cancel' }
        return answer && 'answers' in answer ? { action: 'accept', content: answer.answers } : { action: 'decline' }
      })
  }

  private dispatchUpdate(params: SessionNotification) {
    if (params.sessionId === this.sessionId) this.update(params.update)
    else if (this.nativeChildren.has(params.sessionId)) this.updateChild(params.sessionId, params.update)
  }

  private cacheCapabilities(info: Awaited<ReturnType<typeof initializeChat>>) {
    const sessionCaps = info.agentCapabilities?.sessionCapabilities
    const mcpCaps = info.agentCapabilities?.mcpCapabilities
    this._canFork = !!(sessionCaps as { fork?: unknown } | undefined)?.fork
    this._canSystemPrompt = !!sessionCaps?.systemPrompt
    this._canSetTitle = !!sessionCaps?.title
    this._canEmbeddedContext = !!info.agentCapabilities?.promptCapabilities?.embeddedContext
    this.canReadImages = !!info.agentCapabilities?.promptCapabilities?.image
    this._mcpCapabilities = { http: !!mcpCaps?.http, sse: !!mcpCaps?.sse, acp: !!mcpCaps?.acp }
    // An extension that the Codex and Claude adapters share.
    this.canSteer = (info._meta?.steering as { supported?: unknown } | undefined)?.supported === true
    return !!sessionCaps?.resume
  }

  private ensureNativeChild(childSessionId: string): NativeChildState {
    let child = this.nativeChildren.get(childSessionId)
    if (!child) {
      child = {
        sessionId: childSessionId,
        tools: new Map(),
        outputs: new Map(),
        messageKinds: new Map()
      }
      this.nativeChildren.set(childSessionId, child)
    }
    return child
  }

  private nativeChildReviewSource(child: NativeChildState): ReviewSource {
    return {
      subagentId: child.sessionId,
      subagentTitle: child.title ?? child.description ?? 'Subagent',
      agent: this.agent,
      project: child.cwd ?? this.project
    }
  }

  private emitChild(child: NativeChildState, update: SessionUpdate) {
    this.onNativeSubagent?.({ type: 'update', sessionId: child.sessionId, update })
  }

  private noteSessionReferences(tool: Tool) {
    for (const item of tool.content ?? []) {
      if (item.type === 'session' && typeof item.sessionId === 'string' && item.sessionId) {
        this.ensureNativeChild(item.sessionId)
        const refKey = `${tool.toolCallId}:${item.sessionId}`
        if (!this.announcedRefs.has(refKey)) {
          this.announcedRefs.add(refKey)
          this.onNativeSubagent?.({ type: 'reference', sessionId: item.sessionId, toolCallId: tool.toolCallId })
        }
      }
    }
  }

  private tool(update: ToolCallUpdate, requesting = false) {
    // ACP sends sparse updates, including on request_permission. In particular,
    // Codex sends diff hunks on tool_call and only paths on the request.
    const { toolCallId } = update
    const previous = this.tools.get(toolCallId)
    const exitCode = this.commandOutput(update)
    // Output on its own doesn't change the tool call.
    if (previous && Object.keys(update).every(key => ['sessionUpdate', 'toolCallId', '_meta'].includes(key))) return previous
    let content = update.content ?? previous?.content
    if (requesting && update.content && !update.content.some(item => item.type === 'diff')) {
      const diffs = previous?.content?.filter(item => item.type === 'diff')
      if (diffs?.length) content = [...diffs, ...update.content]
    }
    const tool: Tool = {
      toolCallId,
      title: update.title ?? previous?.title,
      name: update.name ?? previous?.name,
      kind: update.kind ?? previous?.kind,
      status: update.status ?? previous?.status,
      content,
      locations: update.locations ?? previous?.locations,
      rawInput: update.rawInput ?? previous?.rawInput,
      rawOutput: update.rawOutput ?? previous?.rawOutput,
      exitCode: exitCode ?? previous?.exitCode
    }
    this.tools.set(toolCallId, tool)
    this.noteSessionReferences(tool)
    this.emit({ type: 'tool', tool })
    if (tool.status === 'completed' || tool.status === 'failed') {
      this.reviews.cancel(toolCallId)
      this.reviewSourcesByTool.delete(toolCallId)
    } else if (!requesting && (update.content || update.locations || update.rawInput != null || update.title || update.kind)) {
      this.reviews.refresh(tool)
    }
    return tool
  }

  private toolForChild(child: NativeChildState, update: ToolCallUpdate, requesting = false) {
    const { toolCallId } = update
    const previous = child.tools.get(toolCallId)
    const exitCode = this.commandOutputForChild(child, update)
    if (previous && Object.keys(update).every(key => ['sessionUpdate', 'toolCallId', '_meta'].includes(key))) return previous
    let content = update.content ?? previous?.content
    if (requesting && update.content && !update.content.some(item => item.type === 'diff')) {
      const diffs = previous?.content?.filter(item => item.type === 'diff')
      if (diffs?.length) content = [...diffs, ...update.content]
    }
    const tool: Tool = {
      toolCallId,
      title: update.title ?? previous?.title,
      name: update.name ?? previous?.name,
      kind: update.kind ?? previous?.kind,
      status: update.status ?? previous?.status,
      content,
      locations: update.locations ?? previous?.locations,
      rawInput: update.rawInput ?? previous?.rawInput,
      rawOutput: update.rawOutput ?? previous?.rawOutput,
      exitCode: exitCode ?? previous?.exitCode
    }
    child.tools.set(toolCallId, tool)
    this.noteSessionReferences(tool)
    this.emitChild(child, { type: 'tool', tool })
    if (tool.status === 'completed' || tool.status === 'failed') {
      this.reviews.cancel(toolCallId)
      this.reviewSourcesByTool.delete(toolCallId)
    } else if (!requesting && (update.content || update.locations || update.rawInput != null || update.title || update.kind)) {
      this.reviews.refresh(tool)
    }
    return tool
  }

  private commandOutput({ toolCallId, _meta }: ToolCallUpdate) {
    const read = (key: string) => (_meta?.[key] ?? {}) as { data?: unknown; exit_code?: unknown }
    const added = read('terminal_output_delta').data
    const whole = read('terminal_output').data
    if (typeof whole === 'string') this.outputs.set(toolCallId, { text: whole, replace: true })
    if (typeof added === 'string') {
      const waiting = this.outputs.get(toolCallId)
      this.outputs.set(toolCallId, { text: (waiting?.text ?? '') + added, replace: !!waiting?.replace })
    }
    // A busy command can report thousands of times a second.
    if (this.outputs.size) this.outputTimer ??= setTimeout(() => this.sendOutput(), 50)
    const exitCode = read('terminal_exit').exit_code
    return typeof exitCode === 'number' ? exitCode : undefined
  }

  private commandOutputForChild(child: NativeChildState, { toolCallId, _meta }: ToolCallUpdate) {
    const read = (key: string) => (_meta?.[key] ?? {}) as { data?: unknown; exit_code?: unknown }
    const added = read('terminal_output_delta').data
    const whole = read('terminal_output').data
    if (typeof whole === 'string') child.outputs.set(toolCallId, { text: whole, replace: true })
    if (typeof added === 'string') {
      const waiting = child.outputs.get(toolCallId)
      child.outputs.set(toolCallId, { text: (waiting?.text ?? '') + added, replace: !!waiting?.replace })
    }
    if (child.outputs.size) child.outputTimer ??= setTimeout(() => this.sendChildOutput(child), 50)
    const exitCode = read('terminal_exit').exit_code
    return typeof exitCode === 'number' ? exitCode : undefined
  }

  private sendOutput() {
    clearTimeout(this.outputTimer)
    this.outputTimer = undefined
    for (const [toolCallId, output] of this.outputs) this.emit({ type: 'output', toolCallId, ...output })
    this.outputs.clear()
  }

  private sendChildOutput(child: NativeChildState) {
    clearTimeout(child.outputTimer)
    child.outputTimer = undefined
    for (const [toolCallId, output] of child.outputs) this.emitChild(child, { type: 'output', toolCallId, ...output })
    child.outputs.clear()
  }

  private finishChildTools(child: NativeChildState) {
    this.sendChildOutput(child)
    for (const tool of child.tools.values()) {
      this.reviews.cancel(tool.toolCallId)
      this.reviewSourcesByTool.delete(tool.toolCallId)
      if (tool.status !== 'completed' && tool.status !== 'failed') {
        this.emitChild(child, { type: 'tool', tool: { ...tool, status: 'cancelled' } })
      }
    }
    child.tools.clear()
  }

  private finishAllNativeChildren() {
    for (const child of this.nativeChildren.values()) this.finishChildTools(child)
    this.nativeChildren.clear()
    this.announcedRefs.clear()
  }

  private finishTools() {
    this.sendOutput()
    for (const tool of this.tools.values()) {
      this.reviewSourcesByTool.delete(tool.toolCallId)
      if (tool.status !== 'completed' && tool.status !== 'failed') {
        this.emit({ type: 'tool', tool: { ...tool, status: 'cancelled' } })
      }
    }
    this.tools.clear()
  }

  private userText(content: ContentBlock) {
    switch (content.type) {
      // Nimbus adds context of its own to a prompt.
      case 'text': return sentText(content.text)
      case 'resource': return 'text' in content.resource && content.resource.uri.startsWith('nimbus://') ? sentText(content.resource.text) : ''
      case 'image': return '[Image]'
      case 'resource_link': return '@' + content.name
      default: return ''
    }
  }

  private handleSubagentUpdate(update: AcpSubagentUpdate) {
    const child = this.ensureNativeChild(update.sessionId)
    const event: Extract<NativeSubagentEvent, { type: 'status' }> = {
      type: 'status',
      sessionId: child.sessionId
    }
    if (update.title !== undefined) {
      child.title = update.title?.trim() || undefined
      event.title = child.title
    }
    if (update.description !== undefined) {
      child.description = update.description?.trim() || undefined
      event.description = child.description
    }
    if (update.cwd !== undefined) {
      child.cwd = update.cwd ?? undefined
      event.cwd = child.cwd
    }
    if (update.capabilities !== undefined) {
      child.canCancel = update.capabilities !== null && !!update.capabilities.cancel
      event.canCancel = child.canCancel
    }
    if (update.state !== undefined) {
      if (update.state === null) {
        child.state = undefined
      } else {
        const rawState = update.state.state
        const normalized: NativeSubagentState =
          rawState === 'running' || rawState === 'idle' || rawState === 'requires_action' || rawState === 'unknown'
            ? rawState
            : 'unknown'
        child.state = normalized
        event.state = normalized
        if (update.state.state === 'idle' && typeof update.state.stopReason === 'string') {
          event.stopReason = update.state.stopReason
        }
        if (normalized === 'idle') this.finishChildTools(child)
      }
    }
    this.onNativeSubagent?.(event)
  }

  private handleChildSessionMessage(child: NativeChildState, update: AcpSessionMessage) {
    const kind: 'user' | 'text' = update.recipientSessionId === child.sessionId ? 'user' : 'text'
    child.messageKinds.set(update.messageId, kind)
    const text = (update.content ?? [])
      .map(block => (block.type === 'text' ? block.text : ''))
      .filter(Boolean)
      .join('\n')
    if (text) this.emitChild(child, { type: kind, text, messageId: update.messageId })
  }

  private handleChildSessionMessageChunk(child: NativeChildState, update: AcpSessionMessageChunk) {
    if (update.content.type !== 'text' || !update.content.text) return
    const kind = child.messageKinds.get(update.messageId) ?? 'text'
    this.emitChild(child, { type: kind, text: update.content.text, messageId: update.messageId })
  }

  private updateChild(childSessionId: string, update: AcpUpdate) {
    const child = this.nativeChildren.get(childSessionId)
    if (!child) return
    switch (update.sessionUpdate) {
      case 'subagent_update':
        this.handleSubagentUpdate(update)
        break
      case 'session_message':
        this.handleChildSessionMessage(child, update)
        break
      case 'session_message_chunk':
        this.handleChildSessionMessageChunk(child, update)
        break
      case 'user_message_chunk': {
        const text = this.userText(update.content)
        if (text) this.emitChild(child, { type: 'user', text, messageId: update.messageId ?? undefined })
        break
      }
      case 'session_info_update':
        if (update.title?.trim()) {
          child.title = update.title.trim()
          this.onNativeSubagent?.({ type: 'status', sessionId: child.sessionId, title: child.title })
        }
        break
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        if (update.content.type === 'text') this.emitChild(child, {
          type: update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought',
          text: update.content.text, messageId: update.messageId ?? undefined
        })
        break
      case 'tool_call':
      case 'tool_call_update':
        this.toolForChild(child, update)
        break
      case 'notice':
        this.emitChild(child, {
          type: update.severity === 'error' ? 'error' : 'status',
          text: [update.title, update.description].filter(Boolean).join(' — ')
        })
        break
      case 'usage_update':
        this.emitChild(child, { type: 'usage', usage: { used: update.used, size: update.size, cost: update.cost } })
        break
      case 'plan':
        this.emitChild(child, { type: 'plan', plan: { type: 'items', planId: '', entries: update.entries } })
        break
      case 'plan_update':
        this.emitChild(child, { type: 'plan', plan: update.plan })
        break
      case 'plan_removed':
        this.emitChild(child, { type: 'removePlan', planId: update.planId })
        break
    }
  }

  private update(update: AcpUpdate) {
    switch (update.sessionUpdate) {
      case 'subagent_update':
        this.handleSubagentUpdate(update)
        break
      case 'user_message_chunk': {
        // Nimbus already shows what it sent. Only an imported conversation needs these.
        const text = this.replay && this.userText(update.content)
        const messageId = update.messageId ?? undefined
        if (text) this.emit({ type: 'user', text, messageId, cursor: messageId ? this.cursors.get(messageId) : undefined })
        break
      }
      case 'cursor_update': {
        const { anchor } = update
        if (!anchor || !update.capabilities?.fork || !this.sessionId) break
        const cursor = { session: this.sessionId, id: update.cursorId }
        const messageId = 'messageId' in anchor && typeof anchor.messageId === 'string' ? anchor.messageId : undefined
        const toolCallId = 'toolCallId' in anchor && typeof anchor.toolCallId === 'string' ? anchor.toolCallId : undefined
        if (anchor.position === 'before' && anchor.type === 'user_message' && messageId) {
          this.cursors.set(messageId, cursor)
          // Claude announces it after the message instead.
          for (const item of this.replay ?? []) if (item.type === 'user' && item.messageId === messageId) item.cursor = cursor
        } else if (anchor.position === 'after' && (messageId || toolCallId)) this.emit({ type: 'cursor', cursor, messageId, toolCallId })
        break
      }
      case 'session_info_update':
        if (update.title?.trim()) this.emit({ type: 'title', title: update.title.trim() })
        break
      case 'config_option_update':
        this.settings.read(update.configOptions)
        break
      case 'current_mode_update':
        this.settings.mode(update.currentModeId)
        break
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        if (update.content.type === 'text') this.emit({
          type: update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought',
          text: update.content.text, messageId: update.messageId ?? undefined
        })
        break
      case 'tool_call':
      case 'tool_call_update':
        this.tool(update)
        break
      case 'notice':
        this.emit({ type: update.severity === 'error' ? 'error' : 'status',
          text: [update.title, update.description].filter(Boolean).join(' — ') })
        break
      case 'usage_update':
        this.emit({ type: 'usage', usage: { used: update.used, size: update.size, cost: update.cost } })
        break
      case 'available_commands_update':
        this.emit({ type: 'commands', commands: update.availableCommands.map(({ name, description, input }) =>
          ({ name, description, hint: input?.hint })) })
        break
      case 'plan':
        this.emit({ type: 'plan', plan: { type: 'items', planId: '', entries: update.entries } })
        break
      case 'plan_update':
        this.emit({ type: 'plan', plan: update.plan })
        break
      case 'plan_removed':
        this.emit({ type: 'removePlan', planId: update.planId })
        break
    }
  }

  answer(requestId: string, answer: Answer) {
    this.reviews.answer(requestId, answer)
  }

  private askReview(
    review: Parameters<Reviews['ask']>[0],
    signal: AbortSignal,
    source?: ReviewSource,
    toolCallId?: string
  ) {
    this.pendingReviewSource = source
    try {
      return this.reviews.ask(review, signal, toolCallId)
    } finally {
      this.pendingReviewSource = undefined
    }
  }

  private async permission(params: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse> {
    const child = params.sessionId !== this.sessionId ? this.nativeChildren.get(params.sessionId) : undefined
    const source = child ? this.nativeChildReviewSource(child) : this.reviewSource
    if (source) this.reviewSourcesByTool.set(params.toolCall.toolCallId, source)
    const tool = child ? this.toolForChild(child, params.toolCall, true) : this.tool(params.toolCall, true)
    if (tool.status === 'failed' || tool.status === 'completed') return { outcome: { outcome: 'cancelled' } }
    this.pendingReviewSource = source
    let pending: ReturnType<Reviews['permission']>
    try {
      pending = this.reviews.permission(tool, params.options, signal)
    } finally {
      this.pendingReviewSource = undefined
    }
    const answer = await pending
    if (!answer || !('optionId' in answer) || signal.aborted || this.stopping || this.closed) {
      return { outcome: { outcome: 'cancelled' } }
    }
    return { outcome: { outcome: 'selected', optionId: answer.optionId } }
  }

  private ensureStarted() {
    // A session that's resuming has a connection and an ID before the agent is ready for a prompt.
    if (!this.startup && this.connection && this.sessionId) return Promise.resolve()
    this.startup ??= this.start().finally(() => { this.startup = undefined })
    return this.startup
  }

  // Puts back what the person had chosen. Only a mode that can't be restored matters enough to stop for.
  private async restoreChoices(connection: ClientConnection, sessionId: string) {
    const choices = this.choices
    if (!choices) return true
    // A model can change which effort levels and modes there are.
    for (const setting of ['model', 'thought_level', 'mode'] as const) {
      const value = choices[setting]
      if (!value || this.settings.value[setting]?.current === value) continue
      await this.settings.change(connection, sessionId, { setting, value }).catch(() => {})
    }
    this.choices = undefined
    if (!choices.mode || this.settings.value.mode?.current === choices.mode) return true
    this.lostMode = { mode: choices.mode }
    return false
  }

  private async start(load?: string) {
    const early: SessionNotification[] = []
    let ready = false
    const active = () => this.connection === connection && !this.closed
    const app = this.createApp(active, () => ready, early)

    const connection = connect(this.launch, this.project, app)
    this.connection = connection
    connection.closed.then(() => {
      if (active() && !this.operation) {
        if (!this.prompted) {
          this.connection = undefined
          this.sessionId = undefined
          this.resumable = false
        } else {
          this.emit({
            type: this.resumable ? 'status' : 'error',
            text: this.disconnected(connection)
          })
        }
      }
    })

    const resuming = this.sessionId
    const previousMode = this.settings.value.mode?.current
    const restoring = !!this.choices
    try {
      const info = await initializeChat(connection)
      const resumable = this.cacheCapabilities(info)
      if (resuming && !resumable) throw new Error('Resume unavailable.')
      if (load && (!resumable || !info.agentCapabilities?.loadSession)) throw new Error('Load unavailable.')
      const sendSystemPrompt = !resuming && !!this.systemPrompt && this._canSystemPrompt
      const params: NewSessionRequest = {
        cwd: this.project, mcpServers: this.resolveMcpServers(),
        ...(sendSystemPrompt && {
          systemPrompt: { mode: 'append', content: [{ type: 'text', text: this.systemPrompt! }] }
        }),
        ...(this.agent === 'claude' && {
          _meta: { claudeCode: { options: { allowDangerouslySkipPermissions: false } } }
        })
      }
      // A long conversation takes a while to send.
      const options = { cancellationSignal: AbortSignal.timeout(load ? 180_000 : 45_000), stopWaitingOnCancel: true }
      const session = load
        ? { ...await connection.agent.request(methods.agent.session.load, { ...params, sessionId: load }, options), sessionId: load }
        : resuming
        ? { ...await connection.agent.request(methods.agent.session.resume, { ...params, sessionId: resuming }, options), sessionId: resuming }
        : await connection.agent.request(methods.agent.session.new, params, options)
      if (!active() || this.stopping || connection.signal.aborted) throw new Error('Session closed.')
      this.sessionId = session.sessionId
      this.resumable = resumable
      if (sendSystemPrompt) this.systemPromptInjected = true
      this.settings.read(session.configOptions ?? [], session.modes ?? null)
      await this.restoreChoices(connection, session.sessionId)
      const mode = this.settings.value.mode?.current
      if (resuming && !restoring && previousMode !== mode) this.lostMode ??= { mode: previousMode }
      if (!resuming && !load) {
        this.modeBeforeReadOnly = undefined
        await this.applyReadOnlyMode(connection, session.sessionId)
      }
      ready = true
      for (const item of early) this.dispatchUpdate(item)
      early.length = 0
    } catch (error) {
      this.connection = undefined
      connection.close()
      if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
        throw error
      }
      const cause = agentFailure(error, connection, true)
      if (resuming || load) throw new Error(`Could not ${load ? 'open' : 'resume'} this conversation. ` + (cause ?? 'Try again or start a new session.'))
      throw new Error(agents[this.agent].name + ' could not start. ' + (cause ?? 'Check your CLI version, account and project settings.'))
    }
  }

  // Opens a conversation from the agent's own history and returns everything in it.
  async load(sessionId: string) {
    if (this.closed || this.operation || this.startup || this.connection || this.sessionId) throw new Error('Session unavailable.')
    this.operation = 'connecting'
    const replay: SessionUpdate[] = []
    this.replay = replay
    try {
      await this.start(sessionId)
      this.prompted = true
      this.finishTools()
      return { settings: this.settings.value, updates: replay }
    } catch (error) {
      if (error instanceof RequestError && error.code === RequestError.authRequired().code) throw new Error(agents[this.agent].authHelp)
      throw error
    } finally {
      this.replay = undefined
      this.operation = undefined
    }
  }

  // Keeps the agent's name for the session the same as the one in Nimbus, when it has a place for it.
  async rename(title: string) {
    if (!this.connection || !this.sessionId || !this.prompted || !this._canSetTitle) return
    await this.connection.agent.request(methods.agent.session.setTitle, { sessionId: this.sessionId, title })
  }

  async forkFrom(source: Session): Promise<ForkSessionResult> {
    if (source.agent !== this.agent) {
      return { forked: false, reason: 'Native fork requires the same agent.' }
    }
    if (!source.canFork || !source.acpSessionId) {
      return { forked: false, reason: 'This agent session does not support native fork.' }
    }
    return this.fork(source.acpSessionId)
  }

  // Copies a conversation up to a cursor, or all of it.
  async fork(source: string, cursorId?: string): Promise<ForkSessionResult> {
    if (this.closed || this.operation || this.connection || this.sessionId) {
      return { forked: false, reason: 'Target session is already active or closed.' }
    }

    this.operation = 'connecting'
    const early: SessionNotification[] = []
    let ready = false
    const active = () => this.connection === connection && !this.closed
    const app = this.createApp(active, () => ready, early)
    const connection = connect(this.launch, this.project, app)
    this.connection = connection
    connection.closed.then(() => {
      if (active() && !this.operation) {
        this.emit({
          type: this.resumable ? 'status' : 'error',
          text: this.disconnected(connection)
        })
      }
    })

    try {
      const info = await initializeChat(connection)
      const resumable = this.cacheCapabilities(info)
      if (!this._canFork) {
        this.connection = undefined
        connection.close()
        return { forked: false, reason: 'This agent does not advertise session/fork support.' }
      }
      const options = { cancellationSignal: AbortSignal.timeout(45_000), stopWaitingOnCancel: true }
      const session = await connection.agent.request<
        { sessionId: string; modes?: SessionModeState | null; configOptions?: SessionConfigOption[] | null },
        { sessionId: string; cwd: string; mcpServers: McpServer[]; cursorId?: string }
      >(methods.agent.session.fork, {
        sessionId: source, cwd: this.project, mcpServers: this.resolveMcpServers(), ...(cursorId ? { cursorId } : {})
      }, options)
      if (!active() || this.stopping || connection.signal.aborted) {
        throw new Error('Session closed.')
      }
      this.sessionId = session.sessionId
      this.resumable = resumable
      this.prompted = true
      this.settings.read(session.configOptions ?? [], session.modes ?? null)
      if (!await this.restoreChoices(connection, session.sessionId)) {
        throw new Error('Could not keep the permission mode.')
      }
      if (this.readOnly) {
        await this.applyReadOnlyMode(connection, session.sessionId)
      }
      ready = true
      for (const item of early) this.dispatchUpdate(item)
      early.length = 0
      return { forked: true, settings: this.settings.value }
    } catch (error) {
      this.connection = undefined
      connection.close()
      if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
        return { forked: false, reason: agents[this.agent].authHelp }
      }
      return { forked: false, reason: agentFailure(error, connection, true) ?? 'Could not fork this session.' }
    } finally {
      this.operation = undefined
    }
  }

  private hasActiveNativeChild() {
    for (const child of this.nativeChildren.values()) {
      if (child.state === 'running' || child.state === 'requires_action') return true
    }
    return false
  }

  private disconnected(connection: ClientConnection) {
    this.connection = undefined
    this.reviews.cancel()
    this.finishTools()
    this.finishAllNativeChildren()
    const cause = agentFailure(undefined, connection)
    if (!this.resumable) this.close()
    return ['Agent disconnected.', cause, this.resumable
      ? 'The next message will try to resume this conversation.' : 'Start a new session to continue.'].filter(Boolean).join(' ')
  }

  private failure(error: unknown) {
    if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
      if (this.sessionId) this.close()
      return agents[this.agent].authHelp + (this.sessionId ? ' Start a new session.' : ' Then try again.')
    }
    if (this.connection?.signal.aborted) return this.disconnected(this.connection)
    return agentFailure(error, this.connection) ?? 'Could not contact the agent.'
  }

  async preload() {
    if (this.closed) throw new Error('Session closed.')
    if ((!this.startup && this.connection && this.sessionId) || this.operation) return this.settings.value
    await this.ensureStarted()
    if (this.closed || !this.sessionId || !this.connection) throw new Error('Session closed.')
    return this.settings.value
  }

  async configure(change?: Configuration['change']) {
    if (this.operation || this.closed) throw new Error('Session unavailable.')
    this.operation = 'configuring'
    try {
      await this.ensureStarted()
      if (this.closed || !this.sessionId || !this.connection) throw new Error('Session closed.')
      await this.leaveReadOnlyMode(this.connection, this.sessionId)
      if (change?.setting === 'mode') this.modeBeforeReadOnly = undefined
      if (change) await this.settings.change(this.connection, this.sessionId, change)
      if (change?.setting === 'mode') this.lostMode = undefined
      return this.settings.value
    } catch (error) {
      throw new Error(this.failure(error))
    } finally {
      this.operation = undefined
    }
  }

  async prompt(
    text: string, context?: PromptContextPayload, attachments: Attachment[] = [], { ready, note }: { ready?: Promise<unknown>; note?: string } = {}
  ): Promise<PromptOutcome> {
    if (this.closed) throw new Error('Session closed. Start a new session to continue.')
    if (this.operation) throw new Error('This agent is already working.')
    if (context?.readOnly) this.readOnly = true
    this.operation = 'connecting'
    try {
      await this.ensureStarted()
      this.preparing = true
      await ready
      this.preparing = false
      if (this.closed || this.stopping || !this.sessionId || !this.connection) return this.stopping ? 'stopped' : 'failed'
      if (!this.canReadImages && attachments.some(item => item.kind === 'image')) {
        this.emit({ type: 'error', text: agents[this.agent].name + ' can’t read images. Remove them and send again.' })
        return 'unsent'
      }
      // Never send a queued prompt under silently changed permissions. The agent may have started long before it.
      if (this.lostMode) {
        this.lostMode = undefined
        throw new Error('Permission mode changed on resume. Check the mode before sending your message again.')
      }
      if (context?.readOnly || this.readOnly) {
        await this.applyReadOnlyMode(this.connection, this.sessionId)
        if (context?.readOnly && this.permissionPolicy !== 'reject' && !readOnlyMode(this.settings.value.mode?.options ?? [])) {
          this.emit({ type: 'status', text: agents[this.agent].name + ' has no read-only mode. It’s using its current permissions.' })
        }
      } else {
        await this.leaveReadOnlyMode(this.connection, this.sessionId)
      }
      if (this.closed || this.stopping) return this.stopping ? 'stopped' : 'failed'
      this.tools.clear()
      this.prompted = true
      this.operation = 'prompting'
      if (this.canSteer) this.emit({ type: 'steerable' })
      let baseBlocks: ContentBlock[] = context
        ? buildPromptBlocks(text, context, this._canEmbeddedContext)
        : [{ type: 'text', text }]
      if (this.systemPrompt && !this._canSystemPrompt && !this.systemPromptInjected) {
        const body = `<subagent_brief>\n${escapeTag(this.systemPrompt, 'subagent_brief')}\n</subagent_brief>`
        baseBlocks = [contextBlock('nimbus://context/subagent-brief', body, this._canEmbeddedContext), ...baseBlocks]
        this.systemPromptInjected = true
      }
      const prompt = withAttachments(baseBlocks, attachments, this._canEmbeddedContext, note)
      const result = await this.connection.agent.request(methods.agent.session.prompt, {
        sessionId: this.sessionId, prompt
      })
      if (result.stopReason === 'cancelled' || this.stopping) {
        this.stopping = true
        return 'stopped'
      }
      if (result.stopReason !== 'end_turn') {
        this.emit({ type: 'status', text: 'Turn ended — ' + result.stopReason.replaceAll('_', ' ') })
        return 'incomplete'
      }
      return 'completed'
    } catch (error) {
      if (this.closed || this.stopping) return this.stopping ? 'stopped' : 'failed'
      this.finishTools()
      const message = this.failure(error)
      if (!this.sessionId) throw new Error(message)
      this.emit({ type: 'error', text: message })
      return !this.closed && this.operation !== 'prompting' ? 'unsent' : 'failed'
    } finally {
      clearTimeout(this.stopTimer)
      if (this.stopping || this.closed || !this.hasActiveNativeChild()) {
        this.reviews.cancel()
      } else {
        for (const toolCallId of this.tools.keys()) this.reviews.cancel(toolCallId)
      }
      if (this.stopping && !this.closed) {
        this.finishTools()
        const lost = this.connection?.signal.aborted
        if (lost) this.connection = undefined
        if (lost && this.sessionId && !this.resumable) {
          this.emit({ type: 'status', text: 'Stopped. Start a new session to reconnect.' })
          this.close()
        } else {
          this.emit({ type: 'status', text: lost && this.sessionId
            ? 'Stopped. The next message will resume this conversation.' : 'Stopped' })
        }
      }
      this.stopping = false
      this.preparing = false
      this.operation = undefined
    }
  }

  // Adds a message to the running turn. Returns false if there is no turn to add it to.
  async steer(text: string, attachments: Attachment[] = []) {
    const { connection, sessionId } = this
    if (!this.canSteer || this.operation !== 'prompting' || this.stopping || !connection || !sessionId) return false
    const prompt = withAttachments([{ type: 'text', text }], attachments, this._canEmbeddedContext)
    try {
      const result = await connection.agent.request<{ outcome?: string }, {
        sessionId: string; prompt: ContentBlock[]; _meta: { steering: { idleBehavior: 'promptRequired' } }
      }>('_session/steering', { sessionId, prompt, _meta: { steering: { idleBehavior: 'promptRequired' } } })
      return result.outcome === 'injected'
    } catch (error) {
      throw new Error(agentFailure(error, connection) ?? 'Could not add the message to this turn.')
    }
  }

  cancel() {
    if (!this.operation || this.operation === 'configuring' || this.stopping || this.closed) return
    this.stopping = true
    this.reviews.cancel()
    const connection = this.connection
    if (this.operation === 'connecting') return this.preparing ? undefined : connection?.close()
    if (!this.sessionId || !connection) return
    const stop = () => {
      if (this.stopping && this.connection === connection) connection.close()
    }
    this.stopTimer = setTimeout(stop, 5000)
    void connection.agent.notify(methods.agent.session.cancel, { sessionId: this.sessionId }).catch(stop)
  }

  async cancelChild(childSessionId: string) {
    const connection = this.connection
    if (this.closed || !connection || !this.nativeChildren.has(childSessionId)) return
    try {
      await connection.agent.notify(methods.agent.session.cancel, { sessionId: childSessionId })
    } catch {
      // The connection may have closed while cancelling the child.
    }
  }

  // Release the child process for an archived session when the agent can resume later.
  park() {
    if (this.closed || this.operation || this.startup || !this.resumable || !this.sessionId) return false
    const connection = this.connection
    if (!connection) return true
    this.connection = undefined
    connection.close()
    return true
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.stopTimer)
    this.reviews.cancel()
    this.finishTools()
    this.finishAllNativeChildren()
    this.connection?.close()
    this.emit({ type: 'closed' })
  }
}
