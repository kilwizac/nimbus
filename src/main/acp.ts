import { spawn } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import { client } from '@agentclientprotocol/sdk'
import {
  methods, ndJsonStream, PROTOCOL_VERSION, RequestError,
  type ClientApp, type ClientCapabilities, type ClientConnection
} from '@agentclientprotocol/sdk/unstable'
import type { Launch } from './agents'

// Only chat connections collect a short diagnostic tail. Startup errors and
// stderr can include credentials or entire logs, so only return known causes.
const stderr = new WeakMap<ClientConnection, string>()
const causes: [RegExp, string][] = [
  [/usage.?limit|quota.?exceeded|rate.?limit|spendLimitExceeded|sessionBudgetExceeded/i, 'Usage limit reached.'],
  [/context.?window.?exceeded|prompt too long/i, 'The prompt exceeds the context window.'],
  [/server.?overloaded/i, 'The provider is overloaded. Try again later.'],
  [/model.?not.?found/i, 'That model is unavailable. Choose another model.'],
  [/proxy_invalid|invalid proxy/i, 'Check your proxy settings.'],
  [/invalid settings|invalid config|malformed JSON/i, 'Check the agent’s configuration files.'],
  [/is too old|unknown option '--initialize-fields/i, 'Update the CLI and run Check CLIs in Settings → Agents.'],
  [/cannot find (module|package)|MODULE_NOT_FOUND/i, 'An adapter dependency is missing. Reinstall dependencies.'],
  [/ENOENT|cwd_unavailable/i, 'Check that the project directory and CLI still exist.'],
  [/EACCES|EPERM|permission denied/i, 'Check file and executable permissions.'],
  [/ECONNREFUSED|ENOTFOUND|ETIMEDOUT|transport_lost/i, 'The agent could not connect to its service.'],
  [/worker_shutdown|process exited unexpectedly/i, 'The agent worker exited unexpectedly.'],
  [/Unsupported ACP version/i, 'The agent uses an unsupported ACP version.']
]

function knownCause(text: unknown) {
  if (typeof text === 'string') return causes.find(([pattern]) => pattern.test(text))?.[1]
}

export function agentFailure(error: unknown, connection?: ClientConnection, starting = false) {
  if (error instanceof RequestError && error.code === RequestError.authRequired().code) return
  const data = error instanceof RequestError ? error.data : undefined
  const fields = data && typeof data === 'object' ? data as Record<string, unknown> : undefined
  const detail = fields?.message ?? data
  const message = error instanceof Error ? error.message : undefined
  const cause = knownCause(fields?.startupFailureReason) ?? knownCause(fields?.errorKind)
    ?? knownCause(fields?.codexErrorInfo)
  if (cause && detail === 'Codex turn failed.') return cause
  if (!starting && !connection?.signal.aborted) {
    if (!(error instanceof RequestError)) return message
    // ACP errors may wrap the user-facing reason in data.message. Never
    // stringify the rest of the payload or display a multiline worker log.
    for (const reason of [detail, message]) {
      if (typeof reason === 'string' && reason.trim() && reason !== 'Internal error' && reason.length <= 500 &&
          !/[\r\n\x1b@]|:\/\/|bearer|token|api[_ -]?key|password|secret|sk-/i.test(reason)) return reason
    }
  }
  return cause ?? knownCause(detail) ?? knownCause(message)
    ?? (connection && (starting || connection.signal.aborted) ? knownCause(stderr.get(connection)) : undefined)
}

// Agents that haven't exited yet, by the folder they run in. Windows can't remove a folder before that.
const processes = new Map<string, Set<Promise<void>>>()

export async function agentsGone(cwd: string) {
  await Promise.race([Promise.all(processes.get(cwd) ?? []), new Promise(resolve => setTimeout(resolve, 8_000))])
}

// Each conversation or account operation owns a separate stdio connection. Only chat passes in a client
// with draft ACP features, for cursors. The draft schema also drops usage limits it finds incomplete.
export function connect(launch: Launch, cwd: string, app = client({ name: 'Nimbus' }) as unknown as ClientApp) {
  const child = spawn(launch.file, launch.args, {
    cwd, env: launch.env, windowsHide: true, stdio: 'pipe'
  })
  const running = processes.get(cwd) ?? new Set()
  processes.set(cwd, running)
  const gone = new Promise<void>(resolve => child.once('close', () => resolve()).once('error', () => resolve())).then(() => {
    running.delete(gone)
    if (!running.size && processes.get(cwd) === running) processes.delete(cwd)
  })
  running.add(gone)
  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
  const connection = app.connect(stream)
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    const previous = stderr.get(connection)
    if (previous !== undefined) stderr.set(connection, (previous + chunk).slice(-4096))
  })
  child.on('error', error => connection.close(error))
  child.stdin.on('error', error => connection.close(error))
  connection.closed.then(() => {
    // EOF lets the adapter shut down its own workers. Never forward stderr to the UI.
    child.stdin.end()
    if (child.exitCode !== null || child.signalCode !== null) return
    const kill = setTimeout(() => child.kill(), 2000)
    child.once('close', () => clearTimeout(kill))
  })
  return connection
}

export function initializeChat(connection: ClientConnection) {
  stderr.set(connection, '')
  return initialize(connection, undefined, {
    // Cursors mark where a conversation can branch, which editing an earlier message needs.
    session: { notices: {}, cursors: {} }, subagents: {}, elicitation: { form: {} }, plan: {},
    // Codex and Claude send a command's output as it runs to clients that ask for it.
    _meta: { terminal_output_delta: true }
  })
}

export async function initialize(
  connection: ClientConnection, signal = AbortSignal.timeout(45_000), clientCapabilities: ClientCapabilities = {}
) {
  const info = await connection.agent.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities,
    clientInfo: { name: 'nimbus', version: '0.3.0' }
  }, { cancellationSignal: signal, stopWaitingOnCancel: true })
  if (info.protocolVersion !== PROTOCOL_VERSION) throw new Error('Unsupported ACP version.')
  return info
}
