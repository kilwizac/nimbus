import { expect } from '@playwright/test'
import type { UpdateStatus } from '../src/shared/bridge'
import { mockWorkspace, sendToWindow, setSize, test } from './electron'

test('an update waits for the user, who can restart from the title bar or settings', async ({ app, page }) => {
  await mockWorkspace(app, page, { update: { state: 'checking' } })
  await app.evaluate(({ ipcMain }) => {
    const calls: string[] = []
    Object.assign(globalThis, { calls })
    for (const [ch, label] of [['update:check', 'check'], ['update:install', 'install']] as const) {
      ipcMain.removeHandler(ch)
      ipcMain.handle(ch, () => { calls.push(label) })
    }
  })
  await page.reload()
  const calls = () => app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls)
  const send = (status: UpdateStatus) => sendToWindow(app, 'update:status', status)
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
  const defer = confirm.getByRole('button', { name: 'Keep working' })
  await expect(defer).toBeFocused()
  await defer.press('Enter')
  await expect(confirm).toBeHidden()
  await expect(restart).toBeFocused()
  await expect(message).toHaveValue('Unsent message')
  await restart.press('Enter')
  await expect(defer).toBeFocused()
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
  await setSize(app, 780, 600)
  await page.getByRole('button', { name: 'Hide sidebar' }).click()
  await expect(restart).toBeInViewport({ ratio: 1 })
  // Nothing is open now, so there's nothing to ask about.
  await restart.click()
  await expect.poll(calls).toEqual(['check', 'install', 'install'])
})

test('a narrow window fits Git and update controls and dismisses the update before stopping a turn', async ({ app, page }) => {
  await mockWorkspace(app, page, {
    size: [780, 600],
    projects: [{ name: 'atlas-platform-observability-and-instrumentation', path: 'atlas' }],
    update: { state: 'ready', version: '0.2.0' },
    ipc: {
      'git:status': {
        state: 'ready', branch: 'feature/cache-invalidation-on-account-transfers', ahead: 2, behind: 3,
        remote: 'origin', files: [{ path: 'src/cache.ts', unstaged: 'modified' }]
      },
      'git:fetch': undefined,
      'pull:status': { state: 'ready', pull: { number: 1234 }, result: 'running' },
      'session:preload': {}
    }
  })
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('session:prompt')
    ipcMain.handle('session:prompt', () => new Promise<void>(resolve => {
      ipcMain.removeHandler('session:cancel')
      ipcMain.handle('session:cancel', () => resolve())
    }))
  })
  await page.reload()
  const git = page.getByRole('button', { name: /^Git: feature/ })
  await expect(git).toHaveAccessibleName(/2 to push, 3 to pull, pull request #1234, checks running/)
  await expect(git).toBeInViewport({ ratio: 1 })
  await expect(git.locator('.running')).toBeInViewport({ ratio: 1 })
  const message = page.getByRole('textbox', { name: 'Message' })
  await message.fill('Check the invalidation rules')
  await message.press('Enter')
  const stop = page.getByRole('button', { name: 'Stop', exact: true })
  await expect(stop).toBeVisible()
  await page.getByRole('button', { name: 'Restart to update' }).click()
  const confirm = page.getByRole('dialog', { name: 'Restart to update' })
  await expect(confirm).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(confirm).toBeHidden()
  await expect(stop).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(stop).toBeHidden()
})

test('a copy that can’t update itself doesn’t offer to', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings.getByRole('tab', { name: 'About' }).click()
  await expect(settings.getByRole('button', { name: 'Release notes' })).toBeVisible()
  await expect(settings.getByRole('tabpanel').getByRole('status')).toHaveCount(0)
})

test('a Mac copy outside Applications says how to get updates', async ({ app, page }) => {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'About' }).click()
  await sendToWindow(app, 'update:status', { state: 'misplaced' })
  const status = page.getByRole('tabpanel').getByRole('status')
  await expect(status).toHaveText('To get updates, quit Nimbus and use Finder to move it to Applications.')
  await expect(page.getByRole('button', { name: /^(Check now|Try again|Restart to update)$/ })).toHaveCount(0)
})
