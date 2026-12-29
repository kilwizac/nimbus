import { expect, test } from '@playwright/test'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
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
  }, update => updates.push(update))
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
  expect(updated).toMatchObject({ refreshed: true, review: { missingEdit: false, options } })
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
    expect(await session.prompt('continue')).toBe('completed')
    expect(calls()).toEqual(['session/new', 'slow', 'session/cancel', 'session/resume', 'continue'])
    expect(updates.filter(u => u.type === 'error')).toEqual([])
  } finally {
    session.close()
  }
})

test('a crash dismisses pending reviews and failed resume can retry without silently starting a new chat', async () => {
  const { session, calls, reviews, updates, cancelled } = peer('retry')
  try {
    await expect(session.prompt('crash')).resolves.toBe('failed')
    expect(reviews()).toHaveLength(1)
    expect(updates).toContainEqual({ type: 'dismiss', id: reviews()[0].id })
    expect(cancelled()).toEqual(['pending'])
    expect(updates.at(-1)).toMatchObject({ type: 'error', text: expect.stringContaining('disconnected') })
    expect(await session.prompt('blocked')).toBe('unsent')
    expect(updates.at(-1)).toMatchObject({ type: 'error', text: expect.stringContaining('Could not resume') })
    expect(await session.prompt('continue')).toBe('completed')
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
    await expect(session.prompt('crash')).resolves.toBe('failed')
    const pending = session.prompt('blocked')
    await expect.poll(calls).toContain('session/resume')
    session.cancel()
    await expect(pending).resolves.toBe('stopped')
    expect(updates.at(-1)).toMatchObject({ type: 'status', text: expect.stringContaining('Stopped') })
    expect(await session.prompt('continue')).toBe('completed')
    expect(calls()).toEqual(['session/new', 'crash', 'session/resume', 'session/resume', 'continue'])
  } finally {
    session.close()
  }
})

test('a permission mode change on resume blocks the queued prompt until the user can review it', async () => {
  const { session, calls, updates } = peer('changed')
  try {
    await expect(session.prompt('crash')).resolves.toBe('failed')
    expect(await session.prompt('blocked')).toBe('unsent')
    expect(updates.at(-1)).toMatchObject({ type: 'error', text: expect.stringContaining('Permission mode changed') })
    expect((await session.configure()).mode?.current).toBe('auto')
    expect(await session.prompt('continue')).toBe('completed')
    expect(calls()).toEqual(['session/new', 'crash', 'session/resume', 'continue'])
  } finally {
    session.close()
  }
})

test('a disconnected agent without resume support is never replaced with a fresh conversation', async () => {
  const { session, calls, updates } = peer('unsupported')
  try {
    await expect(session.prompt('crash')).resolves.toBe('failed')
    expect(updates).toContainEqual({ type: 'closed' })
    await expect(session.prompt('continue')).rejects.toThrow(/Session closed/)
    expect(calls()).toEqual(['session/new', 'crash'])
  } finally {
    session.close()
  }
})

function inlinePeer(name: string, body: string, env: Record<string, string> = {}) {
  const cwd = test.info().outputDir
  mkdirSync(cwd, { recursive: true })
  const file = join(cwd, name + '.mjs')
  const log = join(cwd, name + '.calls')
  writeFileSync(log, '')
  writeFileSync(file, `
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
    import { createInterface } from 'node:readline'
    const log = ${JSON.stringify(log)}
    const cwd = ${JSON.stringify(cwd)}
    const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
    const record = entry => appendFileSync(log, entry + '\\n')
    const modes = {
      currentModeId: 'ask',
      availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'auto', name: 'Auto' }]
    }
    ${body}
  `)
  const updates: SessionUpdate[] = []
  const session = new Session('codex', cwd, {
    file: process.execPath, args: [file], env, source: 'bundled'
  }, update => updates.push(update))
  return {
    cwd, session, updates,
    calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean)
  }
}

test('preload starts once and subsequent configure and prompt reuse the same session', async () => {
  const { session, calls } = peer()
  try {
    const settings = await session.preload()
    expect(settings.mode?.current).toBe('ask')
    expect(calls()).toEqual(['session/new'])
    expect((await session.configure({ setting: 'mode', value: 'auto' })).mode?.current).toBe('auto')
    await session.prompt('hello')
    expect(calls()).toEqual(['session/new', 'session/set_mode auto', 'hello'])
  } finally {
    session.close()
  }
})

