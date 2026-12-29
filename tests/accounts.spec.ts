import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runAccountAction } from '../src/main/accounts'
import type { Launch } from '../src/main/agents'
import { Session } from '../src/main/session'
import { agents, claudeSubscriptionHelp, type AccountAction, type AgentId, type SessionUpdate } from '../src/shared/bridge'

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
const unknown = { ...firstParty, authMethod: 'unknown' }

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

test('Claude leaves sign-in to the CLI and checks Console and helper keys without ACP', async () => {
  const agent = peer(
    { loggedIn: false },
    { ...apiKey, apiKeySource: '/login managed key' },
    { ...firstParty, authMethod: 'api_key_helper', apiKeySource: 'apiKeyHelper' }
  )
  expect(await agent.run('claude', 'login')).toBe('setup')
  expect(await agent.run('claude', 'check')).toBe('setup')
  expect(await agent.run('claude', 'check')).toBe('api-key')
  expect(await agent.run('claude', 'check')).toBe('api-key')
  expect(agent.calls()).toEqual(['cli-status', 'cli-status', 'cli-status'])
})

test('Claude distinguishes malformed or failed checks from an explicit signed-out result', async () => {
  const agent = peer(
    { stdout: 'private CLI output', exitCode: 1 },
    { ...apiKey, loggedIn: 'true' },
    { ...apiKey, exitCode: 1 },
    { ...apiKey, exitCode: 2 },
    { loggedIn: false }
  )
  for (const expected of ['unknown', 'unknown', 'unknown', 'failed', 'setup']) {
    expect(await agent.run('claude', 'check')).toBe(expected)
  }
})

test('Claude allows retry after an inconclusive startup billing check', async () => {
  const agent = peer(ready, { stdout: 'private CLI output' }, ready, apiKey, created, apiKey, done)
  await agent.session('claude', async (session, updates) => {
    await expect(session.prompt('blocked')).rejects.toThrow(/^Could not verify Claude billing\..*try again\.$/)
    expect(agent.calls()).toEqual(['initialize', 'cli-status'])
    await session.prompt('retry')
    expect(updates).not.toContainEqual({ type: 'closed' })
  })
  expect(agent.calls()).toEqual([
    'initialize', 'cli-status', 'initialize', 'cli-status', 'session/new', 'cli-status', 'session/prompt'
  ])
})

test('Claude blocks prompts on failed or unreadable billing checks and retries in the same chat', async () => {
  const agent = peer(ready, apiKey, created, apiKey, done,
    { ...apiKey, exitCode: 2 }, { stdout: 'private CLI output' }, apiKey, done)
  await agent.session('claude', async (session, updates) => {
    await session.prompt('one')
    for (const prompt of ['CLI error', 'unreadable status']) {
      expect(await session.prompt(prompt)).toBe('unsent')
      expect(updates.at(-1)).toEqual({
        type: 'error', text: 'Could not verify Claude billing. No prompt was sent. Check the Claude CLI and try again.'
      })
    }
    expect(updates).not.toContainEqual({ type: 'closed' })
    await session.prompt('retry')
    expect(updates.filter(update => update.type === 'error')).toHaveLength(2)
  })
  expect(agent.calls()).toEqual([
    'initialize', 'cli-status', 'session/new', 'cli-status', 'session/prompt',
    'cli-status', 'cli-status', 'cli-status', 'session/prompt'
  ])
})

test('Claude reports a subscription separately and ends the attempt before session creation', async () => {
  const agent = peer(subscription, { ...subscription, exitCode: 1 }, ready, subscription)
  expect(await agent.run('claude', 'check')).toBe('subscription')
  expect(await agent.run('claude', 'check')).toBe('unknown')
  await agent.session('claude', async session => {
    await expect(session.prompt('never sent')).rejects.toThrow(new Error(claudeSubscriptionHelp))
  })
  expect(agent.calls()).toEqual(['cli-status', 'cli-status', 'initialize', 'cli-status'])
})

for (const [source, status] of Object.entries({
  unknown, bearer: { ...apiKey, apiKeySource: 'ANTHROPIC_AUTH_TOKEN' },
  wrongProvider: { ...apiKey, apiProvider: 'gateway' },
  wrongHelper: { ...apiKey, authMethod: 'api_key_helper' },
  oauth: { ...firstParty, authMethod: 'oauth_token' }, signedOut: { loggedIn: false }
})) {
  test(`Claude rejects ${source} billing before session creation`, async () => {
    const agent = peer(ready, status)
    await agent.session('claude', async session => {
      await expect(session.prompt('never sent')).rejects.toThrow(agents.claude.authHelp)
    })
    expect(agent.calls()).toEqual(['initialize', 'cli-status'])
  })
}

for (const [billing, state, changed, help] of [
  [apiKey, 'api-key', subscription, claudeSubscriptionHelp], [cloud, 'cloud', unknown, agents.claude.authHelp]
] as const) {
  test(`Claude permits ${state} billing and stops if the active account changes`, async () => {
    const agent = peer(billing, { protocolVersion: 1, agentCapabilities: {} }, billing, created, billing, done, changed)
    expect(await agent.run('claude', 'check')).toBe(state)
    await agent.session('claude', async (session, updates) => {
      await session.prompt('one')
      await session.prompt('two')
      expect(updates).toContainEqual({ type: 'error', text: help + ' Start a new session.' })
      expect(updates).toContainEqual({ type: 'closed' })
      await expect(session.prompt('three')).rejects.toThrow('Session closed')
    })
    expect(agent.calls()).toEqual([
      'cli-status', 'initialize', 'cli-status', 'session/new', 'cli-status', 'session/prompt', 'cli-status'
    ])
  })
}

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
