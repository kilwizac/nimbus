import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { client, methods, type AuthStatusResponse } from '@agentclientprotocol/sdk/unstable'
import { type AccountAction, type AccountState, type AgentId } from '../shared/bridge'
import { connect, initialize } from './acp'
import type { Launch } from './agents'
import { claudeCliCommand, execCli } from './validation'

// Only a coarse state leaves the main process. Never copy account identity or
// agent-supplied text into IPC, logs or persistent storage.
const accountStates: Partial<Record<AuthStatusResponse['state'], AccountState>> = {
  unauthenticated: 'setup', not_required: 'not-required', authenticated: 'signed-in'
}
const accountState = (status: AuthStatusResponse): AccountState => accountStates[status.state] ?? 'unknown'

// ACP account labels are display-only and may be stale. Ask the same CLI that
// runs the session which credential it would use, including project settings.
const apiSources = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', '/login managed key', 'apiKeyHelper'])
const clouds = new Set(['bedrock', 'vertex', 'foundry', 'anthropicAws', 'anthropicGoogleCloud', 'mantle'])

function claudeState(stdout: string, exitCode: number): AccountState {
  try {
    const { loggedIn, authMethod, apiProvider, apiKeySource } = JSON.parse(stdout)
    // Exit 1 can also indicate a broken installation. Only trust a signed-out
    // result when the CLI explicitly reports it, and never approve a failed check.
    if (loggedIn === false) return 'setup'
    if (exitCode !== 0 || loggedIn !== true || typeof authMethod !== 'string' || typeof apiProvider !== 'string') {
      return 'unknown'
    }
    if ((authMethod === 'third_party' && clouds.has(apiProvider)) || apiProvider === 'gateway') return 'cloud'
    if (apiProvider === 'firstParty') {
      if (authMethod === 'claude.ai' || authMethod === 'oauth_token') return 'subscription'
      if (authMethod === 'api_key' && apiSources.has(apiKeySource)) return 'api-key'
      if (authMethod === 'api_key_helper' && apiKeySource === 'apiKeyHelper') return 'api-key'
    }
    return 'setup'
  } catch {
    return 'unknown'
  }
}

async function claudeStatus(launch: Launch, cwd: string, signal: AbortSignal): Promise<AccountState> {
  const { file, args } = claudeCliCommand(launch)
  try {
    const { stdout } = await execCli(file, [...args, 'auth', 'status', '--json'], {
      cwd, env: launch.env, signal, timeout: 10_000, maxBuffer: 64 * 1024
    })
    return claudeState(stdout, 0)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 1 &&
        'stdout' in error && typeof error.stdout === 'string') return claudeState(error.stdout, 1)
    return 'failed'
  }
}

function spawnExitCode(file: string, args: string[], launch: Launch, cwd: string, signal: AbortSignal) {
  return new Promise<number | null | undefined>(resolve => {
    const child = spawn(file, args, { cwd, env: launch.env, signal, stdio: 'ignore', windowsHide: true })
    child.once('error', () => resolve(undefined))
    child.once('close', code => resolve(code))
  })
}

async function claudeLogin(launch: Launch, cwd: string, signal: AbortSignal): Promise<AccountState> {
  const { file, args } = claudeCliCommand(launch)
  const exitCode = await spawnExitCode(file, [...args, 'auth', 'login', '--claudeai'], launch, cwd, signal)
  return exitCode !== 0 || signal.aborted ? 'failed' : claudeStatus(launch, cwd, signal)
}

async function checkAntigravity(launch: Launch, cwd: string, signal: AbortSignal): Promise<AccountState> {
  // agy supports an exit-code check but does not advertise ACP auth/status.
  const code = await spawnExitCode(launch.file, ['login', '--status'], launch, cwd, signal)
  return code === undefined ? 'failed' : code === 0 ? 'signed-in' : code === 1 ? 'setup' : 'unknown'
}

export async function runAccountAction(
  agent: AgentId, action: AccountAction, launch: Launch, cwd: string, cancel: AbortSignal
): Promise<AccountState> {
  if (cancel.aborted) return 'failed'
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(action === 'login' ? 180_000 : 20_000)])
  if (agent === 'claude') return action === 'login' ? claudeLogin(launch, cwd, signal) : claudeStatus(launch, cwd, signal)
  if (agent === 'antigravity' && action === 'check') return checkAntigravity(launch, cwd, signal)

  // Codex can answer "unknown" before its app server finishes reading the account.
  let publish: (state: AccountState) => void
  const update = new Promise<AccountState>(resolve => { publish = resolve })
  const app = client({ name: 'Nimbus' }).onNotification(methods.client.auth.statusUpdate, ({ params }) => {
    const state = accountState(params)
    if (state !== 'unknown') publish(state)
  })
  const connection = connect(launch, cwd, app)
  try {
    const info = await initialize(connection, signal)
    const options = { cancellationSignal: signal, stopWaitingOnCancel: true }
    signal.throwIfAborted()
    if (action === 'login') {
      // Only initiate a provider-owned browser flow on a specific user action.
      // No URLs, terminal commands, credentials or method IDs supplied by the UI.
      const methodId = agent === 'codex' ? 'chat-gpt' : 'oauth-personal'
      if (!info.authMethods?.some(method => method.id === methodId && !('type' in method))) return 'failed'
      await connection.agent.request(methods.agent.authenticate, { methodId }, options)
      signal.throwIfAborted()
      return 'signed-in'
    }
    if (!info.agentCapabilities?.auth?.status) return 'unknown'
    const status = await connection.agent.request(methods.agent.auth.status, {}, options)
    const state = accountState(status)
    if (state !== 'unknown') return state
    const wait = AbortSignal.any([signal, connection.signal])
    return await Promise.race([update, delay(2000, 'unknown' as const, { signal: wait })])
  } catch {
    return 'failed'
  } finally {
    connection.close()
  }
}
