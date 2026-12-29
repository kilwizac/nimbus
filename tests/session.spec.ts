import { expect, test } from '@playwright/test'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Session } from '../src/main/session'
import { Reviews } from '../src/main/reviews'
import type { SessionUpdate } from '../src/shared/bridge'

const script = fileURLToPath(new URL('./session-agent.mjs', import.meta.url))

function peer(scenario = 'normal') {
  const cwd = test.info().outputDir
  mkdirSync(cwd, { recursive: true })
  const updates: SessionUpdate[] = []
  const session = new Session('codex', cwd, {
    file: process.execPath, args: [script], env: { SCENARIO: scenario }, source: 'bundled'
  }, async () => true, update => updates.push(update))
  return {
    session, updates,
    calls: () => readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n'),
    reviews: () => updates.filter(update => update.type === 'review'),
    cancelled: () => updates.flatMap(update =>
      update.type === 'tool' && update.tool.status === 'cancelled' ? [update.tool.toolCallId] : [])
  }
}

test('a session with legacy modes only accepts the advertised choices', async () => {
  const { session, calls } = peer()
  try {
    expect((await session.configure()).mode?.current).toBe('ask')
    await expect(session.configure({ setting: 'mode', value: 'bogus' })).rejects.toThrow(/unavailable/)
    expect((await session.configure({ setting: 'mode', value: 'auto' })).mode?.current).toBe('auto')
    expect(calls()).toEqual(['session/new', 'session/set_mode auto'])
  } finally {
    session.close()
  }
})

test('late diff details replace a path-only request without authorizing a stale click or a different tool', async () => {
  const events: SessionUpdate[] = []
  const queue = new Reviews(event => events.push(event))
  const requests = () => events.filter(event => event.type === 'review')
  const options = [{ kind: 'allow_once', name: 'Apply changes', optionId: 'apply' }] as const
  const controller = new AbortController()
  const first = queue.permission({ toolCallId: 'a', kind: 'edit', rawInput: { file_path: 'src/auth.ts' } },
    [...options], controller.signal)
  const second = queue.permission({ toolCallId: 'b' }, [...options], controller.signal)
  const [blocked, other] = requests()
  expect(blocked.review).toMatchObject({ missingEdit: true, options: [] })
  expect(() => queue.answer(blocked.id, { optionId: 'apply' })).toThrow(/Invalid/)
  queue.refresh({ toolCallId: 'a', kind: 'edit',
    content: [{ type: 'diff', path: 'src/auth.ts', oldText: 'old', newText: 'new' }] })
  const updated = requests()[2]
  expect(updated.review).toMatchObject({ missingEdit: false, options })
  expect(() => queue.answer(blocked.id, { optionId: 'apply' })).toThrow(/no longer active/)
  queue.answer(updated.id, { optionId: 'apply' })
  expect(await first).toEqual({ optionId: 'apply' })
  controller.abort()
  expect(await second).toBeUndefined()
  expect(events.at(-1)).toEqual({ type: 'dismiss', id: other.id })
})

test('withdrawal dismisses only the original review and stale or invalid answers cannot approve a replacement', async () => {
  const { session, calls, updates, reviews } = peer()
  try {
    const pending = session.prompt('withdraw')
    await expect.poll(() => reviews().length).toBe(2)
    const [first, replacement] = reviews()
    expect(updates.filter(u => u.type === 'dismiss')).toEqual([{ type: 'dismiss', id: first.id }])
    expect(() => session.answer(first.id, { optionId: 'yes' })).toThrow(/no longer active/)
    expect(() => session.answer(replacement.id, { optionId: 'not-offered' })).toThrow(/Invalid response/)
    expect(() => session.answer(replacement.id, { answers: {} })).toThrow(/Invalid response/)
    session.answer(replacement.id, { optionId: 'yes' })
    expect(() => session.answer(replacement.id, { optionId: 'no' })).toThrow(/no longer active/)
    await pending
    expect(calls()).toEqual(['session/new', 'withdraw', 'yes'])
    expect(updates).toContainEqual({ type: 'dismiss', id: replacement.id })
  } finally {
    session.close()
  }
})

test('Stop dismisses approvals immediately and resumes after the cancel timeout without rerunning the turn', async () => {
  const { session, calls, reviews, updates, cancelled } = peer()
  try {
    const pending = session.prompt('slow')
    await expect.poll(() => reviews().length).toBe(1)
    session.cancel()
    expect(updates).toContainEqual({ type: 'dismiss', id: reviews()[0].id })
    await pending
    expect(cancelled()).toEqual(['pending'])
    expect(updates).not.toContainEqual({ type: 'closed' })
    await session.prompt('continue')
    expect(calls()).toEqual(['session/new', 'slow', 'session/cancel', 'session/resume', 'continue'])
    expect(updates.filter(u => u.type === 'error')).toEqual([])
  } finally {
    session.close()
  }
})

test('a crash dismisses pending reviews and failed resume can retry without silently starting a new chat', async () => {
  const { session, calls, reviews, updates, cancelled } = peer('retry')
  try {
    await session.prompt('crash')
    expect(reviews()).toHaveLength(1)
    expect(updates).toContainEqual({ type: 'dismiss', id: reviews()[0].id })
    expect(cancelled()).toEqual(['pending'])
    expect(updates.at(-1)).toMatchObject({ type: 'error', text: expect.stringContaining('disconnected') })
    expect(await session.prompt('blocked')).toBe('unsent')
    expect(updates.at(-1)).toMatchObject({ type: 'error', text: expect.stringContaining('Could not resume') })
    await session.prompt('continue')
    expect(calls()).toEqual(['session/new', 'crash', 'session/resume', 'session/resume', 'continue'])
    expect(updates).not.toContainEqual({ type: 'closed' })
  } finally {
    session.close()
  }
})

test('Stop interrupts a stalled resume and preserves the session for another attempt', async () => {
  test.setTimeout(10_000)
  const { session, calls, updates } = peer('hang')
  try {
    await session.prompt('crash')
    const pending = session.prompt('blocked')
    await expect.poll(calls).toContain('session/resume')
    session.cancel()
    await pending
    expect(updates.at(-1)).toMatchObject({ type: 'status', text: expect.stringContaining('Stopped') })
    await session.prompt('continue')
    expect(calls()).toEqual(['session/new', 'crash', 'session/resume', 'session/resume', 'continue'])
  } finally {
    session.close()
  }
})

test('a permission mode change on resume blocks the queued prompt until the user can review it', async () => {
  const { session, calls, updates } = peer('changed')
  try {
    await session.prompt('crash')
    expect(await session.prompt('blocked')).toBe('unsent')
    expect(updates.at(-1)).toMatchObject({ type: 'error', text: expect.stringContaining('Permission mode changed') })
    expect((await session.configure()).mode?.current).toBe('auto')
    await session.prompt('continue')
    expect(calls()).toEqual(['session/new', 'crash', 'session/resume', 'continue'])
  } finally {
    session.close()
  }
})

test('a disconnected agent without resume support is never replaced with a fresh conversation', async () => {
  const { session, calls, updates } = peer('unsupported')
  try {
    await session.prompt('crash')
    expect(updates).toContainEqual({ type: 'closed' })
    await expect(session.prompt('continue')).rejects.toThrow(/Session closed/)
    expect(calls()).toEqual(['session/new', 'crash'])
  } finally {
    session.close()
  }
})
