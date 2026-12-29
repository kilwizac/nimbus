import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { getAgentSetup, getLaunch } from '../src/main/agents'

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
  expect(claude.args).toEqual([expect.stringContaining('claude-agent-acp'), '--hide-claude-auth'])
  expect(getLaunch('antigravity', env)).toBeUndefined()
  expect(getLaunch('claude-terminal', env)).toBeUndefined()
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

test('isolates provider credentials and removes Claude OAuth and automatic login overrides', ({}, info) => {
  const bin = info.outputPath('bin')
  binary(bin, 'node')
  binary(bin, 'agy')
  const common = { PATH: bin, HOME: info.outputPath('home'), AWS_PROFILE: 'work' }
  const codex = { CODEX_API_KEY: 'codex', OpenAI_API_KEY: 'openai', CODEX_ACCESS_TOKEN: 'token' }
  const claude = { ANTHROPIC_API_KEY: 'api', CLAUDE_CODE_USE_BEDROCK: '1', Anthropic_Foundry_API_KEY: 'azure' }
  const google = { GEMINI_API_KEY: 'gemini', Google_API_KEY: 'google' }
  const env = Object.freeze({
    ...common, ...codex, ...claude, ...google,
    Claude_Code_OAuth_Token: 'token', CLAUDE_CODE_OAUTH_REFRESH_TOKEN: 'refresh',
    CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR: '3', anthropic_auth_token: 'bearer',
    Default_Auth_Request: 'automatic login'
  })
  expect(getLaunch('codex', env)?.env).toEqual({ ...common, ...codex })
  expect(getLaunch('claude', env)?.env).toEqual({ ...common, ...claude })
  expect(getLaunch('antigravity', env)?.env).toEqual({ ...common, ...google })
})
