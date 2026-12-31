import { _electron, expect, test } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import type { Prompt, PromptOutcome, SessionUpdate } from '../src/shared/bridge'

test('Ctrl+K follows visible thread order and opens a message match from the search field', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      const threads = Array.from({ length: 16 }, (_, i) => {
        const name = i === 1 ? 'borealis' : 'atlas'
        const text = i === 15 ? 'Earlier notes. '.repeat(100) + 'Check <b>Marigold</b> next.' : 'Notes for task ' + i
        return {
          id: crypto.randomUUID(), title: 'Task ' + i, agent: 'codex', project: { name, path: name },
          pinned: i === 3, archived: i === 15, draft: '', messages: [{ id: crypto.randomUUID(), type: 'user', text }]
        }
      })
      ipcMain.removeHandler('history:load')
      ipcMain.handle('history:load', () => ({ threads, resumable: [] }))
      ipcMain.removeHandler('session:preload')
      ipcMain.handle('session:preload', () => {})
    })
    await page.reload()
    await expect(page.getByRole('navigation', { name: 'Workspace' }).locator('.thread')).toHaveCount(15)
    const keys = page.keyboard
    const dialog = page.getByRole('dialog', { name: 'Threads' })
    const search = dialog.getByRole('searchbox', { name: 'Search threads' })
    const highlighted = dialog.locator('.highlighted')
    await keys.press('Control+k')
    await keys.press('ArrowUp')
    await expect(highlighted).toHaveAccessibleName('Task 1')
    await expect(highlighted).toBeInViewport({ ratio: 1 })
    await expect(search).toBeInViewport({ ratio: 1 })
    await expect(search).toBeFocused()
    await keys.press('ArrowDown')
    await expect(highlighted).toHaveAccessibleName('Task 3 atlas')
    const box = (await search.boundingBox())!
    expect((await highlighted.boundingBox())!.y).toBeGreaterThan(box.y + box.height)
    await keys.press('ArrowDown')
    await keys.press('ArrowDown')
    await expect(highlighted).toHaveAccessibleName('Task 2')
    await keys.press('Enter')
    await expect(page.getByRole('log')).toContainText('Notes for task 2')

    await keys.press('Control+k')
    await keys.press('Tab')
    await keys.press('Tab')
    await expect(dialog.getByRole('button', { name: 'Unpin session' })).toBeFocused()
    await dialog.getByText('Archived (1)').click()
    await search.focus()
    await keys.press('ArrowUp')
    await expect(highlighted).toHaveAccessibleName('Task 15 Archived atlas')
    await search.fill('no such thread')
    await keys.press('Enter')
    await expect(dialog).toContainText('No matching threads.')
    await search.fill('marigold')
    await expect(highlighted).toHaveAccessibleName('Task 15 Archived atlas')
    await expect(highlighted).toHaveAccessibleDescription(/….*Check <b>Marigold<\/b> next\./)
    await expect(highlighted.locator('mark')).toHaveText('Marigold')
    await expect(highlighted.locator('b')).toHaveCount(0)
    await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await expect(search).toBeFocused()
    await keys.press('Enter')
    await expect(page.locator('.session-bar')).toContainText('Archived')
  } finally {
    await app.close()
  }
})

test('Ctrl+K counts thread matches, keeps projects readable and recovers without hiding prompt shortcuts', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      const threads = [{
        id: crypto.randomUUID(), title: 'Ignore expired cache entries and add a regression test', agent: 'codex',
        project: { name: 'atlas', path: 'atlas' }, tags: ['performance', 'backend', 'cache'], draft: '', messages: []
      }]
      ipcMain.removeHandler('history:load')
      ipcMain.handle('history:load', () => ({ threads, resumable: [] }))
      ipcMain.removeHandler('history:past')
      ipcMain.handle('history:past', () => ({ state: 'ready', sessions: [] }))
    })
    await page.reload()
    await expect(page.locator('nav button.thread')).toHaveCount(1)
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog', { name: 'Threads' })
    const search = dialog.getByRole('searchbox')
    const filter = dialog.getByRole('button', { name: 'performance', exact: true })
    await filter.click()
    await expect(search).toHaveValue('#performance')
    await expect(dialog.getByRole('status')).toHaveText('1 thread')
    const project = dialog.getByText('atlas', { exact: true })
    expect(await project.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await search.press('ControlOrMeta+a')
    await search.press('Backspace')
    await expect(filter).toHaveAttribute('aria-pressed', 'false')
    await expect(dialog.getByRole('status')).toBeEmpty()
    await search.fill('Explore codebase')
    await expect(dialog).toContainText('Prompt shortcuts')
    await expect(dialog).not.toContainText('No matching threads.')
    await search.fill('no such thread')
    await expect(dialog.getByRole('status')).toHaveText('0 threads')
    await dialog.getByRole('button', { name: 'Open a past session…' }).click()
    await expect(page.getByRole('searchbox', { name: 'Search past sessions' })).toBeFocused()
  } finally {
    await app.close()
  }
})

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
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue('atlas')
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