test('configure called while preload is in flight joins startup without spawning a second process', async () => {
  const { cwd, session, calls } = inlinePeer('join-configure', `
    record('pid:' + process.pid)
    const release = cwd + '/release-configure'
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line)
      record(method)
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (method === 'session/new') {
        while (!existsSync(release)) await new Promise(resolve => setTimeout(resolve, 10))
        send({ id, result: { sessionId: 's1', modes } })
      } else if (method === 'session/set_mode') {
        modes.currentModeId = params.modeId
        send({ id, result: {} })
      }
    }
  `)
  try {
    const preloading = session.preload()
    await expect.poll(calls).toContain('session/new')
    const configuring = session.configure({ setting: 'mode', value: 'auto' })
    await new Promise(resolve => setTimeout(resolve, 20))
    writeFileSync(join(cwd, 'release-configure'), '')
    const [preloaded, configured] = await Promise.all([preloading, configuring])
    expect(preloaded.mode?.current).toBe('ask')
    expect(configured.mode?.current).toBe('auto')
    const entries = calls()
    expect(entries.filter(entry => entry.startsWith('pid:'))).toHaveLength(1)
    expect(entries.filter(entry => entry === 'initialize')).toHaveLength(1)
    expect(entries.filter(entry => entry === 'session/new')).toHaveLength(1)
    expect(entries).toContain('session/set_mode')
  } finally {
    session.close()
  }
})

test('prompt called while preload is in flight joins startup without spawning a second process', async () => {
  const { cwd, session, calls } = inlinePeer('join-prompt', `
    record('pid:' + process.pid)
    const release = cwd + '/release-prompt'
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line)
      record(method)
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (method === 'session/new') {
        while (!existsSync(release)) await new Promise(resolve => setTimeout(resolve, 10))
        send({ id, result: { sessionId: 's1', modes } })
      } else if (method === 'session/prompt') {
        send({ id, result: { stopReason: 'end_turn' } })
      }
    }
  `)
  try {
    const preloading = session.preload()
    await expect.poll(calls).toContain('session/new')
    const prompting = session.prompt('hello')
    await new Promise(resolve => setTimeout(resolve, 20))
    writeFileSync(join(cwd, 'release-prompt'), '')
    await Promise.all([preloading, prompting])
    const entries = calls()
    expect(entries.filter(entry => entry.startsWith('pid:'))).toHaveLength(1)
    expect(entries.filter(entry => entry === 'initialize')).toHaveLength(1)
    expect(entries.filter(entry => entry === 'session/new')).toHaveLength(1)
    expect(entries.filter(entry => entry === 'session/prompt')).toHaveLength(1)
  } finally {
    session.close()
  }
})

test('failed preload does not poison the session and later configure or prompt retries with a user-facing error', async () => {
  const { cwd, session, calls, updates } = inlinePeer('failed-preload', `
    const succeed = cwd + '/allow-start'
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line)
      record(method)
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (method === 'session/new') {
        if (!existsSync(succeed)) {
          send({ id, error: { code: -32603, message: 'private failure detail' } })
        } else {
          send({ id, result: { sessionId: 's1', modes } })
        }
      } else if (method === 'session/prompt') {
        send({ id, result: { stopReason: 'end_turn' } })
      }
    }
  `)
  try {
    await expect(session.preload()).rejects.toThrow(/^Codex could not start\./)
    expect(updates).not.toContainEqual({ type: 'closed' })
    await expect(session.configure()).rejects.toThrow(/^Codex could not start\./)
    expect(updates).not.toContainEqual({ type: 'closed' })
    await expect(session.prompt('still failing')).rejects.toThrow(/^Codex could not start\./)
    expect(updates.every(u => u.type !== 'error' || !u.text.includes('private failure detail'))).toBe(true)
    expect(calls().filter(entry => entry === 'session/new')).toHaveLength(3)
    writeFileSync(join(cwd, 'allow-start'), '')
    expect((await session.configure()).mode?.current).toBe('ask')
    await session.prompt('recovered')
    expect(calls().filter(entry => entry === 'session/new')).toHaveLength(4)
  } finally {
    session.close()
  }
})

