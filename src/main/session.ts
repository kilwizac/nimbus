import {
  client, CreateElicitationRequest, methods, RequestError,
  type ClientConnection, type ContentBlock, type RequestPermissionRequest, type RequestPermissionResponse,
  type NewSessionRequest, type SessionConfigOption, type SessionModeState,
  type SessionNotification, type SessionUpdate as AcpUpdate, type ToolCallUpdate
} from '@agentclientprotocol/sdk'
import {
  agents, type AgentId, type Answer, type Attachment, type Choice, type Configuration, type ForkSessionResult,
  type PromptContextPayload, type PromptOutcome, type SessionUpdate, type Tool
} from '../shared/bridge'
import { agentFailure, connect, initializeChat } from './acp'
import type { Launch } from './agents'
import { withAttachments } from './attachments'
import { parseForm } from './forms'
import { buildPromptBlocks } from './handoff'
import { Reviews } from './reviews'
import { SessionSettings } from './settings'

const READ_ONLY_MODE_RE = /read[- ]?only/i

// Claude and Antigravity have no read-only mode. Plan is the one that doesn't edit files.
function readOnlyMode(options: Choice['options']) {
  return options.find(option => READ_ONLY_MODE_RE.test(option.value) || READ_ONLY_MODE_RE.test(option.name))
    ?? options.find(option => option.value === 'plan')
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
  private readOnly = false
  // The mode Nimbus switched away from to make this session read-only.
  private modeBeforeReadOnly?: { from: string; to: string }
  private systemPrompt?: string
  private settings = new SessionSettings(settings => this.emit({ type: 'settings', settings }))
  private tools = new Map<string, Tool>()
  private outputs = new Map<string, { text: string; replace: boolean }>()
  private outputTimer?: NodeJS.Timeout
  private reviews = new Reviews(update => this.emit(update))
  private operation?: 'configuring' | 'connecting' | 'prompting'
  private startup?: Promise<void>
  private prompted = false
  private stopping = false
  private stopTimer?: NodeJS.Timeout
  private closed = false

  constructor(
    readonly agent: AgentId,
    readonly project: string,
    private readonly launch: Launch,
    private readonly emit: (update: SessionUpdate) => void
  ) {}

  get canFork(): boolean {
    return this._canFork
  }

  get canSystemPrompt(): boolean {
    return this._canSystemPrompt
  }

  get canEmbeddedContext(): boolean {
    return this._canEmbeddedContext
  }

  get acpSessionId(): string | undefined {
    return this.sessionId
  }

  configureOptions(options: { readOnly?: boolean; systemPrompt?: string }) {
    if (options.readOnly !== undefined) this.readOnly = options.readOnly
    if (options.systemPrompt !== undefined) this.systemPrompt = options.systemPrompt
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
    const canAsk = (sessionId: string) => isActive() && this.operation === 'prompting' && !this.stopping && sessionId === this.sessionId
    return client({ name: 'Nimbus' })
      .onNotification(methods.client.session.update, ({ params }) => {
        if (!isActive()) return
        if (!isReady()) early.push(params)
        else if (params.sessionId === this.sessionId) this.update(params.update)
      })
      .onRequest(methods.client.session.requestPermission, ({ params, signal }) => {
        if (!canAsk(params.sessionId) || signal.aborted) return { outcome: { outcome: 'cancelled' } }
        return this.permission(params, signal)
      })
      .onRequest(methods.client.elicitation.create, async ({ params, signal }) => {
        if (!CreateElicitationRequest.isForm(params) || !('sessionId' in params) || !canAsk(params.sessionId)) {
          return { action: 'cancel' }
        }
        const form = parseForm(params.requestedSchema)
        if (!form) {
          this.emit({ type: 'status', text: 'The agent requested an unsupported form. No answers were sent.' })
          return { action: 'cancel' }
        }
        const answer = await this.reviews.ask({ kind: 'form', form, message: params.message }, signal, params.toolCallId ?? undefined)
        if (signal.aborted || !canAsk(params.sessionId) || answer === undefined) return { action: 'cancel' }
        return answer && 'answers' in answer ? { action: 'accept', content: answer.answers } : { action: 'decline' }
      })
  }

  private cacheCapabilities(info: Awaited<ReturnType<typeof initializeChat>>) {
    const sessionCaps = info.agentCapabilities?.sessionCapabilities
    this._canFork = !!(sessionCaps as { fork?: unknown } | undefined)?.fork
    this._canSystemPrompt = !!sessionCaps?.systemPrompt
    this._canEmbeddedContext = !!info.agentCapabilities?.promptCapabilities?.embeddedContext
    this.canReadImages = !!info.agentCapabilities?.promptCapabilities?.image
    // An extension that the Codex and Claude adapters share.
    this.canSteer = (info._meta?.steering as { supported?: unknown } | undefined)?.supported === true
    if (this.canSteer) this.emit({ type: 'steerable' })
    return !!sessionCaps?.resume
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
    this.emit({ type: 'tool', tool })
    if (tool.status === 'completed' || tool.status === 'failed') this.reviews.cancel(toolCallId)
    else if (!requesting && (update.content || update.locations || update.rawInput != null || update.title || update.kind)) {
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

  private sendOutput() {
    clearTimeout(this.outputTimer)
    this.outputTimer = undefined
    for (const [toolCallId, output] of this.outputs) this.emit({ type: 'output', toolCallId, ...output })
    this.outputs.clear()
  }

  private finishTools() {
    this.sendOutput()
    for (const tool of this.tools.values()) {
      if (tool.status !== 'completed' && tool.status !== 'failed') {
        this.emit({ type: 'tool', tool: { ...tool, status: 'cancelled' } })
      }
    }
    this.tools.clear()
  }

  private update(update: AcpUpdate) {
    switch (update.sessionUpdate) {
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

  private async permission(params: RequestPermissionRequest, signal: AbortSignal): Promise<RequestPermissionResponse> {
    const tool = this.tool(params.toolCall, true)
    if (tool.status === 'failed' || tool.status === 'completed') return { outcome: { outcome: 'cancelled' } }
    const answer = await this.reviews.permission(tool, params.options, signal)
    if (!answer || !('optionId' in answer) || signal.aborted || this.stopping || this.closed) {
      return { outcome: { outcome: 'cancelled' } }
    }
    return { outcome: { outcome: 'selected', optionId: answer.optionId } }
  }

  private ensureStarted() {
    if (this.connection && this.sessionId) return Promise.resolve()
    this.startup ??= this.start().finally(() => { this.startup = undefined })
    return this.startup
  }

  private async start() {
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
    try {
      const info = await initializeChat(connection)
      const resumable = this.cacheCapabilities(info)
      if (resuming && !resumable) throw new Error('Resume unavailable.')
      const params: NewSessionRequest = {
        cwd: this.project, mcpServers: [],
        ...(!resuming && this.systemPrompt && this._canSystemPrompt && {
          systemPrompt: { mode: 'append', content: [{ type: 'text', text: this.systemPrompt }] }
        }),
        ...(this.agent === 'claude' && {
          _meta: { claudeCode: { options: { allowDangerouslySkipPermissions: false } } }
        })
      }
      const options = { cancellationSignal: AbortSignal.timeout(45_000), stopWaitingOnCancel: true }
      const session = resuming
        ? { ...await connection.agent.request(methods.agent.session.resume, { ...params, sessionId: resuming }, options), sessionId: resuming }
        : await connection.agent.request(methods.agent.session.new, params, options)
      if (!active() || this.stopping || connection.signal.aborted) throw new Error('Session closed.')
      this.sessionId = session.sessionId
      this.resumable = resumable
      this.settings.read(session.configOptions ?? [], session.modes ?? null)
      if (!resuming) {
        this.modeBeforeReadOnly = undefined
        await this.applyReadOnlyMode(connection, session.sessionId)
      }
      ready = true
      for (const params of early) if (params.sessionId === this.sessionId) this.update(params.update)
      early.length = 0
    } catch (error) {
      this.connection = undefined
      connection.close()
      if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
        throw error
      }
      const cause = agentFailure(error, connection, true)
      if (resuming) throw new Error('Could not resume this conversation. ' + (cause ?? 'Try again or start a new session.'))
      throw new Error(agents[this.agent].name + ' could not start. ' + (cause ?? 'Check your CLI version, account and project settings.'))
    }
    // Never send a queued prompt under silently changed permissions after resume.
    if (resuming && previousMode !== this.settings.value.mode?.current) {
      throw new Error('Permission mode changed on resume. Check the mode before sending your message again.')
    }
  }

  async forkFrom(source: Session): Promise<ForkSessionResult> {
    if (this.closed || this.operation || this.connection || this.sessionId) {
      return { forked: false, reason: 'Target session is already active or closed.' }
    }
    if (source.agent !== this.agent) {
      return { forked: false, reason: 'Native fork requires the same agent.' }
    }
    if (!source.canFork || !source.acpSessionId) {
      return { forked: false, reason: 'This agent session does not support native fork.' }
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
        { sessionId: string; cwd: string; mcpServers: [] }
      >('session/fork', { sessionId: source.acpSessionId, cwd: this.project, mcpServers: [] }, options)
      if (!active() || this.stopping || connection.signal.aborted) {
        throw new Error('Session closed.')
      }
      this.sessionId = session.sessionId
      this.resumable = resumable
      this.prompted = true
      this.settings.read(session.configOptions ?? [], session.modes ?? null)
      if (this.readOnly) {
        await this.applyReadOnlyMode(connection, session.sessionId)
      }
      ready = true
      for (const params of early) if (params.sessionId === this.sessionId) this.update(params.update)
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

  private disconnected(connection: ClientConnection) {
    this.connection = undefined
    this.reviews.cancel()
    this.finishTools()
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
    if ((this.connection && this.sessionId) || this.operation) return this.settings.value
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
      return this.settings.value
    } catch (error) {
      throw new Error(this.failure(error))
    } finally {
      this.operation = undefined
    }
  }

  async prompt(text: string, context?: PromptContextPayload, attachments: Attachment[] = []): Promise<PromptOutcome> {
    if (this.closed) throw new Error('Session closed. Start a new session to continue.')
    if (this.operation) throw new Error('This agent is already working.')
    if (context?.readOnly) this.readOnly = true
    this.operation = 'connecting'
    try {
      await this.ensureStarted()
      if (this.closed || !this.sessionId || !this.connection) return this.stopping ? 'stopped' : 'failed'
      if (!this.canReadImages && attachments.some(item => item.kind === 'image')) {
        this.emit({ type: 'error', text: agents[this.agent].name + ' can’t read images. Remove them and send again.' })
        return 'unsent'
      }
      if (context?.readOnly) {
        await this.applyReadOnlyMode(this.connection, this.sessionId)
        if (!readOnlyMode(this.settings.value.mode?.options ?? [])) {
          this.emit({ type: 'status', text: agents[this.agent].name + ' has no read-only mode. It’s using its current permissions.' })
        }
      } else {
        await this.leaveReadOnlyMode(this.connection, this.sessionId)
      }
      if (this.closed || this.stopping) return this.stopping ? 'stopped' : 'failed'
      this.tools.clear()
      this.prompted = true
      this.operation = 'prompting'
      const prompt = withAttachments(context
        ? buildPromptBlocks(text, context, this._canEmbeddedContext)
        : [{ type: 'text', text }], attachments, this._canEmbeddedContext)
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
      this.reviews.cancel()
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
    if (this.operation === 'connecting') return connection?.close()
    if (!this.sessionId || !connection) return
    const stop = () => {
      if (this.stopping && this.connection === connection) connection.close()
    }
    this.stopTimer = setTimeout(stop, 5000)
    void connection.agent.notify(methods.agent.session.cancel, { sessionId: this.sessionId }).catch(stop)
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
    this.connection?.close()
    this.emit({ type: 'closed' })
  }
}
