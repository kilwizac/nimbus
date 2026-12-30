import { constants, accessSync, closeSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { agentIds, type AgentId, type AgentSetup, type LauncherInfo, type LauncherIssue } from '../shared/bridge'
import { validateCli } from './validation'

const resolvePackage = createRequire(import.meta.url).resolve

const windows = process.platform === 'win32'

function absolute(path: string) {
  // On Windows a single leading slash still depends on the current drive.
  return isAbsolute(path) && (!windows || /^(?:[a-z]:|[\\/]{2})/i.test(path))
}

function isExecutable(path: string) {
  if (!absolute(path) || (windows && !/\.exe$/i.test(path))) return false
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

// npm and pnpm put .cmd launchers on PATH. Never run one through a shell. Read
// which package it starts, then use the native executable inside that package.
const packageEntries: Record<string, string> = {
  claude: '\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',
  codex: '\\node_modules\\@openai\\codex\\bin\\codex.js'
}

function isNative(path: string) {
  if (!isExecutable(path)) return false
  // A blocked postinstall script leaves a text placeholder at claude.exe.
  const file = openSync(path, 'r')
  try {
    const header = Buffer.alloc(2)
    readSync(file, header)
    return header.toString('latin1') === 'MZ'
  } finally {
    closeSync(file)
  }
}

function packagedCli(dir: string, name: string) {
  const entry = packageEntries[name]
  if (!windows || !entry) return
  try {
    const shim = readFileSync(join(dir, name + '.cmd'), 'utf8')
    for (const [, target] of shim.matchAll(/"%(?:~dp0|dp0%)\\([^"%\r\n]+)"/g)) {
      const path = join(dir, target)
      if (!path.toLowerCase().endsWith(entry)) continue
      if (name === 'claude') return isNative(path) ? path : undefined
      // Codex keeps its executable in a platform package, which pnpm only links from the real path.
      const platform = createRequire(realpathSync(path)).resolve(`@openai/codex-win32-${process.arch}/package.json`)
      const triple = (process.arch === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc'
      const cli = join(dirname(platform), 'vendor', triple, 'bin', 'codex.exe')
      return isNative(cli) ? cli : undefined
    }
  } catch {
    // No launcher here, or its package is incomplete.
  }
}

// A Claude Code session exports these to the commands it runs. If one started
// Nimbus, its agents must not act as part of that session.
const claudeSession = new Set([
  'CLAUDECODE', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_CHILD_NOTES_DIR', 'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS',
  'CLAUDE_CODE_MESSAGING_SOCKET', 'CLAUDE_CODE_MESSAGING_TOKEN', 'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_ENTRYPOINT'
])

type LauncherId = AgentId | 'claude-terminal'

function agentEnvironment(agent: LauncherId, input: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(input)) {
    const name = key.toUpperCase()
    if (value === undefined || name === 'DEFAULT_AUTH_REQUEST' || claudeSession.has(name)) continue
    if (agent !== 'codex' && /^(CODEX|OPENAI|AZURE_OPENAI|CHATGPT)_/.test(name)) continue
    if (agent !== 'claude' && agent !== 'claude-terminal' && /^(ANTHROPIC|CLAUDE)_/.test(name)) continue
    if (agent !== 'antigravity' && (
      /^(AGY|ANTIGRAVITY|GEMINI|GOOGLE_GEMINI|GOOGLE_GENAI)_/.test(name) ||
      /^(GOOGLE|GOOGLE_AI|GOOGLE_GENERATIVE_AI)_API_KEY$/.test(name)
    )) continue
    // Normalize launcher keys so Windows can't pick up a second, unchecked spelling.
    if (name === 'PATH' || name === 'CODEX_PATH' || name === 'CLAUDE_CODE_EXECUTABLE') env[name] = value
    else env[key] = value
  }
  return env
}

function adapterPath(agent: 'codex' | 'claude') {
  try {
    const path = agent === 'codex'
      ? resolvePackage('@agentclientprotocol/codex-acp')
      : join(dirname(resolvePackage('@agentclientprotocol/claude-agent-acp/package.json')), 'dist/index.js')
    if (statSync(path).isFile()) return path
  } catch {
    // Missing adapters are reported as unavailable in the agent picker.
  }
}

export interface Launch {
  file: string
  args: string[]
  env: NodeJS.ProcessEnv
  source: 'installed' | 'bundled'
}

// Never let a selected folder supply an executable.
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env) {
  const path = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? ''
  return path.split(delimiter).filter(absolute)
    .map(dir => join(dir, windows ? name + '.exe' : name)).find(isExecutable)
}

