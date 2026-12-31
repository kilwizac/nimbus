import { expect, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import type { Launch } from '../src/main/agents'
import { launchApp } from './electron'

function cleanEnv(strip: RegExp, overrides: Record<string, string> = {}) {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !strip.test(key)) env[key] = value
  }
  return { ...env, ...overrides }
}

const agyStrip = /^(PATH|CODEX_PATH|CLAUDE_CODE_EXECUTABLE|NODE_OPTIONS)$/i

export const agyEnv = (bin: string, extra: Record<string, string> = {}) =>
  cleanEnv(agyStrip, { PATH: bin, ...extra })

export const terminalEnv = () => cleanEnv(
  /^(CLAUDE_|ANTHROPIC_|NODE_REPL_|NODE_NO_READLINE|FORCE_COLOR)/i,
  { CLAUDE_CODE_EXECUTABLE: process.execPath, NODE_REPL_HISTORY: '', CODEX_PATH: './codex' }
)

// On Windows, Git needs its cmd/ folder on PATH so helpers like git-remote-* resolve during push/worktree ops.
const gitBinDir = () => process.platform === 'win32'
  ? resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../cmd')
  : dirname(execFileSync('which', ['git'], { encoding: 'utf8' }).trim())

export function installFakeCli(bin: string, name: string) {
  mkdirSync(bin, { recursive: true })
  const executable = join(bin, process.platform === 'win32' ? name + '.exe' : name)
  if (process.platform === 'win32') copyFileSync(process.execPath, executable)
  else symlinkSync(process.execPath, executable)
  return executable
}

export async function removeExecutables(...paths: (string | undefined)[]) {
  for (const path of paths) {
    if (!path) continue
    // Windows keeps copied .exe files locked briefly until child processes finish exiting.
    await expect.poll(() => {
      try { unlinkSync(path); return true } catch { return !existsSync(path) }
    }, { timeout: 5000 }).toBe(true)
  }
}

export const readLines = (file: string) =>
  existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []

export const readJsonLines = <T = Record<string, unknown>>(file: string): T[] =>
  readLines(file).map(line => JSON.parse(line) as T)

