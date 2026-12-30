import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { getAgentSetup, getLaunch } from '../src/main/agents'
import { readShellEnvironment } from '../src/main/environment'
import { agentInstalled } from '../src/shared/bridge'

// Only exercise launcher resolution. None of these placeholders can run an agent.
function binary(dir: string, name: string) {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, process.platform === 'win32' ? name + '.exe' : name)
  writeFileSync(path, '', { mode: 0o755 })
  return path
}

test('adapters use their bundled CLIs without native installations', ({}, info) => {
  const bin = info.outputPath('bin')
  const file = binary(bin, 'node')
  const env = { PATH: bin }
  const codex = getLaunch('codex', env)!
  const claude = getLaunch('claude', env)!
  expect(codex).toMatchObject({ file, source: 'bundled', env })
  expect(claude).toMatchObject({ file, source: 'bundled', env })
  expect(codex.env.CODEX_PATH).toBeUndefined()
  expect(claude.env.CLAUDE_CODE_EXECUTABLE).toBeUndefined()
  expect(isAbsolute(codex.args[0])).toBe(true)
  expect(isAbsolute(claude.args[0])).toBe(true)
  expect(codex.args).toEqual([expect.stringContaining('codex-acp')])
  expect(claude.args).toEqual([expect.stringContaining('claude-agent-acp')])
  expect(getLaunch('antigravity', env)).toBeUndefined()
  expect(getLaunch('claude-terminal', env)).toBeUndefined()
})

test('a missing CLI is reported ahead of a missing runtime', async ({}, info) => {
  const bin = info.outputPath('bin')
  binary(bin, 'claude')
  const { launchers } = await getAgentSetup(undefined, { PATH: bin })
  expect(launchers).toEqual({
    codex: { source: null, reason: 'missing-cli' },
    claude: { source: null, reason: 'missing-node' },
    antigravity: { source: null, reason: 'missing-cli' }
  })
  expect(Object.values(launchers).map(agentInstalled)).toEqual([false, true, false])
  expect(agentInstalled({ source: 'bundled' })).toBe(false)
})

test('initial discovery only reports launcher sources and setup issues', async ({}, info) => {
  const bin = info.outputPath('private bin')
  binary(bin, 'node')
  binary(bin, 'codex')
  const env = { PATH: bin, CODEX_PATH: 'relative', ANTHROPIC_API_KEY: 'private' }
  expect(await getAgentSetup(undefined, env)).toEqual({
    launchers: {
      codex: { source: null, reason: 'invalid-override' },
      claude: { source: 'bundled' },
      antigravity: { source: null, reason: 'missing-cli' }
    },
    claudeTerminal: false
  })
})

test('the terminal launches native Claude directly with its original authentication options', ({}, info) => {
  const bin = info.outputPath('my bin')
  const cli = binary(bin, 'claude')
  const env = {
    PATH: bin, ANTHROPIC_API_KEY: 'key', ANTHROPIC_AUTH_TOKEN: 'bearer',
    CLAUDE_CODE_OAUTH_TOKEN: 'token', CLAUDE_CONFIG_DIR: info.outputPath('profile')
  }
  expect(getLaunch('claude-terminal', env)).toEqual({ file: cli, args: [], source: 'installed', env })
  const other = binary(info.outputPath('custom'), 'claude')
  expect(getLaunch('claude-terminal', { ...env, CLAUDE_CODE_EXECUTABLE: other })?.file).toBe(other)
  expect(getLaunch('claude-terminal', { ...env, CLAUDE_CODE_EXECUTABLE: './claude' })).toBeUndefined()
})

