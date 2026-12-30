import { _electron, expect, test } from '@playwright/test'
import { copyFileSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Prompt } from '../src/shared/bridge'

test('preferences apply right away and survive a restart', async ({}, info) => {
  const profile = info.outputPath('profile')
  const launch = () => _electron.launch({ args: ['.', '--user-data-dir=' + profile] })
  let app = await launch()
  const zoom = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())
  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByLabel('Send message with').selectOption({ label: process.platform === 'darwin' ? '⌘ + Enter' : 'Ctrl + Enter' })
    await settings.getByLabel('Desktop notifications').selectOption('attention')
    await settings.getByRole('switch', { name: 'Confirm before closing' }).uncheck()
    await settings.getByRole('tab', { name: 'Keyboard shortcuts' }).click()
    await expect(settings.getByRole('tabpanel')).toContainText('Enter or Shift Enter')
    await settings.getByRole('tab', { name: 'General' }).click()
    await settings.getByLabel('Terminal text size').selectOption('16')
    expect(await zoom()).toBeCloseTo(.8)
    await settings.getByLabel('Interface size').selectOption('125')
    await expect.poll(zoom).toBeCloseTo(1)
    // The largest size still fits the smallest window.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    for (const name of ['General', 'Agents', 'Keyboard shortcuts', 'About']) {
      await settings.getByRole('tab', { name }).click()
      await expect(settings).toBeInViewport({ ratio: 1 })
      expect(await settings.evaluate(node => [node, ...node.querySelectorAll('[role="tabpanel"]')]
        .every(item => item.scrollWidth <= item.clientWidth))).toBe(true)
      expect(await settings.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true)
    }
    await expect(settings.getByRole('tabpanel')).toContainText('Version 0.2.1')
  } finally {
    await app.close()
  }
  app = await launch()
  try {
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'What shall we build?' })).toBeVisible()
    expect(await zoom()).toBeCloseTo(1)
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings.getByLabel('Send message with')).toHaveValue('true')
    await expect(settings.getByLabel('Desktop notifications')).toHaveValue('attention')
    await expect(settings.getByRole('switch', { name: 'Confirm before closing' })).not.toBeChecked()
    await expect(settings.getByLabel('Interface size')).toHaveValue('125')
    await expect(settings.getByLabel('Terminal text size')).toHaveValue('16')
  } finally {
    await app.close()
  }
  // A damaged file falls back to the default size.
  writeFileSync(join(profile, 'window.json'), '{"scale":9000}')
  app = await launch()
  try {
    await expect((await app.firstWindow()).getByRole('heading', { name: 'What shall we build?' })).toBeVisible()
    expect(await zoom()).toBeCloseTo(.8)
  } finally {
    await app.close()
  }
})

test('changing settings tabs keeps a sign-in going, and closing settings cancels it', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }) => {
      const calls: string[] = []
      Object.assign(globalThis, { calls })
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => ({
        projects: [], platform: process.platform, claudeTerminal: false, version: '0.1.0', scale: 100,
        launchers: { codex: { source: 'installed' }, claude: { source: 'installed' }, antigravity: { source: 'installed' } }
      }))
      ipcMain.removeHandler('agent:account')
      ipcMain.handle('agent:account', () => new Promise(() => {}))
      ipcMain.removeHandler('agent:cancel')
      ipcMain.handle('agent:cancel', () => { calls.push('cancel') })
    })
    const calls = () => app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls)
    await page.reload()
    await page.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('tab', { name: 'Agents' }).click()
    const codex = settings.getByRole('region', { name: 'Codex' })
    await codex.getByRole('button', { name: /^Codex/ }).click()
    await codex.getByRole('button', { name: 'Sign in with ChatGPT' }).click()
    await settings.getByRole('tab', { name: 'General' }).click()
    await settings.getByRole('tab', { name: 'Agents' }).click()
    await expect(codex).toContainText('Finish in browser')
    expect(await calls()).toEqual([])
    await page.keyboard.press('Escape')
    await expect.poll(calls).toEqual(['cancel'])
  } finally {
    await app.close()
  }
})

