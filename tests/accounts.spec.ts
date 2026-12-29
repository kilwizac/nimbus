import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runAccountAction } from '../src/main/accounts'
import type { Launch } from '../src/main/agents'
import { Session } from '../src/main/session'
import { agents, type AccountAction, type AgentId, type SessionUpdate } from '../src/shared/bridge'

const script = fileURLToPath(new URL('./account-agent.mjs', import.meta.url))
const ready = { protocolVersion: 1, agentCapabilities: { auth: { status: {} } } }
const created = { sessionId: 'test' }
const done = { stopReason: 'end_turn' }
const denied = { error: { code: -32000, message: 'private login link', data: { token: 'private' } } }
const identity = { label: 'Account', active: true, email: 'private@example.org' }
const firstParty = { loggedIn: true, apiProvider: 'firstParty', email: identity.email }
const apiKey = { ...firstParty, authMethod: 'api_key', apiKeySource: 'ANTHROPIC_API_KEY' }
const cloud = { loggedIn: true, authMethod: 'third_party', apiProvider: 'bedrock' }
const subscription = { ...firstParty, authMethod: 'claude.ai', subscriptionType: 'max' }

function peer(...replies: (object | 'pending')[]) {
  const cwd = test.info().outputDir
  mkdirSync(cwd, { recursive: true })
  const log = join(cwd, 'calls')
  writeFileSync(log, '')
  const launch: Launch = {
    file: process.execPath, args: [script], env: { REPLIES: JSON.stringify(replies), CALLS: log }, source: 'bundled'
  }
  return {
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean),
    run: (agent: AgentId, action: AccountAction, cancel = new AbortController()) =>
      runAccountAction(agent, action, launch, cwd, cancel.signal),
    async session(agent: AgentId, run: (session: Session, updates: SessionUpdate[]) => Promise<void>) {
      const updates: SessionUpdate[] = []
      const session = new Session(agent, cwd, launch, update => updates.push(update))
      try { await run(session, updates) } finally { session.close() }
    }
  }
}

for (const [agent, id] of [['codex', 'chat-gpt'], ['antigravity', 'oauth-personal']] as const) {
  test(`${agent} starts only the advertised browser method on explicit login`, async () => {
    const methods = [{ id: 'other', name: 'Other' }, { id, name: 'Browser' }]
    const agentPeer = peer(
      { ...ready, authMethods: [methods[0]] },
      { ...ready, authMethods: [{ id, name: 'Shell', type: 'terminal', args: ['login'] }] },
      { ...ready, authMethods: methods }, {}
    )
    expect(await agentPeer.run(agent, 'login')).toBe('failed')
    expect(await agentPeer.run(agent, 'login')).toBe('failed')
    expect(await agentPeer.run(agent, 'login')).toBe('signed-in')
    expect(agentPeer.calls()).toEqual(['initialize', 'initialize', 'initialize', 'authenticate ' + id])
  })
}

test('cancels a pending browser sign-in', async () => {
  const agent = peer({ ...ready, authMethods: [{ id: 'chat-gpt', name: 'Browser' }] }, 'pending')
  const cancel = new AbortController()
  const result = agent.run('codex', 'login', cancel)
  await expect.poll(agent.calls).toContain('authenticate chat-gpt')
  cancel.abort()
  expect(await result).toBe('failed')
})

test('a cancelled account action starts no process and rejected login data stays private', async () => {
  const agent = peer({ ...ready, authMethods: [{ id: 'chat-gpt', name: 'Browser' }] }, denied)
  const cancel = new AbortController()
  cancel.abort()
  expect(await agent.run('claude', 'check', cancel)).toBe('failed')
  expect(await agent.run('codex', 'login', cancel)).toBe('failed')
  expect(await agent.run('codex', 'login')).toBe('failed')
  expect(agent.calls()).toEqual(['initialize', 'authenticate chat-gpt'])
})

test('Codex account checks wait for a delayed status and return only the state', async () => {
  const agent = peer(ready, { delayed: { state: 'authenticated', accounts: [identity] } })
  expect(await agent.run('codex', 'check')).toBe('signed-in')
  expect(agent.calls()).toEqual(['initialize', 'auth/status'])
})

test('Codex skips status if the agent does not advertise support', async () => {
  const agent = peer({ protocolVersion: 1, agentCapabilities: {} })
  expect(await agent.run('codex', 'check')).toBe('unknown')
  expect(agent.calls()).toEqual(['initialize'])
})

