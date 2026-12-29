import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import type { AgentId, CliValidation } from '../shared/bridge'
import type { Launch } from './agents'

const exec = promisify(execFile)
const requirePackage = createRequire(import.meta.url)

function versionCommand(agent: 'codex' | 'claude', launch: Launch) {
  const installed = agent === 'codex' ? launch.env.CODEX_PATH : launch.env.CLAUDE_CODE_EXECUTABLE
  if (installed) return { file: installed, args: ['--version'] }
  if (agent === 'claude') return { file: launch.file, args: [...launch.args, '--cli', '--version'] }
  // codex-acp intercepts --version. Resolve its own CLI dependency as the adapter does.
  const cli = createRequire(launch.args[0]).resolve('@openai/codex/bin/codex.js')
  return { file: launch.file, args: [cli, '--version'] }
}

function checkVersion(agent: 'codex' | 'claude', output: string): CliValidation {
  const minimum: unknown = agent === 'codex'
    ? requirePackage('@agentclientprotocol/codex-acp/package.json').minimumCodexVersion
    : requirePackage('@agentclientprotocol/claude-agent-acp/package.json').minimumClaudeCodeVersion
  const numeric = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
  if (typeof minimum !== 'string' || !numeric.test(minimum)) return { issue: 'failed' }
  // Only return a numeric version from the expected CLI. In particular, a
  // different executable (e.g. Node itself) can also answer --version.
  const pattern = agent === 'codex' ? /^codex-cli (\S+)$/ : /^(\S+) \(Claude Code\)$/
  const version = pattern.exec(output.trim())?.[1]
  if (!version || !numeric.test(version)) return { issue: 'unverified', minimum }
  const [major, minor, patch] = version.split('.').map(Number)
  const [minMajor, minMinor, minPatch] = minimum.split('.').map(Number)
  const order = major - minMajor || minor - minMinor || patch - minPatch
  return order < 0 ? { issue: 'outdated', version, minimum } : { version, minimum }
}

export async function validateCli(
  agent: AgentId, launch: Launch, cwd: string, signal: AbortSignal
): Promise<CliValidation> {
  const options = {
    cwd, env: launch.env, windowsHide: true, maxBuffer: 32 * 1024,
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)])
  }
  try {
    options.signal.throwIfAborted()
    if (agent === 'antigravity') {
      // agy prints help to stderr on some platforms. A successful exit alone
      // could also be the top-level help from a CLI without the acp command.
      const task = exec(launch.file, ['acp', '--help'], options)
      task.child.stdin?.end()
      const { stdout, stderr } = await task
      return /^[ \t]*usage:\s+agy(?:\.exe)?\s+acp(?:\s|$)/im.test(stdout + '\n' + stderr)
        ? {} : { issue: 'no-acp' }
    }
    const { file, args } = versionCommand(agent, launch)
    const versionTask = exec(file, args, options)
    versionTask.child.stdin?.end()
    const { stdout } = await versionTask
    const result = checkVersion(agent, stdout)
    // The external Node runtime must also be able to load the chat adapter.
    // Bundled Claude already ran through it via --cli.
    if (result.issue || (agent === 'claude' && launch.source === 'bundled')) return result
    const adapterTask = exec(launch.file, [...launch.args, '--version'], options)
    adapterTask.child.stdin?.end()
    const adapter = await adapterTask.catch(() => undefined)
    options.signal.throwIfAborted()
    return adapter?.stdout.trim() ? result : { ...result, issue: 'adapter-failed' }
  } catch (error) {
    // Never forward paths, command output or child-process errors over IPC.
    if (options.signal.reason?.name === 'TimeoutError') return { issue: 'timeout' }
    if (agent === 'antigravity' && error instanceof Error && 'code' in error && typeof error.code === 'number') {
      return { issue: 'no-acp' }
    }
    return { issue: 'failed' }
  }
}
