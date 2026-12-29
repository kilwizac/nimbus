import {
  client, CreateElicitationRequest, methods, RequestError,
  type ClientConnection, type RequestPermissionRequest, type RequestPermissionResponse,
  type NewSessionRequest, type SessionNotification, type SessionUpdate as AcpUpdate, type ToolCallUpdate
} from '@agentclientprotocol/sdk'
import { agents, type AgentId, type Answer, type Configuration, type PromptOutcome, type SessionUpdate, type Tool } from '../shared/bridge'
import { BillingCheckError, requireClaudeBilling, SubscriptionError } from './accounts'
import { agentFailure, connect, initializeChat } from './acp'
import type { Launch } from './agents'
import { parseForm } from './forms'
import { Reviews } from './reviews'
import { SessionSettings } from './settings'

export class Session {
  private connection?: ClientConnection
  private sessionId?: string
  private resumable = false
  private settings = new SessionSettings(settings => this.emit({ type: 'settings', settings }))
  private tools = new Map<string, Tool>()
  private reviews = new Reviews(update => this.emit(update))
  private operation?: 'configuring' | 'connecting' | 'billing' | 'prompting'
  private startup?: Promise<void>
  private prompted = false
  private billing?: AbortController
  private stopping = false
  private stopTimer?: NodeJS.Timeout
  private closed = false

  constructor(
    readonly agent: AgentId,
    readonly project: string,
    private readonly launch: Launch,
    private readonly emit: (update: SessionUpdate) => void
  ) {}

  private tool(update: ToolCallUpdate, requesting = false) {
    // ACP sends sparse updates, including on request_permission. In particular,
    // Codex sends diff hunks on tool_call and only paths on the request.
    const { toolCallId } = update
    const previous = this.tools.get(toolCallId)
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
      rawOutput: update.rawOutput ?? previous?.rawOutput
    }
    this.tools.set(toolCallId, tool)
    this.emit({ type: 'tool', tool })
    if (tool.status === 'completed' || tool.status === 'failed') this.reviews.cancel(toolCallId)
    else if (!requesting && (update.content || update.locations || update.rawInput != null || update.title || update.kind)) {
      this.reviews.refresh(tool)
    }
    return tool
  }

  private finishTools() {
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
    const canAsk = (sessionId: string) => active() && this.operation === 'prompting' && !this.stopping && sessionId === this.sessionId
    const app = client({ name: 'Nimbus' })
      .onNotification(methods.client.session.update, ({ params }) => {
        if (!active()) return
        if (!ready) early.push(params)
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
      const resumable = !!info.agentCapabilities?.sessionCapabilities?.resume
      if (resuming && !resumable) throw new Error('Resume unavailable.')
      if (this.agent === 'claude') await requireClaudeBilling(this.launch, this.project, connection.signal)
      const params: NewSessionRequest = {
        cwd: this.project, mcpServers: [],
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
      ready = true
      for (const params of early) if (params.sessionId === this.sessionId) this.update(params.update)
      early.length = 0
    } catch (error) {
      this.connection = undefined
      connection.close()
      if (error instanceof BillingCheckError || error instanceof SubscriptionError ||
          error instanceof RequestError && error.code === RequestError.authRequired().code) {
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
    if (error instanceof SubscriptionError) {
      if (this.sessionId) this.close()
      return error.message + (this.sessionId ? ' Start a new session.' : '')
    }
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
      if (change) await this.settings.change(this.connection, this.sessionId, change)
      return this.settings.value
    } catch (error) {
      throw new Error(this.failure(error))
    } finally {
      this.operation = undefined
    }
  }

  async prompt(text: string): Promise<PromptOutcome> {
    if (this.closed) throw new Error('Session closed. Start a new session to continue.')
    if (this.operation) throw new Error('This agent is already working.')
    this.operation = 'connecting'
    try {
      await this.ensureStarted()
      if (this.closed || !this.sessionId || !this.connection) return this.stopping ? 'stopped' : 'failed'
      if (this.agent === 'claude') {
        this.operation = 'billing'
        this.billing = new AbortController()
        await requireClaudeBilling(this.launch, this.project, AbortSignal.any([this.connection.signal, this.billing.signal]))
      }
      if (this.closed || this.stopping) return this.stopping ? 'stopped' : 'failed'
      this.tools.clear()
      this.prompted = true
      this.operation = 'prompting'
      const result = await this.connection.agent.request(methods.agent.session.prompt, {
        sessionId: this.sessionId, prompt: [{ type: 'text', text }]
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
      this.billing = undefined
      this.stopping = false
      this.operation = undefined
    }
  }

  cancel() {
    if (!this.operation || this.operation === 'configuring' || this.stopping || this.closed) return
    this.stopping = true
    this.reviews.cancel()
    const connection = this.connection
    if (this.operation === 'connecting') return connection?.close()
    if (this.operation === 'billing') return this.billing?.abort()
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