test('notifications and close confirmations follow the preferences', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }) => {
      const state: { alerts: unknown[]; finish?: () => void } = { alerts: [] }
      Object.assign(globalThis, { state })
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: false, version: '0.1.0', scale: 100,
        launchers: { codex: { source: 'installed' }, claude: { source: 'installed' }, antigravity: { source: 'installed' } }
      }))
      ipcMain.removeHandler('session:prompt')
      ipcMain.handle('session:prompt', () => new Promise<void>(resolve => { state.finish = resolve }))
      ipcMain.removeHandler('session:notify')
      ipcMain.handle('session:notify', (_event, alert: unknown) => { state.alerts.push(alert) })
    })
    type State = { state: { alerts: { id: string; title: string; body: string }[]; finish(): void } }
    const alerts = () => app.evaluate(() => (globalThis as unknown as State).state.alerts)
    const finish = () => app.evaluate(() => (globalThis as unknown as State).state.finish())
    await page.reload()
    const message = page.getByRole('textbox', { name: 'Message' })
    const dialog = page.getByRole('dialog')
    const close = page.getByRole('button', { name: 'Close session', exact: true })
    const heading = page.getByRole('heading', { name: 'What shall we build?' })

    // By default, Nimbus sends no notifications and always asks before closing.
    await message.fill('First')
    await message.press('Enter')
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
    await finish()
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
    expect(await alerts()).toEqual([])
    await close.click()
    await expect(dialog).toContainText('remove the conversation')
    await dialog.getByRole('button', { name: 'Cancel' }).click()

    await page.keyboard.press('Control+,')
    await dialog.getByLabel('Desktop notifications').selectOption('attention')
    await dialog.getByRole('switch', { name: 'Confirm before closing' }).uncheck()
    await page.keyboard.press('Escape')
    await close.click()
    await expect(heading).toBeVisible()
    await expect(dialog).toHaveCount(0)

    await message.fill('Second')
    await message.press('Enter')
    // Running work always needs a confirmation.
    await close.click()
    await expect(dialog).toContainText('stop the agent')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await finish()
    // "Needs attention" stays quiet for normal completions.
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
    expect(await alerts()).toEqual([])

    await page.keyboard.press('Control+,')
    await dialog.getByLabel('Desktop notifications').selectOption('all')
    await page.keyboard.press('Escape')
    await message.fill('Third')
    await message.press('Enter')
    await finish()
    await expect.poll(alerts).toMatchObject([{ title: 'Codex is finished', body: 'Second' }])

    // Clicking a notification opens its session.
    await page.getByRole('button', { name: 'New session', exact: true }).click()
    await expect(heading).toBeVisible()
    const [{ id }] = await alerts()
    await app.evaluate(({ BrowserWindow }, session: Prompt['id']) =>
      BrowserWindow.getAllWindows()[0].webContents.send('session:open', session), id)
    await expect(page.getByRole('log')).toContainText('Second')
  } finally {
    await app.close()
  }
})

test('a background chat sends one native notification that opens its session', async ({}, info) => {
  const cwd = info.outputPath('project')
  const bin = info.outputPath('bin')
  const profile = info.outputPath('profile')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(bin)
  mkdirSync(profile, { recursive: true })
  copyFileSync('tests/agent.mjs', join(cwd, 'acp'))
  copyFileSync('tests/agent.mjs', join(profile, 'acp'))
  const executable = join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy')
  if (process.platform === 'win32') copyFileSync(process.execPath, executable)
  else symlinkSync(process.execPath, executable)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(PATH|CODEX_PATH|CLAUDE_CODE_EXECUTABLE)$/i.test(key)) env[key] = value
  }
  env.PATH = bin
  // A configured but broken Codex stays in the composer, next to the agent under test.
  env.CODEX_PATH = './codex'
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + profile], env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, Notification, dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
      const shown: Electron.Notification[] = []
      const closed: string[] = []
      const focus = { value: true }
      Object.assign(globalThis, { shown, closed, focus })
      Notification.isSupported = () => true
      Notification.prototype.show = function () { shown.push(this) }
      Notification.prototype.close = function () { closed.push(this.title) }
      BrowserWindow.getAllWindows()[0].isFocused = () => focus.value
    }, cwd)
    type State = { shown: Electron.Notification[]; closed: string[]; focus: { value: boolean } }
    const shown = () => app.evaluate(() =>
      (globalThis as unknown as State).shown.map(({ title, body }) => ({ title, body })))
    const closed = () => app.evaluate(() => (globalThis as unknown as State).closed)
    await expect(page.getByRole('combobox', { name: 'Project' })).toBeVisible()
    await page.keyboard.press('Control+o')
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(cwd)
    await page.keyboard.press('Control+,')
    await page.getByLabel('Desktop notifications').selectOption('all')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Antigravity', exact: true }).click()
    const message = page.getByRole('textbox', { name: 'Message' })
    const log = page.getByRole('log')
    await message.fill('while focused')
    await message.press('Enter')
    await expect(log).toContainText('received while focused')
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
    expect(await shown()).toEqual([])

    await app.evaluate(() => { (globalThis as unknown as State).focus.value = false })
    await message.fill('permission')
    await message.press('Enter')
    await expect.poll(shown).toEqual([{ title: 'Antigravity needs your input', body: 'while focused' }])
    await page.getByRole('button', { name: 'New session', exact: true }).click()
    await expect(log).toHaveCount(0)
    await app.evaluate(() => { (globalThis as unknown as State).shown[0].emit('click') })
    await expect(log).toContainText('received while focused')
    await expect.poll(closed).toContain('Antigravity needs your input')
    await page.getByRole('button', { name: 'Deny', exact: true }).click()
    await expect.poll(shown).toHaveLength(2)
    expect((await shown())[1].title).toBe('Antigravity is finished')

    // Stopping a turn yourself never fires a "finished" notification.
    await message.fill('wait')
    await message.press('Enter')
    await expect(log).toContainText('Waiting for cancellation')
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(log).toContainText('Stopped')
    expect(await shown()).toHaveLength(2)
  } finally {
    await app.close()
    unlinkSync(executable)
  }
})
