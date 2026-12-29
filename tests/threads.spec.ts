import { _electron, expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import type { Prompt, PromptOutcome, SessionUpdate } from '../src/shared/bridge'

test('threads surface background attention, settle when viewed, and archive without losing history', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))

    await app.evaluate(({ ipcMain }) => {
      type Pending = {
        sender: Electron.WebContents
        id: string
        resolve: (outcome: PromptOutcome) => void
      }
      const pending = new Map<string, Pending>()
      const parked: string[] = []
      const alerts: { id: string; title: string; body: string }[] = []
      const dismissed: string[] = []
      Object.assign(globalThis, { pending, parked, alerts, dismissed })

      const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, action)
      }
      handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: false, version: '0.1.0', scale: 100,
        launchers: { codex: { source: 'installed' }, claude: { source: 'installed' }, antigravity: { source: 'installed' } }
      }))
      handle('session:prompt', ({ sender }, { id, text }: Prompt) => {
        sender.send('session:update', id, { type: 'text', text: 'Working on ' + text })
        return new Promise<PromptOutcome>(resolve => {
          pending.set(text, { sender, id, resolve })
        })
      })
      handle('session:cancel', (_event, id: string) => {
        for (const entry of pending.values()) {
          if (entry.id === id) entry.resolve('stopped')
        }
      })
      handle('session:park', (_event, id: string) => {
        parked.push(id)
        return true
      })
      handle('session:notify', (_event, alert: { id: string; title: string; body: string }) => {
        alerts.push(alert)
      })
      handle('session:dismiss-notification', (_event, id: string) => {
        dismissed.push(id)
      })
    })

    type Harness = {
      pending: Map<string, { sender: Electron.WebContents; id: string; resolve: (outcome: PromptOutcome) => void }>
      parked: string[]
      alerts: { id: string; title: string; body: string }[]
      dismissed: string[]
    }
    const resolveTurn = (name: string, outcome: PromptOutcome, update?: SessionUpdate) =>
      app.evaluate((_e, args) => {
        const entry = (globalThis as unknown as Harness).pending.get(args.name)!
        if (args.update) entry.sender.send('session:update', entry.id, args.update)
        entry.resolve(args.outcome)
      }, { name, outcome, update })
    const emitUpdate = (name: string, update: SessionUpdate) =>
      app.evaluate((_e, args) => {
        const entry = (globalThis as unknown as Harness).pending.get(args.name)!
        entry.sender.send('session:update', entry.id, args.update)
      }, { name, update })
    const state = () => app.evaluate(() => {
      const h = globalThis as unknown as Harness
      return { parked: h.parked.length, alerts: h.alerts, dismissed: h.dismissed.length }
    })

    await page.reload()
    // Enable "Needs attention" notifications to verify filtering and deduplication.
    await page.keyboard.press('Control+,')
    await page.getByLabel('Desktop notifications').selectOption('attention')
    await page.keyboard.press('Escape')

    const rail = page.getByRole('navigation', { name: 'Workspace' })
    const message = page.getByRole('textbox', { name: 'Message' })
    const toggle = page.getByRole('button', { name: /sidebar/i })

    async function start(title: string) {
      await page.keyboard.press('Control+n')
      await message.fill(title)
      await message.press('Enter')
      await expect(page.getByRole('log')).toContainText('Working on ' + title)
    }

    await start('Done task')
    await start('Broken task')
    await start('Review task')
    await start('Current task')

    // Hide the sidebar and verify collapsed attention precedence: ready -> problem -> waiting.
    await page.keyboard.press('Control+b')
    await expect(rail).toBeHidden()
    await resolveTurn('Done task', 'completed', { type: 'text', text: 'All done.' })
    await expect(toggle.locator('.toggle-icon.ready')).toBeVisible()
    // Clean completion never sends an OS notification in "Needs attention" mode.
    expect((await state()).alerts).toEqual([])

    await resolveTurn('Broken task', 'failed', { type: 'error', text: 'Build failed' })
    await expect(toggle.locator('.toggle-icon.problem')).toBeVisible()
    await expect.poll(async () => (await state()).alerts.map(a => a.title)).toEqual(['Codex ran into a problem'])

    await emitUpdate('Review task', {
      type: 'review', id: 'rev-1',
      review: { kind: 'permission', tool: { toolCallId: 't1', title: 'Edit file' }, options: [], missingEdit: false }
    })
    await expect(toggle.locator('.toggle-icon.waiting')).toBeVisible()
    // Refreshed review for the same tool must not send a duplicate notification.
    await emitUpdate('Review task', { type: 'dismiss', id: 'rev-1' })
    await emitUpdate('Review task', {
      type: 'review', id: 'rev-2', refreshed: true,
      review: { kind: 'permission', tool: { toolCallId: 't1', title: 'Edit file' }, options: [], missingEdit: false }
    })
    expect((await state()).alerts.map(a => a.title)).toEqual(['Codex ran into a problem', 'Codex needs your input'])

    // Show sidebar again. Peeking shows Finished / Error / Waiting without clearing them.
    await page.keyboard.press('Control+b')
    await expect(rail.getByRole('button', { name: /Done task · atlas · Finished/ })).toBeVisible()
    await expect(rail.getByRole('button', { name: /Broken task · atlas · Ran into a problem/ })).toBeVisible()
    await expect(rail.getByRole('button', { name: /Review task · atlas · Needs review/ })).toBeVisible()

    await page.keyboard.down('Control')
    await page.keyboard.down('Space')
    await expect(rail).toContainText('1 waiting')
    await expect(rail.getByRole('status')).toContainText('Finished')
    await page.keyboard.up('Space')
    await page.keyboard.up('Control')
    // Peeking must NOT settle the ready state.
    await expect(rail.getByRole('button', { name: /Done task · atlas · Finished/ })).toBeVisible()

    // Stopping Current task via Esc settles cleanly with no error or notification.
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
    expect((await state()).alerts).toHaveLength(2)

    // Opening Done task settles its Finished indicator.
    await page.keyboard.press('Control+1')
    await expect(rail.getByRole('button', { name: 'Done task · atlas', exact: true })).toBeVisible()

    // Archiving a settled thread via shortcut is instant, parks the session, and offers Undo.
    await page.keyboard.press('Control+Shift+A')
    await expect(rail.getByRole('button', { name: /Done task/ })).toHaveCount(0)
    await expect(page.getByRole('status')).toContainText('Thread archived')
    await expect.poll(async () => (await state()).parked).toBe(1)

    // Undo restores it immediately to the rail and opens it.
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(rail.getByRole('button', { name: 'Done task · atlas', exact: true })).toBeVisible()
    await expect(page.getByRole('log')).toContainText('All done.')

    // Add a draft on Current task so bulk "Archive settled" spares it, while Broken task is still unseen (problem).
    await page.keyboard.press('Control+4')
    await message.fill('Keep me active')
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Threads' })
    await expect(dialog.getByRole('button', { name: 'Archive settled (1)' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Archive settled (1)' }).click()
    await expect(dialog.getByText('Archived (1)')).toBeVisible()
    await expect(rail.getByRole('button', { name: /Done task/ })).toHaveCount(0)
    // Current task (has draft), Broken task (unseen problem), and Review task (waiting) stay on the rail.
    await expect(rail.locator('button.thread')).toHaveCount(3)
    await page.keyboard.press('Escape')

    // Archived threads remain searchable in Ctrl+K and auto-unarchive when you send a follow-up.
    await page.keyboard.press('Control+k')
    const search = page.getByRole('dialog', { name: 'Threads' })
    await search.getByRole('searchbox').fill('All done')
    await expect(search).toContainText('Archived')
    await search.getByText('Done task').click()
    await expect(page.locator('.session-bar')).toContainText('Archived')
    await message.fill('Follow up after archive')
    await message.press('Enter')
    await expect(page.locator('.session-bar')).not.toContainText('Archived')
    await expect(rail.getByRole('button', { name: /Done task/ })).toBeVisible()
    await resolveTurn('Follow up after archive', 'completed')

    // Dismiss pending review and finish cleanly.
    await emitUpdate('Review task', { type: 'dismiss', id: 'rev-2' })
    await resolveTurn('Review task', 'completed')
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})

test('a background Claude Code terminal bell raises quiet attention without leaking terminal content', async ({}, info) => {
  const project = info.outputPath('term-project')
  mkdirSync(project, { recursive: true })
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
    }, project)

    await expect(page.getByRole('combobox', { name: 'Project' })).toBeVisible()
    await page.keyboard.press('Control+o')
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(project)
    await page.getByRole('button', { name: 'Claude Agent', exact: true }).click()
    await page.getByRole('button', { name: 'Open terminal', exact: true }).click()
    const terminal = page.getByRole('region', { name: 'Claude Code terminal' })
    const input = terminal.locator('.xterm-helper-textarea')
    await expect(terminal.locator('.xterm-rows')).toContainText('Welcome to Node.js')

    // Ring BEL after 600ms while we switch away to a new session.
    await input.focus()
    await page.keyboard.insertText("setTimeout(() => process.stdout.write('\\x07'), 600)")
    await page.keyboard.press('Enter')
    await page.getByRole('button', { name: 'New session', exact: true }).click()

    const rail = page.getByRole('navigation', { name: 'Workspace' })
    const termButton = rail.getByRole('button', { name: /Claude Code terminal · term-project · Needs attention/ })
    await expect(termButton).toBeVisible({ timeout: 5000 })

    // Switching back clears the attention signal.
    await termButton.click()
    await expect(terminal).toBeVisible()
    await expect(rail.getByRole('button', { name: 'Claude Code terminal · term-project', exact: true })).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await app.close()
  }
})
