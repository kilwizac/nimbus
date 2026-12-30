import { _electron, expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseAntigravity, parseClaude, parseCodex, readLimits } from '../src/main/usage'
import type { AgentId, Configuration, Limits, Nimbus } from '../src/shared/bridge'

const fixture = fileURLToPath(new URL('./usage-agent.mjs', import.meta.url))
const hours = (count: number) => new Date(Date.now() + count * 3_600_000).toISOString()

const groups = [
  { name: 'Gemini Models', description: 'Models within this group: Gemini Neon, Orchestrator (Neon)', buckets: [
    { id: 'gemini-weekly', window: 'weekly', remaining_fraction: .9962, reset_time: hours(100) },
    // An untouched window reports a placeholder reset time.
    { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: hours(5) }
  ] },
  { name: 'Claude and GPT models', buckets: [
    { id: '3p-weekly', window: 'weekly', remaining_fraction: .47, reset_time: hours(76) },
    { id: '3p-5h', window: '5h', remaining_fraction: .001, reset_time: '1970-01-01T00:00:00Z' }
  ] }
]
const usage = (list?: object[]) => ({ status: 'SUCCESS', account: 'private@example.org', command: { name: 'usage', data: { groups: list } } })

function run(agent: AgentId, options: object, signal = new AbortController().signal) {
  const cwd = test.info().outputDir
  mkdirSync(cwd, { recursive: true })
  const log = join(cwd, 'calls')
  writeFileSync(log, '')
  // The app runs "agy usage" and "agy login", so Node needs a script with each name.
  writeFileSync(join(cwd, 'package.json'), '{"type":"module"}')
  const body = readFileSync(fixture, 'utf8')
  for (const name of ['usage', 'login']) {
    writeFileSync(join(cwd, name), body.replace('process.argv.slice(2)', `['${name}', ...process.argv.slice(2)]`))
  }
  const result = readLimits(agent, {
    file: process.execPath, args: agent === 'antigravity' ? ['acp'] : [fixture],
    env: { FIXTURE: JSON.stringify({ ...options, log }) }, source: 'installed'
  }, cwd, signal)
  return { result, calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean) }
}

test('Antigravity keeps both pools, shortest window first', () => {
  const limits = parseAntigravity(usage(groups))
  expect(limits).toEqual({ state: 'ready', pools: [
    { name: 'Gemini', models: ['Gemini Neon', 'Orchestrator (Neon)', 'Gemini'], windows: [
      { label: '5-hour', left: 100 }, { label: 'Weekly', left: 99, resetsAt: expect.any(Number) }
    ] },
    { name: 'Claude and GPT', models: ['Claude', 'GPT'], windows: [
      { label: '5-hour', left: 1 }, { label: 'Weekly', left: 47, resetsAt: expect.any(Number) }
    ] }
  ] })
  expect(JSON.stringify(limits)).not.toContain('private')
  for (const empty of [undefined, [], [{ name: 'Gemini Models' }]]) {
    expect(parseAntigravity(usage(empty))).toEqual({ state: 'unsupported' })
  }
})

test('Codex names windows by length and separates credits and model limits', () => {
  const credits = { poolId: 'credits', state: 'available', meters: [{ unit: 'credits', remaining: 1240.6 }] }
  expect(parseCodex({ pools: [
    credits,
    { poolId: 'extra', label: 'GPT Mini', meters: [{ usedPercent: 10, window: 'PT5H', resetsAt: hours(2) }] },
    // Some plans report only a weekly window, in the first slot.
    { poolId: 'codex', meters: [{ meterId: 'primary', usedPercent: 104, window: 'P7D', resetsAt: hours(30) }] }
  ] })).toEqual({ state: 'ready', credits: 1240, pools: [
    { models: [], windows: [{ label: 'Weekly', left: 0, resetsAt: expect.any(Number) }] },
    { name: 'GPT Mini', models: ['GPT Mini'], windows: [{ label: '5-hour', left: 90, resetsAt: expect.any(Number) }] }
  ] })
  expect(parseCodex({ pools: [credits] })).toEqual({ state: 'unsupported' })
  expect(() => parseCodex({ pools: 'private' })).toThrow()
})

const claudeQuota = { pools: [
  { poolId: 'plan', label: 'Plan usage', meters: [
    { usedPercent: 22.4, window: 'PT5H', resetsAt: hours(2) }, { usedPercent: 41, window: 'P7D', resetsAt: hours(60) },
    { usedPercent: 50, window: 'P7D', resetsAt: hours(60) }
  ] },
  { poolId: 'seven_day_opus', label: 'Opus weekly', meters: [{ usedPercent: 85, window: 'P7D', resetsAt: hours(60) }] },
  { poolId: 'extra_usage', label: 'Extra usage', meters: [{ usedPercent: 12, label: 'Monthly spend limit' }] }
] }

