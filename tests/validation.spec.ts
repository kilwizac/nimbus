import { expect, test } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { validateCli } from '../src/main/validation'
import type { AgentId } from '../src/shared/bridge'

// Stand in for the exact bundled CLI entry points and agy's acp subcommand.
function probe(agent: AgentId, body: string, signal = new AbortController().signal) {
  const cwd = test.info().outputDir
  const adapter = join(cwd, 'adapter.mjs')
  const script = agent === 'codex' ? join(cwd, 'node_modules/@openai/codex/bin/codex.js')
    : agent === 'claude' ? adapter : join(cwd, 'acp')
  const expected = agent === 'antigravity' ? ['--help']
    : agent === 'claude' ? ['--hide-claude-auth', '--cli', '--version'] : ['--version']
  mkdirSync(dirname(script), { recursive: true })
  if (agent === 'codex') writeFileSync(adapter, 'if (process.argv[2] === "--version") console.log("codex-acp 2.18.0")')
  writeFileSync(script, `
    if (JSON.stringify(process.argv.slice(2)) !== process.env.EXPECTED) process.exit(2)
    ${body}
  `)
  return validateCli(agent, {
    file: process.execPath, env: { EXPECTED: JSON.stringify(expected) },
    args: agent === 'claude' ? [adapter, '--hide-claude-auth'] : agent === 'codex' ? [adapter] : ['acp'],
    source: agent === 'antigravity' ? 'installed' : 'bundled'
  }, cwd, signal)
}

test('checks the bundled Codex CLI against its adapter minimum numerically', async () => {
  const minimum = '0.166.0'
  expect(await probe('codex', 'console.log("codex-cli 0.99.9")')).toEqual({
    issue: 'outdated', version: '0.99.9', minimum
  })
  expect(await probe('codex', 'console.log("codex-cli 0.166.0")')).toEqual({ version: minimum, minimum })
})

test('checks Claude Code itself via the adapter and rejects invalid responses', async () => {
  const minimum = '2.1.327'
  expect(await probe('claude', 'console.log("2.1.326 (Claude Code)")')).toEqual({
    issue: 'outdated', version: '2.1.326', minimum
  })
  expect(await probe('claude', 'console.log("2.2.0 (Claude Code)")')).toEqual({ version: '2.2.0', minimum })
  expect(await probe('claude', 'console.log("private 2.2.0 (Claude Code)")')).toEqual({ issue: 'unverified', minimum })
  expect(await probe('claude', 'console.error("private"); process.exit(1)')).toEqual({ issue: 'failed' })
})

test('an installed override that reports the wrong product is not a verified CLI', async ({}, info) => {
  mkdirSync(info.outputDir, { recursive: true })
  for (const agent of ['codex', 'claude'] as const) {
    const key = agent === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE'
    const result = await validateCli(agent, {
      file: 'unused', args: [], env: { [key]: process.execPath }, source: 'installed'
    }, info.outputDir, new AbortController().signal)
    expect(result.issue).toBe('unverified')
    expect(result.version).toBeUndefined()
  }
})

test('a compatible Codex CLI still needs a working Node adapter', async ({}, info) => {
  const cli = join(info.outputDir, 'node_modules/@openai/codex/bin/codex.js')
  mkdirSync(dirname(cli), { recursive: true })
  writeFileSync(cli, 'console.log("codex-cli 0.180.0")')
  const result = await validateCli('codex', {
    file: process.execPath, args: [join(info.outputDir, 'missing.mjs')], env: {}, source: 'bundled'
  }, info.outputDir, new AbortController().signal)
  expect(result.issue).toBe('adapter-failed')
})

test('Antigravity must successfully return help for acp', async () => {
  expect(await probe('antigravity', 'console.error("Usage: agy.exe acp [flags]")')).toEqual({})
  expect(await probe('antigravity', 'console.log("Usage: agy acp [flags]")')).toEqual({})
  expect(await probe('antigravity', 'console.log("Usage: agy [command]\\nExample:\\n  agy acp")')).toEqual({ issue: 'no-acp' })
  expect(await probe('antigravity', 'console.log("Usage: agy acp"); process.exit(1)')).toEqual({ issue: 'no-acp' })
})

test('validation limits output and honors timeouts and cancellation', async () => {
  expect(await probe('codex', 'console.log("x".repeat(100000))')).toEqual({ issue: 'failed' })
  const hang = 'setInterval(() => {}, 1000)'
  expect(await probe('claude', hang, AbortSignal.timeout(100))).toEqual({ issue: 'timeout' })
  const controller = new AbortController()
  const result = probe('claude', hang, controller.signal)
  controller.abort()
  expect(await result).toEqual({ issue: 'failed' })
})
