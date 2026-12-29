import {
  client, methods, RequestError,
  type SessionConfigOption, type ClientConnection, type RequestPermissionRequest, type RequestPermissionResponse,
  type SessionUpdate as AcpUpdate
} from '@agentclientprotocol/sdk'
import { agents, type AgentId, type Configuration, type Settings, type SessionUpdate } from '../shared/bridge'
import { requireClaudeBilling } from './accounts'
import { connect, initialize } from './acp'
import type { Launch } from './agents'

type PermissionHandler = (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>

export class Session {
  private connection?: ClientConnection
  private sessionId?: string
  private stopping?: NodeJS.Timeout
  private settings: Settings = {}
  private configIds = new Map<string, string>()
  private busy = false
  private closed = false

  constructor(
    readonly agent: AgentId,
    readonly project: string,
    private readonly launch: Launch,
    private readonly trust: () => Promise<boolean>,
    private readonly emit: (update: SessionUpdate) => void,
    private readonly permission: PermissionHandler
  ) {}

  private readSettings(config: SessionConfigOption[]) {
    this.settings = {}
    this.configIds.clear()
    for (const option of config) {
      const key = option.category ?? option.id
      if (option.type !== 'select' || (key !== 'model' && key !== 'thought_level')) continue
      const choices = option.options.flatMap(item => 'options' in item ? item.options : [item])
      this.settings[key] = {
        current: option.currentValue,
        options: choices.map(({ value, name }) => ({ value, name }))
      }
      this.configIds.set(key, option.id)
    }
    this.emit({ type: 'settings', settings: this.settings })
  }

  private update(update: AcpUpdate) {
    if (this.closed) return
    switch (update.sessionUpdate) {
      case 'config_option_update':
        this.readSettings(update.configOptions)
        break
      case 'agent_message_chunk':
        if (update.content.type === 'text') this.emit({ type: 'text', text: update.content.text })
        break
      case 'tool_call':
      case 'tool_call_update':
        this.emit({
          type: 'tool', id: update.toolCallId,
          title: update.title ?? undefined, status: update.status ?? undefined
        })
        break
      case 'notice':
        this.emit({ type: 'status', text: [update.title, update.description].filter(Boolean).join(' — ') })
        break
    }
  }

  private async start() {
    // Even opening a model picker can load project hooks during session/new.
    if (!await this.trust() || this.closed) throw new Error('Agent launch cancelled.')
    const app = client({ name: 'Nimbus' })
      .onNotification(methods.client.session.update, ({ params }) => {
        if (params.sessionId === this.sessionId) this.update(params.update)
      })
      .onRequest(methods.client.session.requestPermission, async ({ params }) => {
        if (this.closed || this.stopping || !this.sessionId || params.sessionId !== this.sessionId) {
          return { outcome: { outcome: 'cancelled' } }
        }
        const choice = await this.permission(params)
        return this.closed || this.stopping ? { outcome: { outcome: 'cancelled' } } : choice
      })

    const connection = connect(this.launch, this.project, app)
    this.connection = connection
    connection.closed.then(() => {
      if (this.connection === connection && !this.closed && !this.busy) {
        this.emit({ type: 'error', text: 'Agent disconnected. Start a new session to continue.' })
        this.close()
      }
    })

    await initialize(connection)
    if (this.agent === 'claude') {
      await requireClaudeBilling(this.launch, this.project, connection.signal)
    }
    const session = await connection.agent.request(methods.agent.session.new, {
      cwd: this.project, mcpServers: [],
      ...(this.agent === 'claude' && {
        _meta: { claudeCode: { options: { allowDangerouslySkipPermissions: false } } }
      })
    }, { cancellationSignal: AbortSignal.timeout(45_000), stopWaitingOnCancel: true })
    this.sessionId = session.sessionId
    this.readSettings(session.configOptions ?? [])
  }

  private failure(error: unknown) {
    // A failed handshake can be retried after external login. An established
    // conversation cannot be silently replaced with a fresh agent session.
    const starting = !this.sessionId && !!this.connection
    if (!this.sessionId) {
      this.connection?.close()
      this.connection = undefined
    } else if (this.connection?.signal.aborted) this.close()
    if (error instanceof RequestError && error.code === RequestError.authRequired().code) {
      if (this.sessionId) this.close()
      return agents[this.agent].authHelp + (this.sessionId ? ' Start a new session.' : ' Then try again.')
    }
    // Some adapters put the entire worker stderr in a startup error.
    if (starting) return agents[this.agent].name + ' could not start. Check your CLI version, account and project settings.'
    return error instanceof Error ? error.message : 'Could not contact the agent.'
  }

  async configure(change?: Configuration['change']) {
    if (this.busy || this.closed) throw new Error('Session unavailable.')
    this.busy = true
    try {
      if (!this.connection) await this.start()
      if (this.closed || !this.sessionId || !this.connection) throw new Error('Session closed.')
      if (change) {
        const { setting, value } = change
        const configId = this.configIds.get(setting)
        if (!configId || !this.settings[setting]?.options.some(option => option.value === value)) {
          throw new Error('That option is unavailable for this session.')
        }
        const result = await this.connection.agent.request(methods.agent.session.setConfigOption, {
          sessionId: this.sessionId, configId, value
        }, { cancellationSignal: AbortSignal.timeout(30_000), stopWaitingOnCancel: true })
        this.readSettings(result.configOptions)
      }
      return this.settings
    } catch (error) {
      throw new Error(this.failure(error))
    } finally {
      this.busy = false
    }
  }

  async prompt(text: string) {
    if (this.closed) throw new Error('Session closed. Start a new session to continue.')
    if (this.busy) throw new Error('This agent is already working.')
    this.busy = true
    try {
      if (!this.connection) await this.start()
      if (this.closed || !this.sessionId || !this.connection) return
      if (this.agent === 'claude') await requireClaudeBilling(this.launch, this.project, this.connection.signal)
      if (this.closed) return
      if (this.stopping) return this.emit({ type: 'status', text: 'Stopped' })
      const result = await this.connection.agent.request(methods.agent.session.prompt, {
        sessionId: this.sessionId, prompt: [{ type: 'text', text }]
      })
      if (result.stopReason !== 'end_turn') {
        this.emit({ type: 'status', text: result.stopReason === 'cancelled'
          ? 'Stopped' : 'Turn ended — ' + result.stopReason.replaceAll('_', ' ') })
      }
    } catch (error) {
      if (this.closed) return
      const message = this.failure(error)
      if (!this.sessionId) throw new Error(message)
      this.emit({ type: 'error', text: message })
    } finally {
      clearTimeout(this.stopping)
      this.stopping = undefined
      this.busy = false
    }
  }

  cancel() {
    if (!this.busy || this.stopping) return
    const stop = () => {
      this.emit({ type: 'status', text: 'Stopped. Start a new session to reconnect.' })
      this.close()
    }
    if (!this.sessionId || !this.connection) return stop()
    this.stopping = setTimeout(stop, 5000)
    void this.connection.agent.notify(methods.agent.session.cancel, { sessionId: this.sessionId })
      .catch(stop)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.emit({ type: 'closed' })
    clearTimeout(this.stopping)
    this.connection?.close()
  }
}
