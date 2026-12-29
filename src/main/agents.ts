import { constants, accessSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import type { AgentId } from '../shared/bridge'

const resolvePackage = createRequire(import.meta.url).resolve

// Resolve before changing cwd. Never let a selected folder supply an executable.
function executable(name: string) {
  const file = process.platform === 'win32' ? name + '.exe' : name
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) continue
    const path = join(dir, file)
    try {
      accessSync(path, constants.X_OK)
      return path
    } catch {
      // Keep looking on PATH.
    }
  }
}

export interface Launch {
  file: string
  args: string[]
  login: string
}

export function getLaunch(agent: AgentId): Launch | undefined {
  if (agent === 'antigravity') {
    const file = executable('agy')
    if (file) return { file, args: ['acp'], login: 'agy login' }
    return
  }

  const file = executable('node')
  if (!file) return
  if (agent === 'codex') {
    return { file, args: [resolvePackage('@agentclientprotocol/codex-acp')], login: 'codex login' }
  }
  const pkg = resolvePackage('@agentclientprotocol/claude-agent-acp/package.json')
  return { file, args: [join(dirname(pkg), 'dist/index.js')], login: 'claude auth login' }
}
