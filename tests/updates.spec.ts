import { _electron, expect, test } from '@playwright/test'
import type { UpdateStatus } from '../src/shared/bridge'

test('an update waits for the user, who can restart from the title bar or settings', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }) => {
      const calls: string[] = []
      Object.assign(globalThis, { calls })
      const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, action)
      }
      const installed = { source: 'installed' }
      handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: false, version: '0.1.0', scale: 100,
        launchers: { codex: installed, claude: installed, antigravity: installed }, update: { state: 'checking' }
      }))
      handle('update:check', () => { calls.push('check') })
      handle('update:install', () => { calls.push('install') })
    })
    await page.reload()
    const calls = () => app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls)
    const send = (status: UpdateStatus) => app.evaluate(({ BrowserWindow }, value) =>
      BrowserWindow.getAllWindows()[0].webContents.send('update:status', value), status)
    const settings = page.getByRole('dialog', { name: 'Settings' })
    const status = settings.getByRole('tabpanel').getByRole('status')
    const restart = page.getByRole('button', { name: 'Restart to update' })
    const confirm = page.getByRole('dialog', { name: 'Restart to update' })

    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await settings.getByRole('tab', { name: 'About' }).click()
    await expect(status).toHaveText('Checking for updates…')
    await send({ state: 'failed' })
    await expect(status).toHaveText('Couldn’t check for updates')
    await settings.getByRole('button', { name: 'Try again' }).click()
    await expect.poll(calls).toEqual(['check'])
    await send({ state: 'current' })
    await expect(status).toHaveText('Nimbus is up to date')
    await send({ state: 'downloading', version: '0.2.0' })
    await expect(status).toHaveText('Downloading Nimbus 0.2.0…')
    await expect(restart).toHaveCount(0)

    await send({ state: 'ready', version: '0.2.0' })
    await expect(status).toHaveText('Nimbus 0.2.0 is ready')
    await page.keyboard.press('Escape')

    // With something to lose, both buttons ask first. Escape dismisses the question.
    const message = page.getByRole('textbox', { name: 'Message' })
    await message.fill('Unsent message')
    await restart.click()
    await expect(confirm).toContainText('stops running agents')
    await page.keyboard.press('Escape')
    await expect(confirm).toBeHidden()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await settings.getByRole('tab', { name: 'About' }).click()
    await settings.getByRole('button', { name: 'Restart to update' }).click()
    await expect(settings).toHaveCount(0)
    await expect(confirm).toBeInViewport({ ratio: 1 })
    expect(await calls()).toEqual(['check'])
    await confirm.getByRole('button', { name: 'Restart', exact: true }).click()
    await expect.poll(calls).toEqual(['check', 'install'])
    await page.keyboard.press('Escape')
    await message.fill('')

    // The button stays in the title bar when the sidebar is hidden, and fits the smallest window.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    await page.getByRole('button', { name: 'Hide sidebar' }).click()
    await expect(restart).toBeInViewport({ ratio: 1 })
    // Nothing is open now, so there's nothing to ask about.
    await restart.click()
    await expect.poll(calls).toEqual(['check', 'install', 'install'])
  } finally {
    await app.close()
  }
})

test('a copy that can’t update itself doesn’t offer to', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('tab', { name: 'About' }).click()
    await expect(settings.getByRole('button', { name: 'Release notes' })).toBeVisible()
    await expect(settings.getByRole('tabpanel').getByRole('status')).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('a Mac copy outside Applications says how to get updates', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('tab', { name: 'About' }).click()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('update:status', { state: 'misplaced' }))
    const status = page.getByRole('tabpanel').getByRole('status')
    await expect(status).toHaveText('To get updates, quit Nimbus and use Finder to move it to Applications.')
    await expect(page.getByRole('button', { name: /^(Check now|Try again|Restart to update)$/ })).toHaveCount(0)
  } finally {
    await app.close()
  }
})
