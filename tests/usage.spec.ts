import { _electron, expect, test } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseAntigravity, parseCodex, readLimits } from '../src/main/usage'
import type { Configuration, Limits, MeteredAgent } from '../src/shared/bridge'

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

function run(agent: MeteredAgent, options: object, signal = new AbortController().signal) {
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
    file: process.execPath, args: agent === 'codex' ? [fixture] : ['acp'],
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
        handle('agent:limits', (_event, agent: MeteredAgent): Limits => {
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