test('Claude separates plan and model limits and leaves out extra usage', () => {
  expect(parseClaude(claudeQuota)).toEqual({ state: 'ready', pools: [
    { models: [], windows: [
      { label: '5-hour', left: 78, resetsAt: expect.any(Number) }, { label: 'Weekly', left: 59, resetsAt: expect.any(Number) }
    ] },
    { name: 'Opus', models: ['Opus'], windows: [{ label: 'Weekly', left: 15, resetsAt: expect.any(Number) }] }
  ] })
  // The adapter answers with no pools when its own read fails.
  expect(parseClaude({ pools: [] })).toEqual({ state: 'failed' })
})

test('Claude limits come from an isolated session without a prompt', async () => {
  const auth = (fields: object) => JSON.stringify({ loggedIn: true, apiProvider: 'firstParty', ...fields })
  const status = '--cli auth status --json'
  let read = run('claude', { auth: auth({ authMethod: 'claude.ai' }), quota: { result: claudeQuota } })
  expect((await read.result).state).toBe('ready')
  const [check, start, session, ...rest] = read.calls()
  expect([check, start]).toEqual([status, 'initialize'])
  expect(JSON.parse(session.replace('session/new ', ''))).toEqual({
    cwd: test.info().outputDir, mcpServers: [], _meta: { claudeCode: { options: {
      settingSources: [], strictMcpConfig: true, tools: [], persistSession: false, allowDangerouslySkipPermissions: false
    } } }
  })
  expect(rest).toEqual(['quota/status'])

  // Without a subscription there is nothing to read, so no session starts.
  for (const [reply, state] of [
    [auth({ authMethod: 'api_key', apiKeySource: 'ANTHROPIC_API_KEY' }), 'unsupported'],
    [JSON.stringify({ loggedIn: false }), 'setup'], ['private CLI output', 'failed']
  ]) {
    read = run('claude', { auth: reply })
    expect(await read.result).toEqual({ state })
    expect(read.calls()).toEqual([status])
  }
})

test('reading limits runs only fixed commands and never signs in or prompts', async () => {
  let read = run('antigravity', { usage: JSON.stringify(usage(groups)) })
  expect((await read.result).state).toBe('ready')
  expect(read.calls()).toEqual(['usage --help', 'login --status', 'usage --json'])

  read = run('antigravity', { login: 1 })
  expect(await read.result).toEqual({ state: 'setup' })
  expect(read.calls()).toEqual(['usage --help', 'login --status'])

  read = run('antigravity', { help: 'Usage: agy [command]' })
  expect(await read.result).toEqual({ state: 'outdated' })
  expect(read.calls()).toEqual(['usage --help'])

  read = run('codex', { quota: { result: { pools: [{ poolId: 'codex', meters: [{ usedPercent: 36, window: 'P7D' }] }] } } })
  expect(await read.result).toEqual({ state: 'ready', pools: [{ models: [], windows: [{ label: 'Weekly', left: 64 }] }] })
  expect(read.calls()).toEqual(['initialize', 'quota/status'])
})

test('failed reads return only a state', async () => {
  expect(await run('antigravity', { usage: 'private CLI output' }).result).toEqual({ state: 'failed' })
  for (const [code, state] of [[-32000, 'setup'], [-32601, 'unsupported'], [-32603, 'failed']] as const) {
    expect(await run('codex', { quota: { error: { code, message: 'private' } } }).result).toEqual({ state })
  }
  const cancelled = run('codex', {}, AbortSignal.abort())
  expect(await cancelled.result).toEqual({ state: 'failed' })
  expect(cancelled.calls()).toEqual([])
})

