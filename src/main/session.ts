import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import {
  client, methods, ndJsonStream, PROTOCOL_VERSION, RequestError,
  type ClientConnection, type RequestPermissionRequest, type RequestPermissionResponse,
  type SessionUpdate as AcpUpdate
} from '@agentclientprotocol/sdk'
import type { AgentId, SessionUpdate } from '../shared/bridge'
import type { Launch } from './agents'

type PermissionHandler = (request: RequestPermissionRequest) => Promise<RequestPermissionResponse>

export class Session {
  private child?: ChildProcessWithoutNullStreams
  private connection?: ClientConnection
  private sessionId?: string
  private stopping?: NodeJS.Timeout
  private busy = false
  private closed = false

  constructor(
    readonly agent: AgentId,
    readonly project: string,
    private readonly launch: Launch,
    private readonly emit: (update: SessionUpdate) => void,
    private readonly permission: PermissionHandler
  ) {}

  private update(update: AcpUpdate) {
    if (this.closed) return
    switch (update.sessionUpdate) {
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
    const child = spawn(this.launch.file, this.launch.args, {
      cwd: this.project, windowsHide: true, stdio: 'pipe'
    })
    this.child = child
    // Drain logs independently of the protocol stream. They may contain secrets.
    child.stderr.resume()
    const app = client({ name: 'Nimbus' })
      .onNotification(methods.client.session.update, ({ params }) => {
        if (params.sessionId === this.sessionId) this.update(params.update)
      })
      .onRequest(methods.client.session.requestPermission, ({ params }) => {
        if (this.closed || this.stopping || params.sessionId !== this.sessionId) {
          return { outcome: { outcome: 'cancelled' } }
        }
        return this.permission(params)
      })

    const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
    const connection = app.connect(stream)
    this.connection = connection
    child.on('error', (error) => connection.close(error))
    child.stdin.on('error', (error) => connection.close(error))
    connection.closed.then(() => {
      if (!this.closed && !this.busy) {
        this.emit({ type: 'error', text: 'Agent disconnected. Start a new session to continue.' })
        this.close()
      }
    })

    const options = { cancellationSignal: AbortSignal.timeout(45_000), stopWaitingOnCancel: true }
    const info = await connection.agent.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {},
      clientInfo: { name: 'nimbus', version: '0.1.0' }
    }, options)
    if (info.protocolVersion !== PROTOCOL_VERSION) throw new Error('Unsupported ACP version.')
    const session = await connection.agent.request(methods.agent.session.new, {
      cwd: this.project, mcpServers: []
    }, options)
    this.sessionId = session.sessionId
  }

  async prompt(text: string) {
    if (this.closed) throw new Error('Session closed. Start a new session to continue.')
    if (this.busy) throw new Error('This agent is already working.')
    this.busy = true
    try {
      if (!this.connection) await this.start()
      if (this.closed || !this.sessionId || !this.connection) return
      const result = await this.connection.agent.request(methods.agent.session.prompt, {
        sessionId: this.sessionId, prompt: [{ type: 'text', text }]
      })
      if (result.stopReason !== 'end_turn') {
        this.emit({ type: 'status', text: result.stopReason === 'cancelled'
          ? 'Stopped' : 'Turn ended — ' + result.stopReason.replaceAll('_', ' ') })
      }
    } catch (error) {
      if (this.closed) return
      if (!this.sessionId || this.connection?.signal.aborted) this.close()
      const message = error instanceof RequestError && error.code === -32000
        ? 'Sign in with “' + this.launch.login + '” in a terminal, then start a new session.'
        : error instanceof Error ? error.message : 'Could not contact the agent.'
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
    // EOF lets the adapter shut down its own worker processes first.
    const child = this.child
    if (child) {
      child.stdin.end()
      const kill = setTimeout(() => child.kill(), 2000)
      child.once('close', () => clearTimeout(kill))
    }
  }
}
