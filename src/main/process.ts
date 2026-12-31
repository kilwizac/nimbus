import { spawn } from 'node:child_process'
import { findExecutable } from './agents'

export const inherited = /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|NAMESPACE)$/i

export interface CommandOptions {
  input?: string | Buffer
  timeout?: number
  env?: Record<string, string>
  rawEnv?: NodeJS.ProcessEnv
  maxOutput?: number
  stderrLimit?: number
}

export interface RawCommandResult { code: number; stdout: Buffer; stderr: string }
export interface CommandResult { code: number; stdout: string; stderr: string }

export function cleanGitEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !inherited.test(name)))
  return extra ? { ...base, ...extra } : base
}

export function runRaw(
  file: string, args: string[], cwd: string,
  { input, timeout = 30_000, env, rawEnv, maxOutput = 64 * 1024 * 1024, stderrLimit }: CommandOptions = {}
): Promise<RawCommandResult> {
  return new Promise((done, fail) => {
    const child = spawn(file, args, { cwd, env: rawEnv ?? cleanGitEnv(env), windowsHide: true, stdio: 'pipe', timeout })
    const chunks: Buffer[] = []
    const errors: Buffer[] = []
    let size = 0
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxOutput) child.kill()
      else chunks.push(chunk)
    })
    if (stderrLimit) {
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-stderrLimit) })
    } else {
      child.stderr.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > maxOutput) child.kill()
        else errors.push(chunk)
      })
    }
    // It can stop reading before it has everything.
    child.stdin.on('error', () => {})
    child.on('error', fail)
    child.on('close', code => done({
      code: code ?? 255, stdout: Buffer.concat(chunks), stderr: stderrLimit ? stderr : Buffer.concat(errors).toString('utf8')
    }))
    child.stdin.end(input)
  })
}

export async function run(file: string, args: string[], cwd: string, options?: CommandOptions): Promise<CommandResult> {
  const { code, stdout, stderr } = await runRaw(file, args, cwd, options)
  return { code, stdout: stdout.toString('utf8'), stderr }
}

export function git(cwd: string, args: string[], { env, ...options }: CommandOptions = {}) {
  // Never wait for a password nobody can see being asked for.
  return run(findExecutable('git') ?? 'git', ['-c', 'core.quotePath=false', ...args], cwd, { ...options, env: { GIT_TERMINAL_PROMPT: '0', ...env } })
}
