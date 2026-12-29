import { constants, accessSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import type { AgentId } from '../shared/bridge'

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

type LauncherId = AgentId | 'claude-terminal'

function agentEnvironment(agent: LauncherId, input: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(input)) {
    const name = key.toUpperCase()
    if (value === undefined || name === 'DEFAULT_AUTH_REQUEST') continue
    // The interactive CLI owns all its built-in authentication methods.
    if (agent !== 'claude-terminal' && (
      name === 'ANTHROPIC_AUTH_TOKEN' || /^(CLAUDE_CODE|CLAUDE|ANTHROPIC)_OAUTH_/.test(name)
    )) continue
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

export function getLaunch(agent: LauncherId, env: NodeJS.ProcessEnv = process.env): Launch | undefined {
  const childEnv = agentEnvironment(agent, env)
  // Resolve before changing cwd. Never let a selected folder supply an executable.
  const dirs = (childEnv.PATH ?? '').split(delimiter).filter(absolute)
  childEnv.PATH = dirs.join(delimiter)
  const find = (name: string) => dirs.map(dir => join(dir, windows ? name + '.exe' : name)).find(isExecutable)

  if (agent === 'antigravity') {
    const file = find('agy')
    if (file) return { file, args: ['acp'], env: childEnv, source: 'installed' }
    return
  }

  const key = agent === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE'
  const override = childEnv[key]
  if (override !== undefined && !isExecutable(override)) return
  const cli = override ?? find(agent === 'codex' ? 'codex' : 'claude')
  if (agent === 'claude-terminal') {
    if (cli) return { file: cli, args: [], env: childEnv, source: 'installed' }
    return
  }
  const file = find('node')
  const adapter = adapterPath(agent)
  if (!file || !adapter) return
  if (cli) childEnv[key] = cli
  const args = agent === 'claude' ? [adapter, '--hide-claude-auth'] : [adapter]
  return { file, args, env: childEnv, source: cli ? 'installed' : 'bundled' }
}
