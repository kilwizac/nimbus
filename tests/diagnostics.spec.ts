import { RequestError } from '@agentclientprotocol/sdk'
import { expect, test } from '@playwright/test'
import { agentFailure, connect, initialize, initializeChat } from '../src/main/acp'

function peer(script: string) {
  return connect({
    file: process.execPath, source: 'installed', env: {},
    args: ['--input-type=module', '-e', `
      import { createInterface } from 'node:readline'
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, params } = JSON.parse(line)
        ${script}
      }
    `]
  }, process.cwd())
}

test('only chat connections advertise notices, plans, form elicitation and command output', async () => {
  for (const chat of [true, false]) {
    const connection = peer(`
      const result = { protocolVersion: 1, agentCapabilities: {}, _meta: params.clientCapabilities }
      console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
    `)
    try {
      const info = chat ? await initializeChat(connection) : await initialize(connection)
      expect(info._meta).toEqual(chat ? {
        session: { notices: {}, cursors: {} }, plan: {}, subagents: {}, elicitation: { form: {} }, _meta: { terminal_output_delta: true }
      } : {})
    } finally {
      connection.close()
    }
  }
})

test('startup failures use only known causes from the tail of adapter stderr', async () => {
  const connection = peer(`
    console.error('Usage limit reached', 'x'.repeat(128 * 1024))
    process.stderr.write('EACCES private path, token and user@example.org', () => process.exit(1))
  `)
  await expect(initializeChat(connection)).rejects.toThrow()
  expect(agentFailure(undefined, connection, true)).toBe('Check file and executable permissions.')
})

test('ACP errors preserve the provider message without forwarding private details or login failures', () => {
  const wrapped = RequestError.internalError({ message: 'Usage limit reached', token: 'private' })
  expect(agentFailure(wrapped)).toBe('Usage limit reached')
  expect(agentFailure(RequestError.internalError('Usage limit reached'))).toBe('Usage limit reached')
  expect(agentFailure(RequestError.authRequired({ message: 'private login link' }))).toBeUndefined()
  expect(agentFailure(RequestError.internalError({ message: 'output\nprivate credentials' }))).toBeUndefined()
  expect(agentFailure(RequestError.internalError({ errorKind: 'rate_limit' }))).toBe('Usage limit reached.')
  const codex = RequestError.internalError({ message: 'Codex turn failed.', codexErrorInfo: 'contextWindowExceeded' })
  expect(agentFailure(codex)).toContain('context window')
})