test('an idle unprompted preloaded session that disconnects clears silently and reconnects on next use', async () => {
  const { cwd, session, calls, updates } = inlinePeer('idle-drop', `
    const countFile = cwd + '/count'
    const count = existsSync(countFile) ? Number(readFileSync(countFile, 'utf8')) + 1 : 1
    writeFileSync(countFile, String(count))
    record('spawn:' + count)
    const dropFile = cwd + '/drop-' + count
    const timer = setInterval(() => {
      if (existsSync(dropFile)) {
        writeFileSync(cwd + '/dropped-' + count, '')
        process.exit(17)
      }
    }, 10)
    timer.unref()
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line)
      record(method)
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (method === 'session/new') {
        send({ id, result: { sessionId: 's-' + count, modes } })
      } else if (method === 'session/prompt') {
        send({ id, result: { stopReason: 'end_turn' } })
      }
    }
  `)
  try {
    await session.preload()
    expect(calls().filter(entry => entry === 'session/new')).toHaveLength(1)
    writeFileSync(join(cwd, 'drop-1'), '')
    await expect.poll(() => existsSync(join(cwd, 'dropped-1'))).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(updates.filter(u => u.type === 'error')).toEqual([])
    expect(updates).not.toContainEqual({ type: 'closed' })

    expect((await session.configure()).mode?.current).toBe('ask')
    expect(calls().filter(entry => entry === 'session/new')).toHaveLength(2)
    expect(updates.filter(u => u.type === 'error')).toEqual([])

    writeFileSync(join(cwd, 'drop-2'), '')
    await expect.poll(() => existsSync(join(cwd, 'dropped-2'))).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(updates.filter(u => u.type === 'error')).toEqual([])
    expect(updates).not.toContainEqual({ type: 'closed' })

    await session.prompt('after drops')
    expect(calls().filter(entry => entry === 'session/new')).toHaveLength(3)
    expect(calls().filter(entry => entry === 'session/prompt')).toHaveLength(1)
    expect(updates.filter(u => u.type === 'error')).toEqual([])
    expect(updates).not.toContainEqual({ type: 'closed' })
  } finally {
    session.close()
  }
})

test('cancel during a prompt that joined an in-flight preload aborts cleanly', async () => {
  const { session, calls, updates } = inlinePeer('cancel-joined', `
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line)
      record(method)
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (method === 'session/new') {
        // Stall startup so cancel interrupts the joined startup.
      }
    }
  `)
  try {
    const preloading = session.preload()
    await expect.poll(calls).toContain('session/new')
    const prompting = session.prompt('wait')
    await new Promise(resolve => setTimeout(resolve, 20))
    session.cancel()
    await expect(preloading).rejects.toThrow()
    await expect(prompting).resolves.toBe('stopped')
    expect(updates.at(-1)).toEqual({ type: 'status', text: 'Stopped' })
    expect(updates.filter(u => u.type === 'error')).toEqual([])
    expect(updates).not.toContainEqual({ type: 'closed' })
    expect(calls()).not.toContain('session/prompt')
  } finally {
    session.close()
  }
})

test('park releases a resumable child process silently and resumes on the next prompt', async () => {
  const { session, calls, updates } = peer()
  try {
    expect(await session.prompt('first')).toBe('completed')
    expect(session.park()).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(updates.filter(u => u.type === 'error')).toEqual([])
    expect(updates).not.toContainEqual({ type: 'closed' })
    expect(await session.prompt('after archive')).toBe('completed')
    expect(calls()).toEqual(['session/new', 'first', 'session/resume', 'after archive'])
  } finally {
    session.close()
  }
})

test('park keeps a non-resumable session intact and incomplete stop reasons report incomplete', async () => {
  const { session, calls, updates } = inlinePeer('park-and-incomplete', `
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line)
      record(method)
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (method === 'session/new') {
        send({ id, result: { sessionId: 's1', modes } })
      } else if (method === 'session/prompt') {
        const text = params.prompt[0].text
        send({ id, result: { stopReason: text === 'cutoff' ? 'max_tokens' : 'end_turn' } })
      }
    }
  `)
  try {
    expect(await session.prompt('cutoff')).toBe('incomplete')
    expect(updates.at(-1)).toEqual({ type: 'status', text: 'Turn ended — max tokens' })
    expect(session.park()).toBe(false)
    expect(await session.prompt('still live')).toBe('completed')
    expect(calls().filter(entry => entry === 'session/new')).toHaveLength(1)
  } finally {
    session.close()
  }
})