export const lineNumbers = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`).join('')

export const pasteText = (page: Page, text: string, selector = 'textarea') =>
  page.evaluate(`(() => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', ${JSON.stringify(text)})
    return document.querySelector(${JSON.stringify(selector)}).dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
    )
  })()`) as Promise<boolean>

export function initGitRepo(dir: string, options: {
  branch?: string
  config?: Record<string, string>
  files?: Record<string, string | Buffer>
  commit?: string | false
  bareRemote?: string
  trim?: boolean
} = {}) {
  mkdirSync(dir, { recursive: true })
  const run = (cwd: string, ...args: string[]) => {
    const out = execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    return options.trim ? out.trim() : out
  }
  const git = (...args: string[]) => run(dir, ...args)
  const identify = (cwd: string) => {
    for (const [key, value] of Object.entries({
      'user.name': 'Test', 'user.email': 'test@example.com', 'core.autocrlf': 'false', ...options.config
    })) run(cwd, 'config', key, value)
  }
  if (options.bareRemote) {
    run(dirname(options.bareRemote), 'init', '-q', '--bare', '-b', options.branch ?? 'main', options.bareRemote)
  }
  git('init', '-q', ...(options.branch ? ['-b', options.branch] : []))
  identify(dir)
  const write = (rel: string, content: string | Buffer) => {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), content)
  }
  if (options.files) for (const [rel, content] of Object.entries(options.files)) write(rel, content)
  if (options.commit) {
    git('add', '-A')
    git('commit', '-qm', options.commit)
  }
  if (options.bareRemote) {
    // Forward slashes make a local path look like a remote URL across Windows and POSIX.
    git('remote', 'add', 'origin', options.bareRemote.replaceAll('\\', '/'))
    git('push', '-qu', 'origin', options.branch ?? 'main')
    git('remote', 'set-head', 'origin', options.branch ?? 'main')
  }
  return { git, run, identify, write }
}

export function createAgyFixture(info: TestInfo, options: {
  agentScript?: string
  acpDirs?: string[]
  clis?: string[]
  withGit?: boolean
  env?: Record<string, string>
  nodeOptions?: string
} = {}) {
  const bin = info.outputPath('bin')
  const profile = info.outputPath('profile')
  mkdirSync(bin, { recursive: true })
  mkdirSync(profile, { recursive: true })
  const executables = (options.clis ?? ['agy']).map(name => installFakeCli(bin, name))
  if (options.agentScript) {
    for (const dir of options.acpDirs ?? [profile]) {
      mkdirSync(dir, { recursive: true })
      copyFileSync(options.agentScript, join(dir, 'acp'))
    }
  }
  const env = agyEnv(options.withGit ? bin + delimiter + gitBinDir() : bin, options.env)
  let app: ElectronApplication | undefined
  return {
    bin, profile, env, executables,
    app: () => app!,
    async launch(extraEnv: Record<string, string> = {}) {
      app = await launchApp(info, { profile, env: { ...env, ...extraEnv } })
      // Playwright strips NODE_OPTIONS from Electron launch env; inject post-launch when requested.
      if (options.nodeOptions) {
        await app.evaluate((_electron, value) => { process.env.NODE_OPTIONS = value }, options.nodeOptions)
      }
      return { app, page: await app.firstWindow() }
    },
    async close() { await app?.close(); app = undefined },
    async end() { await app?.close(); app = undefined; await removeExecutables(...executables) }
  }
}

export function inlineAcpPeer(dir: string, name: string, body: string, options: {
  env?: Record<string, string>
  capabilities?: object
  modes?: { currentModeId: string; availableModes: { id: string; name: string }[] }
  sessionId?: string
} = {}) {
  mkdirSync(dir, { recursive: true })
  const file = join(dir, name + '.mjs')
  const log = join(dir, name + '.calls')
  writeFileSync(log, '')
  const modes = options.modes ?? {
    currentModeId: 'ask',
    availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'auto', name: 'Auto' }]
  }
  writeFileSync(file, `
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
    import { createInterface } from 'node:readline'
    const log = ${JSON.stringify(log)}
    const cwd = ${JSON.stringify(dir)}
    const capabilities = ${JSON.stringify(options.capabilities ?? {})}
    const sessionId = ${JSON.stringify(options.sessionId ?? 's1')}
    const modes = ${JSON.stringify(modes)}
    const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
    const record = entry => appendFileSync(log, entry + '\\n')
    async function serve(handlers = {}) {
      for await (const line of createInterface({ input: process.stdin })) {
        const msg = JSON.parse(line)
        const { id, method, params } = msg
        if (handlers.onMessage?.(msg)) continue
        if (handlers.log !== false && method) record(method)
        if (method && handlers[method]) { await handlers[method](msg); continue }
        if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: capabilities } })
        else if (method === 'session/new') send({ id, result: { sessionId, modes } })
        else if (method === 'session/set_mode') { modes.currentModeId = params.modeId; send({ id, result: {} }) }
        else if (method === 'session/prompt') send({ id, result: { stopReason: 'end_turn' } })
      }
    }
    ${body}
  `)
  const launch: Launch = { file: process.execPath, args: [file], env: options.env ?? {}, source: 'bundled' }
  return { cwd: dir, launch, calls: () => readLines(log) }
}

export const ghCheck = (name: string, conclusion: string | null, job: number, startedAt = '2026-01-01T00:00:00Z') => ({
  __typename: 'CheckRun', id: name + job, name, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, startedAt, title: null,
  detailsUrl: `https://github.com/acme/atlas/actions/runs/5/job/${job}`, checkSuite: { workflowRun: { workflow: { name: 'CI' } } }
})

export const ghRollup = (...items: object[]) => ({ state: 'FAILURE', contexts: { totalCount: items.length, nodes: items } })

export const ghThread = (path: string, line: number, body: string, diffHunk: string) => ({
  id: 'T1', isResolved: false, isOutdated: false, path, line, originalLine: line,
  comments: { nodes: [{
    id: 'C1', body, createdAt: '2026-01-02T00:00:00Z', isMinimized: false, author: { login: 'maya' },
    url: 'https://github.com/acme/atlas/pull/7#r1', diffHunk
  }] }
})
