import { _electron, expect, test } from '@playwright/test'
import { copyFileSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Prompt } from '../src/shared/bridge'

test('shortcut search matches actions and platform chords, clears locally and keeps tab navigation', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    const shortcuts = settings.getByRole('tab', { name: 'Keyboard shortcuts' })
    await settings.getByRole('tab', { name: 'General' }).press('End')
    await page.keyboard.press('ArrowUp')
    await expect(shortcuts).toBeFocused()
    await page.keyboard.press('Tab')
    const search = settings.getByRole('searchbox', { name: 'Search keyboard shortcuts' })
    await expect(search).toBeFocused()
    const panel = settings.getByRole('tabpanel')
    await search.fill('  HaNd OfF ')
    await expect(panel.getByRole('term')).toHaveText(['Hand off thread'])
    await expect(panel.getByText('Messages')).toHaveCount(0)
    const modifier = process.platform === 'darwin' ? '⌘' : 'Ctrl'
    await search.fill(`${modifier}+Shift+G`)
    await expect(panel.getByRole('term')).toHaveText(['Git panel'])
    await search.fill(process.platform === 'darwin' ? 'cmd + 3' : 'control + 3')
    await expect(panel.getByRole('term')).toHaveText(['Go to thread'])
    await search.fill('/')
    await expect(panel.getByRole('term')).toHaveText(['Commands and saved prompts'])
    await search.fill('F2')
    await expect(panel.getByRole('term')).toHaveText(['Rename session'])
    await search.fill('no such shortcut')
    await expect(panel.getByText('No shortcuts found')).toBeVisible()
    await panel.getByRole('button', { name: 'Show all shortcuts' }).click()
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('')
    await expect(panel.getByText('New session')).toBeVisible()
    await search.fill('enter')
    await panel.getByRole('button', { name: 'Clear search' }).click()
    await expect(search).toBeFocused()
    await search.fill('archive')
    await search.press('Escape')
    await expect(search).toHaveValue('')
    await search.press('Shift+Tab')
    await expect(shortcuts).toBeFocused()
    await shortcuts.press('ArrowDown')
    await expect(settings.getByRole('tab', { name: 'About' })).toBeFocused()
  } finally {
    await app.close()
  }
})

test('duplicate prompt is an independent draft until saved, with a unique slash name and intact blanks', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const original = { id: 'original', name: 'review', text: 'Review {{file}} for {{concern}}.' }
    const existing = [original, { ...original, id: 'another', name: 'review-copy' }]
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: false, version: '0.1.0', scale: 100,
        launchers: { codex: { source: 'installed' }, claude: { source: 'installed' }, antigravity: { source: 'installed' } }
      }))
      ipcMain.removeHandler('session:preload')
      ipcMain.handle('session:preload', () => ({}))
    })
    await page.evaluate(items => localStorage.setItem('saved-prompts', JSON.stringify(items)), existing)
    await page.reload()
    const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('saved-prompts')!))
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('tab', { name: 'Saved prompts' }).click()
    const duplicate = settings.getByRole('button', { name: 'Duplicate review', exact: true })
    const name = settings.getByLabel('Name', { exact: true })
    const text = settings.getByLabel('Message', { exact: true })
    const save = settings.getByRole('button', { name: 'Save prompt' })
    await duplicate.click()
    await expect(name).toBeFocused()
    await expect(name).toHaveValue('review-copy-2')
    await expect(text).toHaveValue(original.text)
    await name.fill('/Review')
    await text.fill('Discard this edit')
    await save.click()
    await expect(settings.getByRole('alert')).toContainText('already have')
    expect(await stored()).toEqual(existing)
    await settings.getByRole('button', { name: 'Cancel' }).click()
    await expect(duplicate).toBeFocused()
    expect(await stored()).toEqual(existing)
    await duplicate.press('Enter')
    await name.fill('Review security')
    await settings.getByRole('tab', { name: 'General' }).click()
    await settings.getByRole('tab', { name: 'Saved prompts' }).click()
    await expect(name).toHaveValue('Review security')
    await expect(text).toHaveValue(original.text)
    await save.click()
    const prompts = await stored()
    expect(prompts).toEqual([...existing, { id: expect.any(String), name: 'review-security', text: original.text }])
    expect(new Set(prompts.map((item: typeof original) => item.id)).size).toBe(3)
    await page.keyboard.press('Escape')
    const message = page.getByRole('textbox', { name: 'Message' })
    await message.fill('/review-sec')
    await message.press('Tab')
    await expect(message).toHaveValue(original.text)
    await page.keyboard.type('main.ts')
    await message.press('Tab')
    await page.keyboard.type('risks')
    await expect(message).toHaveValue('Review main.ts for risks.')
  } finally {
    await app.close()
  }
})

test('issue connections clear the saved token and keep long account names inside the panel', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      const github = { state: 'signed-out' }
      ipcMain.removeHandler('issue:connections')
      ipcMain.handle('issue:connections', () => ({ github }))
      ipcMain.removeHandler('issue:connect')
      ipcMain.handle('issue:connect', () => ({ github, linear: { name: 'example'.repeat(30) } }))
      ipcMain.removeHandler('issue:disconnect')
      ipcMain.handle('issue:disconnect', () => ({ github }))
    })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('tab', { name: 'Issues' }).click()
    const panel = page.getByRole('tabpanel', { name: 'Issues' })
    const key = panel.getByLabel('Linear API key')
    await key.fill('sample-value')
    await key.press('Enter')
    await expect(panel.getByText(/Connected as/)).toBeVisible()
    await expect(key).toHaveCount(0)
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await panel.getByRole('button', { name: 'Disconnect Linear' }).click()
    await expect(key).toHaveValue('')
  } finally {
    await app.close()
  }
})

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
    await expect(settings.getByRole('tabpanel')).toContainText('Version 0.2.3')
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