function resolveLaunch(agent: LauncherId, env: NodeJS.ProcessEnv): Launch | LauncherIssue {
  const childEnv = agentEnvironment(agent, env)
  // Resolve before changing cwd. Never let a selected folder supply an executable.
  const dirs = (childEnv.PATH ?? '').split(delimiter).filter(absolute)
  childEnv.PATH = dirs.join(delimiter)
  const find = (name: string) => {
    for (const dir of dirs) {
      const path = join(dir, windows ? name + '.exe' : name)
      const file = isExecutable(path) ? path : packagedCli(dir, name)
      if (file) return file
    }
  }

  if (agent === 'antigravity') {
    const file = find('agy')
    if (file) return { file, args: ['acp'], env: childEnv, source: 'installed' }
    return 'missing-cli'
  }

  const key = agent === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE'
  const override = childEnv[key]
  if (override !== undefined && !isExecutable(override)) return 'invalid-override'
  const cli = override ?? find(agent === 'codex' ? 'codex' : 'claude')
  if (agent === 'claude-terminal') {
    if (cli) return { file: cli, args: [], env: childEnv, source: 'installed' }
    return 'missing-cli'
  }
  const file = find('node')
  if (!file) return cli ? 'missing-node' : 'missing-cli'
  const adapter = adapterPath(agent)
  if (!adapter) return cli ? 'missing-adapter' : 'missing-cli'
  if (cli) childEnv[key] = cli
  const args = [adapter]
  return { file, args, env: childEnv, source: cli ? 'installed' : 'bundled' }
}

export function getLaunch(agent: LauncherId, env: NodeJS.ProcessEnv = process.env): Launch | undefined {
  const result = resolveLaunch(agent, env)
  return typeof result === 'string' ? undefined : result
}

// Discovery at startup only inspects files. Run CLI probes on explicit request,
// using the same launchers as sessions, without sending paths or env to the UI.
export async function getAgentSetup(
  check?: { cwd: string; signal: AbortSignal; onUpdate?: (setup: AgentSetup) => void },
  env: NodeJS.ProcessEnv = process.env
): Promise<AgentSetup> {
  const resolved = {
    codex: resolveLaunch('codex', env),
    claude: resolveLaunch('claude', env),
    antigravity: resolveLaunch('antigravity', env)
  }
  const launchers: Record<AgentId, LauncherInfo> = {
    codex: typeof resolved.codex === 'string' ? { source: null, reason: resolved.codex } : { source: resolved.codex.source },
    claude: typeof resolved.claude === 'string' ? { source: null, reason: resolved.claude } : { source: resolved.claude.source },
    antigravity: typeof resolved.antigravity === 'string' ? { source: null, reason: resolved.antigravity } : { source: resolved.antigravity.source }
  }
  const claudeTerminal = !!getLaunch('claude-terminal', env)
  if (!check) return { launchers, claudeTerminal }
  await Promise.all(agentIds.map(async agent => {
    const result = resolved[agent]
    // Only an installed CLI can be used, so there's no need to run a bundled one.
    if (typeof result === 'string' || result.source !== 'installed') return
    const validation = await validateCli(agent, result, check.cwd, check.signal)
    if (check.signal.aborted) return
    launchers[agent] = { source: result.source, validation }
    check.onUpdate?.({ launchers: { ...launchers }, claudeTerminal })
  }))
  return { launchers, claudeTerminal }
}