test('a long thread opens at its latest message, from every way in', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1100, 700)
      const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, action)
      }
      const project = { name: 'atlas', path: 'atlas' }
      const reply = (name: string, i: number) => `Reply ${i} of ${name}.\n\n` + 'It explains the change in detail. '.repeat(20) +
        '\n\n- one\n- two\n\n```ts\nconst ready = true\n```\n\n' + 'And then some more.\n\n'.repeat(6)
      const threads = ['Amber', 'Birch', 'Cedar'].map((title, at) => ({
        id: crypto.randomUUID(), title, agent: 'codex', project, draft: '', createdAt: at + 1,
        messages: Array.from({ length: 12 }, (_, i) => [
          { id: crypto.randomUUID(), type: 'user', text: `Question ${i}` },
          { id: crypto.randomUUID(), type: 'text', text: reply(title, i) }
        ]).flat()
      }))
      handle('history:load', () => ({ threads, resumable: [] }))
      handle('workspace', () => ({
        projects: [project], platform: process.platform, claudeTerminal: false,
        launchers: { codex: { source: 'installed' }, claude: { source: 'installed' }, antigravity: { source: 'installed' } }
      }))
      handle('history:past', (_event, agent: string) => ({
        state: 'ready', sessions: agent === 'codex' ? [{ id: 'past', title: 'Dogwood', project, updatedAt: 1 }] : []
      }))
      handle('history:import', () => ({
        project, settings: {}, title: 'Dogwood', updates: Array.from({ length: 12 }, (_, i) => [
          { type: 'user', messageId: 'u' + i, text: `Question ${i}` },
          { type: 'text', messageId: 'a' + i, text: reply('Dogwood', i) }
        ]).flat()
      }))
      for (const name of ['session:preload', 'session:configure']) handle(name, () => ({}))
    })
    await page.reload()
    const rail = page.getByRole('navigation', { name: 'Workspace' })
    const log = page.getByRole('log')
    const keys = page.keyboard
    await expect(rail.locator('.thread')).toHaveCount(3)

    // Where the log was in each frame. A message sent from a frame arrives once it's drawn.
    await page.evaluate(`
      frames = []
      const { port1, port2 } = new MessageChannel()
      port1.onmessage = () => {
        const log = document.querySelector('.log')
        if (log?.clientHeight) frames.push({
          thread: /Reply 0 of (\\w+)/.exec(log.textContent)?.[1], top: log.scrollTop,
          fromEnd: log.scrollHeight - log.scrollTop - log.clientHeight
        })
        requestAnimationFrame(() => port2.postMessage(0))
      }
      port2.postMessage(0)
    `)
    type Frame = { thread?: string; top: number; fromEnd: number }
    let last = ''
    async function opens(name: string, open: () => Promise<unknown>) {
      await page.evaluate('frames = []')
      await open()
      await expect(log).toContainText(`Reply 11 of ${name}.`)
      await page.waitForTimeout(300)
      const frames = (await page.evaluate('frames') as Frame[]).filter(({ thread }) => thread === name || thread !== last)
      const end = frames.at(-1)!.top
      expect(end).toBeGreaterThan(5000)
      // A font that loads late can still move the end a little.
      expect(frames.filter(({ thread, top, fromEnd }) => thread !== name || top < end - 200 || fromEnd >= 2)).toEqual([])
      last = name
    }
    await opens('Amber', () => rail.getByRole('button', { name: /^Amber/ }).click())
    await opens('Birch', () => rail.getByRole('button', { name: /^Birch/ }).click())
    await opens('Cedar', () => keys.press('Control+3'))
    await opens('Amber', () => keys.press('Control+Tab'))
    await opens('Birch', async () => {
      await keys.press('Control+k')
      await page.getByRole('searchbox', { name: 'Search threads' }).fill('Birch')
      await keys.press('Enter')
    })
    await opens('Birch', async () => {
      await keys.press('Control+Shift+D')
      await expect(log).toBeHidden()
      await page.evaluate('frames = []')
      await keys.press('Control+Shift+D')
    })
    await opens('Birch', async () => {
      await keys.press('Control+n')
      await expect(log).toHaveCount(0)
      await page.evaluate('frames = []')
      await rail.getByRole('button', { name: /^Birch/ }).click()
    })
    await opens('Dogwood', async () => {
      await keys.press('Control+k')
      await page.getByRole('button', { name: 'Open a past session…' }).click()
      await page.getByRole('dialog', { name: 'Past sessions' }).getByText('Dogwood').click()
    })
  } finally {
    await app.close()
  }
})