for (const [width, height] of [[1320, 860], [780, 600]]) {
  test(`the usage panel and composer notice follow the current model at ${width}x${height}`, async ({}, info) => {
    const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
    try {
      const page = await app.firstWindow()
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await app.evaluate(({ BrowserWindow, ipcMain }, size) => {
        BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height)
        const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
          ipcMain.removeHandler(name)
          ipcMain.handle(name, action)
        }
        const installed = { source: 'installed' }
        handle('workspace', () => ({
          projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: true,
          launchers: { codex: installed, claude: installed, antigravity: installed }
        }))
        const hour = 3_600_000
        const calls: string[] = []
        const state = { calls, codex: 64, fail: false }
        Object.assign(globalThis, { limits: state })
        handle('agent:limits', (_event, agent: AgentId): Limits => {
          calls.push(agent)
          if (state.fail) return { state: 'failed' }
          const resetsAt = Date.now() + 27 * hour - 1000
          if (agent === 'codex') return { state: 'ready', pools: [{ models: [], windows: [{ label: 'Weekly', left: state.codex, resetsAt }] }] }
          return { state: 'ready', pools: [
            { name: 'Gemini', models: ['Gemini'], windows: [{ label: '5-hour', left: 100 }, { label: 'Weekly', left: 96, resetsAt }] },
            { name: 'Claude and GPT', models: ['Claude', 'GPT'], windows: [
              { label: '5-hour', left: 12, resetsAt: Date.now() + 1.25 * hour - 1000 }, { label: 'Weekly', left: 47, resetsAt }
            ] }
          ] }
        })
        let model = 'gemini'
        handle('session:configure', (_event, { change }: Configuration) => {
          model = change?.value ?? model
          return { model: { current: model, options: [
            { value: 'gemini', name: 'Gemini Neon' }, { value: 'claude', name: 'Claude Sonnet 5.5' }
          ] } }
        })
        let finish: () => void
        handle('session:cancel', () => finish())
        handle('session:prompt', () => new Promise<void>(resolve => { finish = resolve }))
      }, { width, height })
      await page.reload()

      const calls = () => app.evaluate(() => (globalThis as unknown as { limits: { calls: string[] } }).limits.calls)
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
      const panel = page.getByRole('dialog', { name: 'Usage' })
      const region = (name: string) => panel.getByRole('region', { name, exact: true })
      const message = page.getByRole('textbox', { name: 'Message' })
      await expect(message).toBeVisible()
      // Opening Nimbus doesn't start a CLI that has never reported limits here.
      await expect(button('Usage')).toHaveAttribute('title', /Codex: no reading/)
      expect(await calls()).toEqual([])

      await button('Usage').click()
      await expect(panel).toBeInViewport({ ratio: 1 })
      await expect(region('Codex').getByRole('meter')).toHaveAttribute('aria-valuetext', '64% left, resets in 1d 3h')
      await expect(region('Antigravity').getByRole('meter')).toHaveCount(4)
      await expect(region('Antigravity').getByRole('meter').first()).toHaveAttribute('aria-valuetext', '100% left')
      await expect(panel.getByText('In use')).toHaveCount(0)
      // Claude plan limits stay in Claude Code.
      await expect(region('Claude').getByRole('meter')).toHaveCount(0)
      await expect(region('Claude')).toContainText('Type /usage in Claude Code.')
      expect((await calls()).toSorted()).toEqual(['antigravity', 'codex'])
      await button('Usage').click()
      await expect(panel).toBeHidden()

      // The Claude and GPT pool is low, but only matters once one of its models is selected.
      const notice = page.getByText('12% left in the Claude and GPT 5-hour limit')
      await button('Antigravity').click()
      await button(/ model: /).click()
      await page.keyboard.press('Escape')
      await expect(button('Antigravity model: Gemini Neon')).toBeVisible()
      await expect(notice).toHaveCount(0)
      await expect(button('Usage')).toHaveAttribute('title', /Antigravity 96% left/)
      await button(/ model: /).click()
      const before = await page.locator('.composer').boundingBox()
      await button('Claude Sonnet 5.5').click()
      await expect(notice).toBeInViewport({ ratio: 1 })
      await expect(page.getByText('Resets in 1h 15m')).toBeVisible()
      expect(await page.locator('.composer').boundingBox()).toEqual(before)
      await expect(button('Usage')).toHaveAttribute('title', /Antigravity 12% left/)

      await message.fill('Hello')
      await message.press('Enter')
      const stop = button('Stop')
      await expect(stop).toBeVisible()
      await button('View usage').click()
      await expect(region('Antigravity')).toContainText('Claude and GPT In use')
      // Esc closes the panel without stopping the agent.
      await page.keyboard.press('Escape')
      await expect(panel).toBeHidden()
      await expect(stop).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(stop).toBeHidden()

      // A failed refresh keeps the last reading and says how old it is.
      const set = (value: object) => app.evaluate((_electron, value) =>
        Object.assign((globalThis as unknown as { limits: object }).limits, value), value)
      await set({ fail: true })
      await button('Usage').click()
      await button('Refresh usage').click()
      await expect(region('Codex')).toContainText('Couldn’t refresh.')
      await expect(region('Codex')).toContainText('As of')
      await expect(region('Codex').getByRole('meter')).toContainText('64%')
      await expect(panel).toContainText('Showing last known limits')
      await set({ fail: false, codex: 0 })
      await region('Codex').getByRole('button', { name: 'Try again' }).click()
      await expect(region('Codex').getByRole('meter')).toContainText('0%')
      await expect(region('Codex')).not.toContainText('Couldn’t refresh.')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+n')
      await expect(page.getByText('Codex weekly limit reached')).toBeInViewport({ ratio: 1 })
      await message.fill('Credits may cover it')
      await expect(button('Send')).toBeEnabled()

      // The next launch reads the agents that reported limits.
      const count = (await calls()).length
      await page.reload()
      await expect.poll(async () => (await calls()).length).toBe(count + 2)
      expect(errors).toEqual([])
    } finally {
      await app.close()
    }
  })
}

