import { _electron, expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import type { Nimbus } from '../src/shared/bridge'

test('Claude Code terminal requires project trust and keeps a private, interactive session', async ({}, info) => {
  const project = info.outputPath('terminal project')
  mkdirSync(project, { recursive: true })
  // Exercise a real PTY with the Node REPL, without a Claude account or the user's REPL history.
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(CLAUDE_|ANTHROPIC_|NODE_REPL_|NODE_NO_READLINE|FORCE_COLOR)/i.test(key)) env[key] = value
  }
  env.CLAUDE_CODE_EXECUTABLE = process.execPath
  env.NODE_REPL_HISTORY = ''
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')], env })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ dialog }, cwd) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [cwd] })
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
    }, project)

    const open = () => page.evaluate(request => {
      const { nimbus } = globalThis as typeof globalThis & { nimbus: Nimbus }
      return nimbus.openClaudeTerminal(request)
    }, { id: randomUUID(), project, cols: 80, rows: 24 })
    await expect(open()).rejects.toThrow(/Open this project first/)
    await page.getByRole('button', { name: 'Projects' }).click()
    await page.getByRole('button', { name: 'Open project', exact: true }).click()
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(project)
    await expect(open()).rejects.toThrow(/cancelled/i)

    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async (_window, options?: Electron.MessageBoxOptions) => ({
        response: options?.title === 'Project trust' && options.defaultId === 0 ? 1 : 0,
        checkboxChecked: false
      })
    })
    await page.getByRole('button', { name: 'Claude Agent', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Open terminal', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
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
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.getByRole('searchbox').fill('true:true:terminal project')
    await expect(page.getByRole('dialog')).toContainText('No matching sessions')
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: 'Recent sessions' }).click()
    await page.getByRole('dialog').getByText('Claude Code terminal', { exact: true }).click()
    await expect(terminal).toBeVisible()
    await enter("proof.reverse().join('-')")
    await expect(rows).toContainText('terminal project-true-true')
    await enter('.exit')
    await expect(terminal.getByRole('status')).toContainText('Terminal session ended')
    await page.getByRole('button', { name: 'Close session', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Close session' }).click()
    await expect(terminal).toBeHidden()
    await page.getByRole('button', { name: 'Recent sessions' }).click()
    await expect(page.getByRole('dialog')).not.toContainText('Claude Code terminal')
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})
