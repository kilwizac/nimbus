import { _electron, expect, test, type Page } from '@playwright/test'
import type { AgentId, LauncherInfo, SessionKey } from '../src/shared/bridge'

async function open(page: Page, app: Awaited<ReturnType<typeof _electron.launch>>, installed: AgentId[], preload = true) {
  await app.evaluate(({ BrowserWindow, ipcMain }, { installed, preload }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
    const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
      ipcMain.removeHandler(name)
      ipcMain.handle(name, action)
    }
    // Codex and Claude fall back to a bundled copy, which isn't an installation.
    const launcher = (agent: AgentId): LauncherInfo => installed.includes(agent) ? { source: 'installed' }
      : agent === 'antigravity' ? { source: null, reason: 'missing-cli' } : { source: 'bundled' }
    handle('workspace', () => ({
      projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: false, version: '0.1.0', scale: 100,
      launchers: { codex: launcher('codex'), claude: launcher('claude'), antigravity: launcher('antigravity') }
    }))
    const only = (name: string) => ({ current: name, options: [{ value: name, name }] })
    handle('session:preload', (_event, { agent }: SessionKey) => !preload ? undefined :
      ({ model: only(agent === 'codex' ? 'o3' : 'A longer model'), thought_level: only('High'), mode: only('Ask') }))
    handle('session:close', () => {})
  }, { installed, preload })
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
}

test('the composer only offers installed agents', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const message = page.getByRole('textbox', { name: 'Message' })
    const picker = page.getByRole('group', { name: 'Choose an agent' })
    const send = page.getByRole('button', { name: 'Send' })

    await open(page, app, ['claude', 'antigravity'])
    await expect(picker.getByRole('button')).toHaveCount(2)
    // Codex is the default agent, so another one takes its place.
    await expect(picker.getByRole('button', { name: /^Claude Agent model/ })).toHaveAttribute('aria-pressed', 'true')
    await expect(picker.getByRole('button', { name: /^Codex/ })).toHaveCount(0)
    await message.fill('@')
    await expect(page.getByRole('group', { name: 'Mention agent' }).getByRole('button')).toHaveCount(2)
    await message.fill('Hello')
    await expect(send).toBeEnabled()

    await open(page, app, ['antigravity'])
    await expect(picker.getByRole('button')).toHaveCount(1)
    await expect(picker.getByRole('button', { name: /^Antigravity model/ })).toHaveText('A longer model')

    await open(page, app, [])
    await expect(picker).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Reasoning effort' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Permission mode' })).toHaveCount(0)
    await message.fill('Hello')
    await expect(send).toBeDisabled()
    await page.getByRole('button', { name: 'Open agent settings' }).click()
    await expect(page.getByRole('region', { name: 'Codex' })).toContainText('Not installed')
  } finally {
    await app.close()
  }
})

// What a CLI check reports once it finishes.
function finishCheck(app: Awaited<ReturnType<typeof _electron.launch>>, launchers: Record<AgentId, LauncherInfo>) {
  return app.evaluate(({ BrowserWindow }, launchers) =>
    BrowserWindow.getAllWindows()[0].webContents.send('agent:setup-update', { setup: { launchers, claudeTerminal: false }, checking: false }), launchers)
}

const missing: LauncherInfo = { source: null, reason: 'missing-cli' }
const installed: LauncherInfo = { source: 'installed' }
const outdated: LauncherInfo = { source: 'installed', validation: { issue: 'outdated' } }

test('a CLI check moves an untouched session off a stand-in that is outdated', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const picker = page.getByRole('group', { name: 'Choose an agent' })
    const message = page.getByRole('textbox', { name: 'Message' })
    const launchers = { codex: missing, claude: outdated, antigravity: installed }

    await open(page, app, ['claude', 'antigravity'])
    await expect(picker.locator('[aria-pressed="true"]')).toHaveAccessibleName(/^Claude Agent/)
    await message.fill('Keep this')
    await finishCheck(app, launchers)
    await expect(picker.locator('[aria-pressed="true"]')).toHaveAccessibleName(/^Antigravity/)
    await expect(message).toHaveValue('Keep this')
    await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()

    // An agent the user picked stays, along with what's wrong with it.
    await open(page, app, ['claude', 'antigravity'])
    await picker.getByRole('button', { name: /^Antigravity/ }).click()
    await picker.getByRole('button', { name: /^Claude Agent/ }).click()
    await finishCheck(app, launchers)
    await expect(page.getByText('Claude Agent chat is unavailable.')).toBeVisible()
    await expect(picker.locator('[aria-pressed="true"]')).toHaveAccessibleName(/^Claude Agent/)
  } finally {
    await app.close()
  }
})