test('reset times show the local date on hover and keyboard focus without rereading plans', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const resetsAt = Date.now() + 75 * 60_000 - 1000
    await app.evaluate(({ ipcMain }, resetsAt) => {
      const calls: string[] = []
      Object.assign(globalThis, { calls })
      const missing = { source: null, reason: 'missing-cli' }
      const installed = { source: 'installed' }
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => ({
        projects: [], platform: process.platform, claudeTerminal: true,
        launchers: { codex: installed, claude: installed, antigravity: missing }
      }))
      ipcMain.removeHandler('agent:limits')
      ipcMain.handle('agent:limits', (_, agent: AgentId): Limits => {
        calls.push(agent)
        return { state: 'ready', pools: [{ models: [], windows: [
          { label: '5-hour', left: 20, resetsAt }, { label: 'Daily', left: 21 },
          { label: 'Weekly', left: 0 }, { label: 'Monthly', left: 1, resetsAt: Date.now() - 60_000 }
        ] }] }
      })
    }, resetsAt)
    await page.reload()
    const usage = page.getByRole('button', { name: 'Usage', exact: true })
    await usage.press('Enter')
    const panel = page.getByRole('dialog', { name: 'Usage' })
    const reset = panel.getByRole('button', { name: '5-hour resets in 1h 15m' })
    const tooltip = panel.getByRole('tooltip')
    const local = await page.evaluate(time => new Date(time).toLocaleString(undefined, {
      year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
    }), resetsAt)
    await expect(panel.getByRole('button', { name: /resets in/ })).toHaveCount(1)
    await expect(panel.getByRole('meter', { name: 'Monthly' })).toHaveAttribute('aria-valuetext', 'No reading')
    await expect(panel.locator('.low')).toHaveCount(2)
    await expect(panel.locator('.reached')).toContainText('0%')
    await page.keyboard.press('Tab')
    await expect(reset).toBeFocused()
    await expect(tooltip).toHaveText(local)
    await expect(reset).toHaveAccessibleDescription(local)
    await page.keyboard.press('Tab')
    await expect(tooltip).toBeHidden()
    await reset.hover()
    await expect(tooltip).toHaveText(local)
    await expect(tooltip).toBeInViewport({ ratio: 1 })
    const right = await reset.evaluate(node => node.getBoundingClientRect().right)
    expect(await tooltip.evaluate(node => node.getBoundingClientRect().right)).toBeCloseTo(right, 0)
    await panel.getByRole('heading', { name: 'Usage' }).hover()
    await expect(tooltip).toBeHidden()
    await expect(panel).toBeVisible()
    expect(await app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls)).toEqual(['codex'])
  } finally {
    await app.close()
  }
})