test('startup errors never expose the underlying worker log', async () => {
  const agent = peer(ready, { error: { code: -32603, message: 'private CLI output' } })
  await agent.session('codex', async session => {
    await expect(session.configure()).rejects.toThrow(/^Codex could not start\. Check your CLI version, account and project settings\.$/)
  })
})

test('Claude supports subscription login via CLI and checks subscription, API key, and cloud status', async () => {
  const agent = peer(
    {}, subscription,
    { loggedIn: false },
    subscription,
    { ...firstParty, authMethod: 'oauth_token' },
    { ...apiKey, apiKeySource: 'ANTHROPIC_API_KEY' },
    { ...apiKey, apiKeySource: '/login managed key' },
    { ...firstParty, authMethod: 'api_key_helper', apiKeySource: 'apiKeyHelper' },
    { ...apiKey, apiKeySource: 'ANTHROPIC_AUTH_TOKEN' },
    cloud,
    { loggedIn: true, authMethod: 'third_party', apiProvider: 'gateway' }
  )
  expect(await agent.run('claude', 'login')).toBe('subscription')
  expect(await agent.run('claude', 'check')).toBe('setup')
  expect(await agent.run('claude', 'check')).toBe('subscription')
  expect(await agent.run('claude', 'check')).toBe('subscription')
  expect(await agent.run('claude', 'check')).toBe('api-key')
  expect(await agent.run('claude', 'check')).toBe('api-key')
  expect(await agent.run('claude', 'check')).toBe('api-key')
  expect(await agent.run('claude', 'check')).toBe('api-key')
  expect(await agent.run('claude', 'check')).toBe('cloud')
  expect(await agent.run('claude', 'check')).toBe('cloud')
  expect(agent.calls()).toEqual([
    'cli-login', 'cli-status', 'cli-status', 'cli-status', 'cli-status',
    'cli-status', 'cli-status', 'cli-status', 'cli-status', 'cli-status', 'cli-status'
  ])
})

test('cancels a pending Claude subscription sign-in', async () => {
  const agent = peer('pending')
  const cancel = new AbortController()
  const result = agent.run('claude', 'login', cancel)
  await expect.poll(agent.calls).toContain('cli-login')
  cancel.abort()
  expect(await result).toBe('failed')
})

test('Claude distinguishes malformed or failed checks from an explicit signed-out result', async () => {
  const agent = peer(
    { stdout: 'private CLI output', exitCode: 1 },
    { ...apiKey, loggedIn: 'true' },
    { ...apiKey, exitCode: 1 },
    { ...apiKey, exitCode: 2 },
    { loggedIn: false },
    { ...subscription, exitCode: 1 }
  )
  for (const expected of ['unknown', 'unknown', 'unknown', 'failed', 'setup', 'unknown']) {
    expect(await agent.run('claude', 'check')).toBe(expected)
  }
})

test('Claude sessions connect and prompt directly without a billing gate', async () => {
  const agent = peer(ready, created, done)
  await agent.session('claude', async (session, updates) => {
    expect(await session.prompt('hello from subscription')).toBe('completed')
    expect(updates).not.toContainEqual({ type: 'closed' })
  })
  expect(agent.calls()).toEqual(['initialize', 'session/new', 'session/prompt'])
})

test('Claude surfaces authHelp when ACP reports authRequired', async () => {
  const agent = peer(ready, denied)
  await agent.session('claude', async session => {
    await expect(session.prompt('needs sign-in')).rejects.toThrow(new Error(agents.claude.authHelp + ' Then try again.'))
  })
  expect(agent.calls()).toEqual(['initialize', 'session/new'])
})

test('auth errors hide private details and allow retry only before a session is established', async () => {
  const agent = peer(ready, denied, ready, created, denied)
  await agent.session('codex', async (session, updates) => {
    await expect(session.prompt('first')).rejects.toThrow(new Error(agents.codex.authHelp + ' Then try again.'))
    await session.prompt('retry')
    expect(updates).toEqual([
      { type: 'settings', settings: {} }, { type: 'closed' },
      { type: 'error', text: agents.codex.authHelp + ' Start a new session.' }
    ])
    await expect(session.prompt('third')).rejects.toThrow('Session closed')
  })
  expect(agent.calls()).toEqual(['initialize', 'session/new', 'initialize', 'session/new', 'session/prompt'])
})