test('settings that arrive after the last agent is removed do not enable Send', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('session:configure')
      ipcMain.handle('session:configure', () => new Promise(resolve => {
        Object.assign(globalThis, { finish: () => resolve({ model: { current: 'late', options: [{ value: 'late', name: 'Late' }] } }) })
      }))
    })
    await open(page, app, ['codex'], false)
    const picker = page.getByRole('group', { name: 'Choose an agent' })
    await page.getByRole('textbox', { name: 'Message' }).fill('Hello')
    await picker.getByRole('button').click()
    await expect(page.getByText('Loading Codex settings…')).toBeVisible()
    await finishCheck(app, { codex: missing, claude: missing, antigravity: missing })
    await expect(picker).toHaveCount(0)
    await expect(page.getByText('Loading Codex settings…')).toHaveCount(0)
    await app.evaluate(() => (globalThis as unknown as { finish: () => void }).finish())
    // Give the late settings time to land.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)))
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
    await expect(page.getByText('Install Codex, Claude Code or Antigravity to start chatting.')).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('Hello')
  } finally {
    await app.close()
  }
})

test('an open thread only keeps a removed agent that is already running', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const picker = page.getByRole('group', { name: 'Choose an agent' })
    const message = page.getByRole('textbox', { name: 'Message' })
    await open(page, app, ['codex', 'claude'])
    await expect(picker.getByRole('button', { name: 'Codex model: o3' })).toBeVisible()
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('session:prompt')
      ipcMain.handle('session:prompt', () => 'completed')
      // Claude never finishes starting in this thread.
      ipcMain.removeHandler('session:preload')
      ipcMain.handle('session:preload', () => undefined)
    })
    await message.fill('Hello')
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()

    await finishCheck(app, { codex: missing, claude: installed, antigravity: missing })
    await expect(picker.getByRole('button')).toHaveCount(2)
    await message.fill('Still here')
    await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()

    await picker.getByRole('button', { name: /^Claude Agent/ }).click()
    await expect(picker.locator('[aria-pressed="true"]')).toHaveAccessibleName(/^Claude Agent/)
    await finishCheck(app, { codex: installed, claude: missing, antigravity: missing })
    await expect(picker.getByRole('button')).toHaveCount(1)
    await expect(picker.getByRole('button', { name: /^Claude Agent/ })).toHaveCount(0)
    await expect(page.getByText('Claude Agent chat is unavailable.')).toBeVisible()
    await message.fill('@')
    await expect(page.getByRole('group', { name: 'Mention agent' }).getByRole('button')).toHaveCount(1)
  } finally {
    await app.close()
  }
})

