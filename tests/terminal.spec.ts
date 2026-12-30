import { _electron, expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import type { Nimbus } from '../src/shared/bridge'

test('a delayed terminal launch keeps its screen sized and offers recovery on failure', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      const missing = { source: null, reason: 'missing-cli' }
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: true, version: '0.1.0', scale: 100,
        launchers: { codex: missing, claude: { source: 'installed' }, antigravity: missing }
      }))
      ipcMain.removeHandler('session:preload')
      ipcMain.handle('session:preload', () => ({}))
      ipcMain.removeHandler('terminal:open')
      ipcMain.handle('terminal:open', () => new Promise((_, reject) => {
        Object.assign(globalThis, { failLaunch: () => reject(new Error('Claude Code could not start.')) })
      }))
    })
    await page.reload()
    await page.getByRole('button', { name: 'Open terminal', exact: true }).click()
    const terminal = page.getByRole('region', { name: 'Claude Code terminal' })
    await expect(terminal.getByRole('status')).toContainText('Opening Claude Code…')
    await expect(terminal.locator('.xterm-helper-textarea')).toBeFocused()
    await expect(terminal.locator('.xterm-screen')).toBeVisible()
    await app.evaluate(() => (globalThis as unknown as { failLaunch: () => void }).failLaunch())
    await expect(terminal.getByRole('status')).toContainText('Claude Code could not start.')
    await terminal.getByRole('button', { name: 'New session' }).press('Enter')
    await expect(terminal).toBeHidden()
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
  } finally {
    await app.close()
  }
})

test('Claude Code terminal only runs in opened projects, without a trust prompt, and keeps a private, interactive session', async ({}, info) => {
  const project = info.outputPath('terminal project')
  mkdirSync(project, { recursive: true })
  // Exercise a real PTY with the Node REPL, without a Claude account or the user's REPL history.
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(CLAUDE_|ANTHROPIC_|NODE_REPL_|NODE_NO_READLINE|FORCE_COLOR)/i.test(key)) env[key] = value
  }
  env.CLAUDE_CODE_EXECUTABLE = process.execPath
  env.NODE_REPL_HISTORY = ''
  // A configured but broken Codex stays in the composer, next to the agent under test.
  env.CODEX_PATH = './codex'
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')], env })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ dialog }, cwd) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [cwd] })
      dialog.showMessageBox = async () => { throw new Error('Unexpected native dialog') }
    }, project)

    const open = () => page.evaluate(request => {
      const { nimbus } = globalThis as typeof globalThis & { nimbus: Nimbus }
      return nimbus.openClaudeTerminal(request)
    }, { id: randomUUID(), project, cols: 80, rows: 24 })
    await expect(open()).rejects.toThrow(/Open this project first/)
    await page.getByRole('combobox', { name: 'Project' }).click()
    await page.getByRole('option', { name: /^Open (another )?project…$/ }).click()
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(project)

    await page.getByRole('button', { name: 'Claude Agent', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Open terminal', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('tab', { name: 'Agents' }).click()
    await settings.getByRole('button', { name: /^Claude Agent/ }).click()
    await settings.getByRole('button', { name: 'Open terminal', exact: true }).click()
    await expect(settings).toBeHidden()
    const terminal = page.getByRole('region', { name: 'Claude Code terminal' })
    const rows = terminal.locator('.xterm-rows')
    const input = terminal.locator('.xterm-helper-textarea')
    await expect(terminal).toBeVisible()
    await expect(rows).toContainText('Welcome to Node.js')
    const enter = async (command: string) => {
      await input.focus()
      await page.keyboard.insertText(command)
      await page.keyboard.press('Enter')
    }
    await enter("let proof = [process.stdin.isTTY, process.stdout.isTTY, require('path').basename(process.cwd())]; proof.join(':')")
    await expect(rows).toContainText('true:true:terminal project')

    await page.getByRole('button', { name: 'New session', exact: true }).click()
    await expect(terminal).toBeHidden()
    await page.keyboard.down('Control')
    await page.keyboard.down('Space')
    const rail = page.getByRole('navigation', { name: 'Workspace' })
    await expect(rail).toContainText('0 running')
    await expect(rail.getByRole('status')).toContainText('Terminal open')
    await expect(rail).not.toContainText('true:true:terminal project')
    await page.keyboard.up('Space')
    await page.keyboard.up('Control')
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    await page.getByRole('searchbox').fill('true:true:terminal project')
    await expect(page.getByRole('dialog')).toContainText('No matching threads')
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    await page.getByRole('dialog').getByText('Claude Code terminal', { exact: true }).click()
    await expect(terminal).toBeVisible()
    await enter("proof.reverse().join('-')")
    await expect(rows).toContainText('terminal project-true-true')
    await enter('.exit')
    await expect(terminal.getByRole('status')).toContainText('Terminal session ended')
    await page.getByRole('button', { name: 'Close session', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Close session' }).click()
    await expect(terminal).toBeHidden()
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    await expect(page.getByRole('dialog')).not.toContainText('Claude Code terminal')
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})