test('finds native CLIs on absolute PATH entries and prefers explicit overrides', ({}, info) => {
  const bin = info.outputPath('my bin')
  const file = binary(bin, 'node')
  const agy = binary(bin, 'agy')
  const env = { Path: ['.', 'relative', '', bin].join(delimiter) }
  expect(getLaunch('antigravity', env)).toEqual({
    file: agy, args: ['acp'], source: 'installed', env: { PATH: bin }
  })
  for (const agent of ['codex', 'claude'] as const) {
    const cli = binary(bin, agent)
    const key = agent === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE'
    const installed = getLaunch(agent, env)!
    expect(installed).toMatchObject({ file, source: 'installed', env: { [key]: cli } })
    const custom = binary(info.outputPath('custom'), agent)
    const override = getLaunch(agent, { ...env, [key.toLowerCase()]: custom })!
    expect(override.env[key]).toBe(custom)
    expect(override.env[key.toLowerCase()]).toBeUndefined()
    expect(override.args).toEqual(installed.args)
    for (const invalid of ['', agent, './' + agent, bin, join(bin, 'missing.exe')]) {
      expect(getLaunch(agent, { ...env, [key]: invalid })).toBeUndefined()
    }
  }
})

test('rejects missing runtimes, directories and shell launchers', ({}, info) => {
  const bin = info.outputPath('bin')
  mkdirSync(join(bin, process.platform === 'win32' ? 'node.exe' : 'node'), { recursive: true })
  writeFileSync(join(bin, 'agy.cmd'), '')
  const env = { PATH: bin }
  for (const agent of ['codex', 'claude', 'antigravity'] as const) {
    expect(getLaunch(agent, env)).toBeUndefined()
  }
})

test('finds the native executables behind npm and pnpm launchers on Windows', ({}, info) => {
  test.skip(process.platform !== 'win32', 'Other platforms link the executable itself')
  const native = (path: string, header = 'MZ') => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, header)
    return path
  }
  const triple = (process.arch === 'arm64' ? 'aarch64' : 'x86_64') + '-pc-windows-msvc'
  const install = (bin: string, modules: string, shim: (entry: string) => string) => {
    const claude = native(join(modules, '@anthropic-ai/claude-code/bin/claude.exe'))
    const entry = native(join(modules, '@openai/codex/bin/codex.js'), '')
    const platform = join(modules, '@openai/codex-win32-' + process.arch)
    const codex = native(join(platform, 'vendor', triple, 'bin/codex.exe'))
    writeFileSync(join(platform, 'package.json'), '{}')
    writeFileSync(join(bin, 'claude.cmd'), shim(claude))
    writeFileSync(join(bin, 'codex.cmd'), shim(entry))
    return { claude, codex }
  }
  const npm = info.outputPath('npm')
  binary(npm, 'node')
  const pnpm = info.outputPath('pnpm', 'bin')
  binary(pnpm, 'node')
  const installs = [
    [npm, install(npm, join(npm, 'node_modules'), path =>
      `"%_prog%"  "%dp0%\\${path.slice(npm.length + 1)}" %*\r\n`)],
    [pnpm, install(pnpm, info.outputPath('pnpm', 'global', 'node_modules'), path =>
      `@"%~dp0\\node.exe" "%~dp0\\..\\${path.slice(dirname(pnpm).length + 1)}" %*\r\n`)]
  ] as const
  for (const [bin, { claude, codex }] of installs) {
    const env = { PATH: bin }
    expect(getLaunch('claude-terminal', env)?.file).toBe(claude)
    expect(getLaunch('claude', env)).toMatchObject({ source: 'installed', env: { CLAUDE_CODE_EXECUTABLE: claude } })
    expect(getLaunch('codex', env)).toMatchObject({ source: 'installed', env: { CODEX_PATH: codex } })
  }
  // A skipped postinstall leaves a text file in place of the executable.
  writeFileSync(installs[0][1].claude, 'echo "not installed"')
  expect(getLaunch('claude-terminal', { PATH: npm })).toBeUndefined()
  expect(getLaunch('claude', { PATH: npm })?.source).toBe('bundled')
  // A launcher for any other program is ignored.
  writeFileSync(join(npm, 'claude.cmd'), '@"%~dp0\\node.exe" %*')
  expect(getLaunch('claude-terminal', { PATH: npm })).toBeUndefined()
})