test('Claude limits stay unread until they are turned on in settings', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    // With the real handler, a read is refused while the setting is off, whatever the renderer asks.
    const ask = () => page.evaluate(() => (globalThis as unknown as { nimbus: Nimbus }).nimbus.limits('claude'))
    expect(await ask()).toEqual({ state: 'unsupported' })
    await app.evaluate(({ ipcMain }) => {
      const calls: string[] = []
      Object.assign(globalThis, { calls })
      const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, action)
      }
      const installed = { source: 'installed' }
      handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: true, version: '0.1.0', scale: 100,
        launchers: { codex: installed, claude: installed, antigravity: installed }
      }))
      handle('agent:claude-limits', (_event, on: boolean) => { calls.push('claude ' + (on ? 'on' : 'off')) })
      handle('agent:limits', (_event, agent: AgentId): Limits => {
        calls.push(agent)
        const resetsAt = Date.now() + 27 * 3_600_000 - 1000
        if (agent !== 'claude') return { state: 'ready', pools: [{ models: [], windows: [{ label: 'Weekly', left: 64, resetsAt }] }] }
        return { state: 'ready', pools: [
          { models: [], windows: [{ label: '5-hour', left: 78, resetsAt }, { label: 'Weekly', left: 59, resetsAt }] },
          { name: 'Opus', models: ['Opus'], windows: [{ label: 'Weekly', left: 15, resetsAt }] }
        ] }
      })
      let model = 'sonnet'
      handle('session:configure', (_event, { change }: Configuration) => {
        model = change?.value ?? model
        return { model: { current: model, options: [{ value: 'sonnet', name: 'Sonnet 5.6' }, { value: 'opus', name: 'Opus 5.6' }] } }
      })
    })
    await page.reload()
    const calls = () => app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls.splice(0))
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
    const claude = page.getByRole('dialog', { name: 'Usage' }).getByRole('region', { name: 'Claude', exact: true })
    const toggle = page.getByRole('switch', { name: 'Show Claude plan limits' })

    await button('Usage').click()
    await expect(claude.getByRole('meter')).toHaveCount(0)
    expect((await calls()).toSorted()).toEqual(['antigravity', 'codex'])
    await claude.getByRole('button', { name: 'Open settings' }).click()
    await expect(toggle).not.toBeChecked()
    await toggle.check()
    await expect.poll(calls).toEqual(['claude on', 'claude'])
    await page.keyboard.press('Escape')
    await expect(button('Usage')).toHaveAttribute('title', /Claude 59% left/)
    await button('Usage').click()
    await expect(claude.getByRole('meter')).toHaveCount(3)
    await expect(claude.getByRole('meter').first()).toHaveAttribute('aria-valuetext', '78% left, resets in 1d 3h')
    await page.keyboard.press('Escape')

    // A model's own limit applies on top of the plan's.
    const notice = page.getByText('15% left in the Opus weekly limit')
    await button('Claude Agent').click()
    await button(/ model: /).click()
    await expect(notice).toHaveCount(0)
    await button('Opus 5.6').click()
    await expect(notice).toBeInViewport({ ratio: 1 })
    await expect(button('Usage')).toHaveAttribute('title', /Claude 15% left/)

    // The choice survives a reload, and the main process hears it before the first read.
    await calls()
    await page.reload()
    await expect.poll(async () => (await app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls)).length).toBe(4)
    expect((await calls())[0]).toBe('claude on')
    await page.keyboard.press('Control+,')
    await toggle.uncheck()
    await expect.poll(calls).toEqual(['claude off'])
    await page.keyboard.press('Escape')
    await button('Usage').click()
    await button('Refresh usage').click()
    await expect(claude.getByRole('meter')).toHaveCount(0)
    expect(await calls()).not.toContain('claude')
    await expect(button('Usage')).not.toHaveAttribute('title', /Claude/)
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('hovering over the usage bars shows the panel until the pointer leaves, and a click keeps it', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }) => {
      const calls: string[] = []
      Object.assign(globalThis, { calls })
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: true,
        launchers: { codex: { source: 'installed' }, claude: { source: 'installed' }, antigravity: { source: 'installed' } }
      }))
      ipcMain.removeHandler('agent:limits')
      ipcMain.handle('agent:limits', (_event, agent: AgentId): Limits => {
        calls.push(agent)
        return { state: 'failed' }
      })
    })
    await page.reload()
    const usage = page.getByRole('button', { name: 'Usage', exact: true })
    const panel = page.getByRole('dialog', { name: 'Usage' })
    const message = page.getByRole('textbox', { name: 'Message' })
    const away = () => message.hover()
    await message.fill('Draft')

    await usage.hover()
    await expect(panel).toBeInViewport({ ratio: 1 })
    // Hovering doesn't take over the keyboard, and the panel replaces the tooltip.
    await expect(message).toBeFocused()
    await expect(usage).not.toHaveAttribute('title')
    await panel.getByRole('heading', { name: 'Usage' }).hover()
    await page.waitForTimeout(400)
    await expect(panel).toBeVisible()
    await away()
    await expect(panel).toBeHidden()

    // Hovering again soon after doesn't start the CLIs again, even when they failed.
    await usage.hover()
    await expect(panel).toBeVisible()
    expect((await app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls)).toSorted()).toEqual(['antigravity', 'codex'])
    await usage.click()
    await away()
    await page.waitForTimeout(400)
    await expect(panel).toBeVisible()
    await usage.click()
    await expect(panel).toBeHidden()

    // Passing over the bars doesn't open anything.
    await away()
    await usage.hover()
    await away()
    await page.waitForTimeout(300)
    await expect(panel).toBeHidden()
  } finally {
    await app.close()
  }
})
