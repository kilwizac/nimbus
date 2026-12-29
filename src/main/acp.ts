import { spawn } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import {
  client, methods, ndJsonStream, PROTOCOL_VERSION, type ClientConnection
} from '@agentclientprotocol/sdk'
import type { Launch } from './agents'

// Each conversation or account operation owns a separate stdio connection.
export function connect(launch: Launch, cwd: string, app = client({ name: 'Nimbus' })) {
  const child = spawn(launch.file, launch.args, {
    cwd, env: launch.env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
  })
  const stream = ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout))
  const connection = app.connect(stream)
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

export async function initialize(connection: ClientConnection, signal = AbortSignal.timeout(45_000)) {
  const info = await connection.agent.request(methods.agent.initialize, {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
    clientInfo: { name: 'nimbus', version: '0.1.0' }
  }, { cancellationSignal: signal, stopWaitingOnCancel: true })
  if (info.protocolVersion !== PROTOCOL_VERSION) throw new Error('Unsupported ACP version.')
  return info
}