test('bundled copies are not read for limits, and an early check is not lost', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await open(page, app, [])
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      const calls: string[] = []
      Object.assign(globalThis, { calls })
      ipcMain.removeHandler('agent:limits')
      ipcMain.handle('agent:limits', (_event, agent: string) => {
        calls.push(agent)
        return { state: 'ready', pools: [{ models: [], windows: [{ label: 'Weekly', left: 0 }] }] }
      })
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => {
        const launchers = { codex: { source: 'bundled' }, claude: { source: 'bundled' }, antigravity: { source: null, reason: 'missing-cli' } }
        // With nothing to validate, the check finishes before the workspace is returned.
        BrowserWindow.getAllWindows()[0].webContents.send('agent:setup-update', { setup: { launchers, claudeTerminal: false }, checking: false })
        return {
          projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: false, version: '0.1.0', scale: 100,
          launchers, checkingClis: true
        }
      })
    })
    await page.reload()
    await page.getByRole('button', { name: 'Usage' }).first().click()
    await expect(page.getByText('Codex isn’t set up.')).toBeVisible()
    await page.keyboard.press('Escape')
    // A late reading for a missing agent doesn't show a warning either.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('agent:limits-update', 'codex',
      { state: 'ready', pools: [{ models: [], windows: [{ label: 'Weekly', left: 0 }] }] }))
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)))
    await expect(page.getByText(/limit reached/)).toHaveCount(0)
    expect(await app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls)).toEqual([])
    await page.getByRole('button', { name: 'Open agent settings' }).click()
    await expect(page.getByRole('button', { name: 'Check CLIs' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Cancel check' })).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('the picker distinguishes the active choice from keyboard focus and shows the applicable keys', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await open(page, app, ['codex'], false)
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('session:configure')
      ipcMain.handle('session:configure', () => ({
        model: { current: 'second', options: [{ value: 'first', name: 'First' }, { value: 'second', name: 'Second' }] }
      }))
    })
    const message = page.getByRole('textbox', { name: 'Message' })
    await message.fill('Keep this draft')
    await page.getByRole('button', { name: /Codex model/ }).press('Enter')
    const picker = page.getByRole('group', { name: 'Available models' })
    const active = picker.getByRole('button', { pressed: true })
    await expect(active).toHaveText('Second')
    await expect(active).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(picker.getByRole('button', { name: 'First' })).toBeFocused()
    await expect(active).toHaveText('Second')
    await page.keyboard.press('Escape')
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('Keep this draft')
    await message.fill('/di')
    const keys = page.getByRole('group', { name: 'Slash commands' }).locator('kbd:visible')
    await expect(keys).toHaveText(['↓', 'Tab', 'Esc'])
    await message.press('ArrowDown')
    await expect(keys).toHaveText(['↓', 'Enter', 'Esc'])
    await page.keyboard.press('Escape')
    await expect(message).toHaveValue('/di')
  } finally {
    await app.close()
  }
})

test('composer controls share one inset, height and center line', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    for (const installed of [['codex', 'claude', 'antigravity'], ['codex'], []] satisfies AgentId[][]) {
      await open(page, app, installed)
      if (installed.length) await expect(page.getByRole('button', { name: 'Codex model: o3' })).toBeVisible()
      const box = async (selector: string) => {
        const { x, y, width, height } = (await page.locator(selector).boundingBox())!
        return { left: x, right: x + width, top: y, bottom: y + height, height, middle: y + height / 2 }
      }
      const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(1)
      const [composer, clip, glyph, text, send] = await Promise.all(
        ['.composer', '.toolbar .icon', '.toolbar .icon svg', 'textarea', '.send'].map(box))
      near(clip.left - composer.left, composer.right - send.right)
      near(composer.bottom - send.bottom, composer.right - send.right)
      near(glyph.left, text.left)
      near(clip.middle, send.middle)
      if (!installed.length) continue
      const [agents, effort, mode, last] = await Promise.all(['.agents', '.effort', '.mode', '.agents button:last-child'].map(box))
      near(agents.height, send.height)
      for (const item of [agents, effort, mode]) near(item.middle, send.middle)
      near(agents.left - clip.right, send.left - mode.right)
      // Measure the chevron's drawing. Its box has empty space on both sides.
      const active = '.agents [aria-pressed="true"]'
      const [pill, logo, name, chevron] = await Promise.all(
        [active, active + ' > span:first-child', active + ' .truncate', active + ' svg path'].map(box))
      near(logo.left - pill.left, pill.right - chevron.right)
      near(name.left - logo.right, chevron.left - name.right)
      near(pill.left - agents.left, pill.top - agents.top)
      // A short model name leaves no gap at the end of the picker.
      near(agents.right - last.right, last.top - agents.top)
      // Nor does it stretch the pill. The logo stays 12px in, plus the border.
      near(logo.left - pill.left, 13)
    }
  } finally {
    await app.close()
  }
})