test('agents do not join the Claude Code session that started Nimbus', ({}, info) => {
  const bin = info.outputPath('bin')
  binary(bin, 'node')
  binary(bin, 'claude')
  const own = { PATH: bin, ANTHROPIC_API_KEY: 'api', CLAUDE_CONFIG_DIR: info.outputPath('profile') }
  const env = {
    ...own, CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'id', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_EFFORT: 'low',
    CLAUDE_CODE_MESSAGING_SOCKET: 'socket', Claude_Code_Messaging_Token: 'token', CLAUDE_CODE_ENTRYPOINT: 'cli'
  }
  expect(getLaunch('claude-terminal', env)?.env).toEqual(own)
  expect(getLaunch('claude', env)?.env).toEqual({ ...own, CLAUDE_CODE_EXECUTABLE: expect.any(String) })
  expect(getLaunch('codex', env)?.env).toEqual({ PATH: bin })
})

test('isolates provider credentials across agents and preserves Claude OAuth env vars for Claude', ({}, info) => {
  const bin = info.outputPath('bin')
  binary(bin, 'node')
  binary(bin, 'agy')
  const common = { PATH: bin, HOME: info.outputPath('home'), AWS_PROFILE: 'work' }
  const codex = { CODEX_API_KEY: 'codex', OpenAI_API_KEY: 'openai', CODEX_ACCESS_TOKEN: 'token' }
  const claude = {
    ANTHROPIC_API_KEY: 'api', CLAUDE_CODE_USE_BEDROCK: '1', Anthropic_Foundry_API_KEY: 'azure',
    Claude_Code_OAuth_Token: 'token', CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'refresh',
    CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: '3', anthropic_auth_token: 'bearer'
  }
  const google = { GEMINI_API_KEY: 'gemini', Google_API_KEY: 'google' }
  const env = Object.freeze({
    ...common, ...codex, ...claude, ...google,
    Default_Auth_Request: 'automatic login'
  })
  expect(getLaunch('codex', env)?.env).toEqual({ ...common, ...codex })
  expect(getLaunch('claude', env)?.env).toEqual({ ...common, ...claude })
  expect(getLaunch('antigravity', env)?.env).toEqual({ ...common, ...google })
})

// Nimbus asks the shell on a Mac, where an app opened from the Dock doesn't get the PATH set up for a terminal.
test('a shell passes on its variables, whatever else its startup files do', async ({}, info) => {
  test.skip(process.platform === 'win32', 'Windows apps already have the user’s PATH')
  const shell = info.outputPath('shell')
  writeFileSync(shell, `#!/bin/sh
echo 'PATH=/from/a/message'
export PATH=/from/shell NOTE='two lines
SECOND=line' TERM=dumb
/bin/sleep 5 &
[ "$1" = -ilc ] && eval "$2"
/bin/sleep 5
`, { mode: 0o755 })
  const started = Date.now()
  const env = await readShellEnvironment(shell)
  expect(Date.now() - started).toBeLessThan(4_000)
  expect(env).toMatchObject({ PATH: '/from/shell', NOTE: 'two lines\nSECOND=line', HOME: process.env.HOME })
  expect(env).not.toHaveProperty('SECOND')
  expect(env).not.toHaveProperty('TERM')
})

test('a shell that fails or never answers changes nothing', async ({}, info) => {
  test.skip(process.platform === 'win32', 'Windows apps already have the user’s PATH')
  const stuck = info.outputPath('stuck')
  writeFileSync(stuck, '#!/bin/sh\nexec /bin/sleep 60\n', { mode: 0o755 })
  const broken = info.outputPath('broken')
  writeFileSync(broken, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  expect(await readShellEnvironment(stuck, 500)).toEqual({})
  expect(await readShellEnvironment(broken)).toEqual({})
  expect(await readShellEnvironment(info.outputPath('missing'))).toEqual({})
})
