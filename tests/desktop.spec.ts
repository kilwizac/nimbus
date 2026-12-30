import { _electron, expect, test } from '@playwright/test'
import { copyFileSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { Prompt } from '../src/shared/bridge'

function fixtureEnv(bin: string) {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(PATH|CODEX_PATH|CLAUDE_CODE_EXECUTABLE)$/i.test(key)) env[key] = value
  }
  env.PATH = bin
  // A configured but broken Codex stays in the composer, next to the agent under test.
  env.CODEX_PATH = './codex'
  return env
}

function installAgy(bin: string) {
  const executable = join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy')
  if (process.platform === 'win32') copyFileSync(process.execPath, executable)
  else symlinkSync(process.execPath, executable)
  return executable
}

test('the build loads the bundled renderer even with a leftover dev server URL', async ({}, info) => {
  const app = await _electron.launch({
    args: ['.', '--user-data-dir=' + info.outputPath('profile')],
    env: { ...process.env, ELECTRON_RENDERER_URL: 'http://127.0.0.1:1' }
  })
  try {
    const page = await app.firstWindow()
    await expect(page).toHaveURL(/^file:.*\/renderer\/index\.html$/)
    await expect(page.getByRole('heading', { name: 'What shall we build?' })).toBeVisible()
  } finally {
    await app.close()
  }
})

test('the interface scale ignores a zoom level saved in the profile', async ({}, info) => {
  const args = ['.', '--user-data-dir=' + info.outputPath('profile')]
  const zoom = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor())
  let app = await _electron.launch({ args })
  let expected: number
  try {
    await expect((await app.firstWindow()).getByRole('heading', { name: 'What shall we build?' })).toBeVisible()
    expected = await zoom()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.5))
    expect(await zoom()).toBeCloseTo(1.5)
  } finally {
    await app.close()
  }
  app = await _electron.launch({ args })
  try {
    await expect((await app.firstWindow()).getByRole('heading', { name: 'What shall we build?' })).toBeVisible()
    expect(await zoom()).toBeCloseTo(expected)
  } finally {
    await app.close()
  }
})

test('desktop shell, settings and keyboard shortcuts', async ({}, info) => {
  const bin = info.outputPath('bin')
  mkdirSync(bin, { recursive: true })
  const executable = installAgy(bin)
  const app = await _electron.launch({
    args: ['.', '--user-data-dir=' + info.outputPath('profile')],
    env: {
      ...fixtureEnv(bin + delimiter + process.env.PATH), CODEX_PATH: process.execPath, CLAUDE_CODE_EXECUTABLE: process.execPath
    }
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'What shall we build?' })).toBeVisible()
    const artwork = page.locator('img.sky')
    await expect(artwork).toHaveJSProperty('naturalWidth', 1584)
    await expect(artwork).toBeInViewport({ ratio: 1 })
    await expect(page.getByLabel('Project', { exact: true })).toBeVisible()
    await expect(page.getByPlaceholder('Describe a task…')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
    await page.getByRole('button', { name: 'Claude Agent' }).click()
    await expect(page.getByRole('button', { name: 'Claude Agent' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    await page.getByText('Review changes').click()
    await expect(page.getByRole('textbox')).toHaveValue(/Review the current changes/)
    await page.keyboard.press('Control+b')
    await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible()
    await page.keyboard.press('Control+b')
    await expect(page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Agents' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByLabel('Default agent').selectOption('antigravity')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    // A new default applies to new sessions. It leaves the agent picked for this draft alone.
    await expect(page.getByRole('button', { name: 'Claude Agent' })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('textbox')).toHaveValue(/Review the current changes/)
    await page.keyboard.press('Control+n')
    await expect(page.getByRole('button', { name: 'Antigravity' })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Control+,')
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings.getByLabel('Default agent')).toHaveValue('antigravity')
    // Tabs take focus when the dialog opens and move with the arrow keys.
    await expect(settings.getByRole('tab', { name: 'General' })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(settings.getByRole('tab', { name: 'Agents' })).toBeFocused()
    await expect(settings.getByRole('region')).toHaveCount(3)
    await settings.getByRole('button', { name: /^Antigravity/ }).press('Enter')
    await expect(settings).toContainText('agy login')
    await settings.getByRole('button', { name: /^Claude Agent/ }).press('Space')
    await expect(settings).toContainText('agy login')
    await expect(settings).toContainText('claude auth login')
    await expect(settings.getByRole('button', { name: 'Sign in with Claude' })).toBeVisible()
    await settings.getByRole('tab', { name: 'Keyboard shortcuts' }).click()
    await expect(settings.getByRole('tabpanel')).toContainText('Send message')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    await expect(page.getByRole('dialog')).toContainText('Your threads will appear here')
    await page.keyboard.press('Escape')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    await expect(artwork).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('group', { name: 'Choose an agent' })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: 'Send' })).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Control+k')
    await page.getByRole('button', { name: 'Find bugs' }).click()
    await expect(page.getByRole('textbox')).toHaveValue(/Look for likely bugs/)
    await page.getByRole('textbox').fill('A long prompt with several lines.\n'.repeat(20))
    await expect(page.getByRole('group', { name: 'Choose an agent' })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('button', { name: 'Send' })).toBeInViewport({ ratio: 1 })
  } finally {
    await app.close()
    await expect(() => unlinkSync(executable)).toPass({ timeout: 5000 })
  }
})

test('shortcuts work as soon as a dialog is dismissed', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await page.getByRole('textbox').fill('Discard me')
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    // Press the shortcut before the next frame, when the browser would send the close event.
    await page.evaluate(`(async () => {
      document.querySelector('dialog').requestClose()
      await Promise.resolve()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', ctrlKey: true }))
    })()`)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('textbox')).toHaveValue('')
  } finally {
    await app.close()
  }
})

test('opening a first project and choosing a prompt leave the user in control of sending', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      const missing = { source: null, reason: 'missing-cli' }
      const launchers = { codex: { source: 'installed' }, claude: missing, antigravity: missing }
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => ({ projects: [], platform: process.platform, launchers }))
      let canceled = false
      ipcMain.removeHandler('project:open')
      ipcMain.handle('project:open', () => {
        if (canceled) return { path: 'atlas', name: 'atlas' }
        canceled = true
      })
      ipcMain.removeHandler('session:preload')
      ipcMain.handle('session:preload', () => ({
        mode: { current: 'Ask', options: ['Read-only', 'Ask'].map(name => ({ value: name, name })) }
      }))
    })
    await page.reload()
    const message = page.getByRole('textbox', { name: 'Message' })
    const open = page.getByRole('region', { name: 'Prompt' }).getByRole('button', { name: 'Open project', exact: true })
    await expect(message).toBeFocused()
    await expect(open).toHaveAccessibleDescription(/folders you trust/)
    await message.fill('Keep this draft')
    await open.click()
    await expect(message).toHaveValue('Keep this draft')
    await open.click()
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('Keep this draft')
    const starter = page.getByRole('button', { name: 'Explore codebase' })
    await expect(starter).toHaveCount(0)
    await page.keyboard.press('Control+k')
    await expect(page.getByRole('searchbox')).toBeFocused()
    await expect(starter).toHaveCount(0)
    await page.keyboard.press('Escape')
    await message.fill('')
    await expect(starter).toBeInViewport({ ratio: 1 })
    await starter.click()
    await expect(message).toBeFocused()
    await expect(message).toHaveValue(/^Walk me through/)
    const mode = page.getByRole('button', { name: 'Permission mode', exact: true })
    await expect(mode).toHaveText('Ask')
    await mode.press('Enter')
    await expect(page.getByRole('button', { name: 'Ask', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(page.getByRole('button', { name: 'Read-only', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(message).toBeFocused()
    await expect(page.getByRole('log')).toHaveCount(0)
  } finally {
    await app.close()
  }
})

test('the composer switches projects without moving an existing thread or losing its draft', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const folder = info.outputPath('a project with a very long name for the compact composer')
    const other = info.outputPath('atlas')
    // Start with the empty project list of a packaged app and keep the first prompt running.
    await app.evaluate(({ BrowserWindow, dialog, ipcMain }, paths) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => ({
        projects: [], platform: process.platform, claudeTerminal: false,
        launchers: { codex: { source: 'installed' }, claude: { source: 'installed' }, antigravity: { source: 'installed' } }
      }))
      dialog.showOpenDialog = async () => {
        const path = paths.shift()
        return { canceled: !path, filePaths: path ? [path] : [] }
      }
      let finish: () => void
      ipcMain.removeHandler('session:prompt')
      ipcMain.removeHandler('session:cancel')
      ipcMain.handle('session:prompt', ({ sender }, { id, project }: Prompt) => {
        sender.send('session:update', id, { type: 'text', text: project })
        return new Promise<void>(resolve => { finish = resolve })
      })
      ipcMain.handle('session:cancel', () => finish())
    }, [folder, other])
    await page.reload()
    const prompt = page.getByRole('region', { name: 'Prompt' })
    const picker = page.getByRole('combobox', { name: 'Project' })
    const message = prompt.getByRole('textbox')
    await message.fill('Keep this first prompt')
    await picker.click()
    await expect(page.getByRole('option')).toHaveText(['Open project…'])
    await page.getByRole('option', { name: 'Open project…' }).click()
    await expect(picker).toHaveValue(folder)
    await expect(message).toBeFocused()
    await expect(prompt.getByRole('button', { name: 'Send' })).toBeInViewport({ ratio: 1 })
    await picker.click()
    await page.getByRole('option', { name: 'Open another project…' }).click()
    await expect(picker).toHaveValue(other)
    await expect(message).toHaveValue('Keep this first prompt')
    await message.press('Enter')
    await expect(page.getByRole('log')).toContainText(other)
    await message.fill('Unsent follow-up')
    await picker.click()
    await expect(page.getByText('Changing projects starts a new session.')).toBeVisible()
    await page.keyboard.press('Escape')
    const stop = prompt.getByRole('button', { name: 'Stop', exact: true })
    await expect(stop).toBeVisible()
    await picker.click()
    await page.getByRole('option', { name: 'Open another project…' }).click()
    await expect(picker).toHaveValue(other)
    await expect(message).toHaveValue('Unsent follow-up')
    await picker.press('Space')
    await page.keyboard.press('ArrowUp')
    await page.keyboard.press('Enter')
    await expect(picker).toHaveValue(folder)
    await expect(message).toHaveValue('')
    await expect(page.getByRole('log')).toHaveCount(0)
    await page.keyboard.press('Control+1')
    await expect(picker).toHaveValue(other)
    await expect(message).toHaveValue('Unsent follow-up')
    await stop.click()
  } finally {
    await app.close()
  }
})

test('renaming from the session bar restores keyboard focus and respects blur clicks', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('history:load')
      ipcMain.handle('history:load', () => ({ resumable: [], threads: [{
        id: crypto.randomUUID(), title: 'Original', agent: 'codex', project: { name: 'atlas', path: 'atlas' },
        draft: 'Unsent message', messages: []
      }] }))
      ipcMain.removeHandler('session:preload')
      ipcMain.handle('session:preload', () => {})
    })
    await page.reload()
    await page.getByRole('button', { name: /^Original · atlas/ }).click()
    const bar = page.locator('.session-bar')
    const rename = bar.getByRole('button', { name: 'Rename session' })
    const name = bar.getByRole('textbox', { name: 'Session name' })
    const message = page.getByRole('textbox', { name: 'Message' })
    await rename.click()
    await expect(name).toBeFocused()
    await name.fill('  New   name  ')
    await name.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await expect(name).toBeFocused()
    await name.press('Enter')
    await expect(bar).toContainText('New name')
    await expect(rename).toBeFocused()
    await rename.press('Space')
    await name.fill('Not saved')
    await name.press('Escape')
    await expect(rename).toBeFocused()
    await expect(bar).toContainText('New name')
    await message.press('F2')
    await name.press('Escape')
    await expect(message).toBeFocused()
    await bar.getByText('New name').dblclick()
    await name.fill('Saved on blur')
    await message.click()
    await expect(bar).toContainText('Saved on blur')
    await expect(message).toBeFocused()
    await expect(message).toHaveValue('Unsent message')
  } finally {
    await app.close()
  }
})

test('copying project and isolated worktree paths keeps the session in place', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    const parentProject = info.outputPath('source folder', 'atlas')
    const path = info.outputPath('worktrees', 'atlas', 'a long branch name with spaces')
    await app.evaluate(({ BrowserWindow, ipcMain }, worktree) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      ipcMain.removeHandler('history:load')
      ipcMain.handle('history:load', () => ({ resumable: [], threads: [{
        id: crypto.randomUUID(), title: 'Inspect worktree', agent: 'codex', project: { name: 'atlas', path: worktree.path },
        worktree, draft: 'Continue later', messages: []
      }] }))
      ipcMain.removeHandler('session:preload')
      ipcMain.handle('session:preload', () => {})
      const copied: string[] = []
      Object.assign(globalThis, { copied })
      ipcMain.removeHandler('app:copy')
      ipcMain.handle('app:copy', (_, value: string) => {
        if (copied.length === 2) throw new Error('Clipboard unavailable')
        copied.push(value)
      })
    }, { path, parentProject, branch: 'feature/check-cache-boundaries' })
    await page.reload()
    await page.getByRole('button', { name: /^Inspect worktree · atlas/ }).click()
    const project = page.getByRole('button', { name: 'Copy project path' })
    const worktree = page.getByRole('button', { name: 'Copy worktree path' })
    await project.click()
    await expect(page.getByText('Project path copied')).toBeVisible()
    await worktree.press('Enter')
    await expect(page.getByText('Worktree path copied')).toBeVisible()
    expect(await app.evaluate(() => (globalThis as unknown as { copied: string[] }).copied)).toEqual([parentProject, path])
    await worktree.click()
    await expect(page.getByRole('alert')).toContainText('Couldn’t copy worktree path')
    await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('Continue later')
  } finally {
    await app.close()
  }
})

test('the composer toolbar fits long settings and lines up with the conversation', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => ({
        projects: [{ name: 'a project with a long but realistic name', path: 'project' }], platform: process.platform, claudeTerminal: true,
        launchers: { codex: { source: 'installed' }, claude: { source: 'installed' }, antigravity: { source: 'installed' } }
      }))
      const only = (name: string) => ({ current: name, options: [{ value: name, name }] })
      ipcMain.removeHandler('session:configure')
      ipcMain.handle('session:configure', () => ({
        model: only('A model with a very long display name'), thought_level: only('Extra high'),
        mode: only('Full access without asking first')
      }))
      ipcMain.removeHandler('session:prompt')
      ipcMain.handle('session:prompt', ({ sender }, { id }: Prompt) => {
        sender.send('session:update', id, { type: 'text', text: 'A long reply.\n\n'.repeat(40) })
      })
    })
    await page.reload()
    const prompt = page.getByRole('region', { name: 'Prompt' })
    const send = prompt.getByRole('button', { name: 'Send' })
    const truncated = () => page.locator('header .truncate, .toolbar .truncate').evaluateAll(labels =>
      labels.filter(label => label.scrollWidth > label.clientWidth).map(label => label.textContent))
    const inset = async () => {
      const [box, button] = await Promise.all([prompt.locator('.composer').boundingBox(), send.boundingBox()])
      return Math.round(box!.x + box!.width - button!.x - button!.width)
    }
    const project = page.getByRole('combobox', { name: 'Project' })
    const before = await inset()
    const place = await project.boundingBox()
    // The widest default labels fit in full.
    await prompt.getByRole('button', { name: 'Claude Agent' }).click()
    await expect.poll(truncated).toEqual([])
    expect(await inset()).toBe(before)
    // Opening any composer list leaves the project where it is.
    for (const [name, list] of [
      [/^Claude Agent model/, 'Available models'], ['Permission mode', 'Permission modes'], ['Reasoning effort', 'Effort levels']
    ] as const) {
      await prompt.getByRole('button', { name }).click()
      await expect(prompt.getByRole('group', { name: list })).toBeVisible()
      expect(await project.boundingBox()).toEqual(place)
    }
    expect(await inset()).toBe(before)
    await expect.poll(truncated).toEqual(['A model with a very long display name', 'Full access without asking first'])

    await prompt.getByRole('textbox').fill('Hello')
    await prompt.getByRole('textbox').press('Enter')
    const log = page.getByRole('log')
    await expect(log.locator('.response p')).toHaveCount(40)
    expect(await log.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
    const [messages, composer] = await Promise.all([
      log.locator('.messages').boundingBox(), prompt.locator('.composer').boundingBox()
    ])
    expect(Math.abs(messages!.x - composer!.x)).toBeLessThan(1)
    expect(await project.boundingBox()).toEqual(place)
  } finally {
    await app.close()
  }
})

test('the thread, question picker and composer resize together without losing answers', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1180, 750)
      const installed = { source: 'installed' }
      ipcMain.removeHandler('workspace')
      ipcMain.handle('workspace', () => ({
        projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform,
        launchers: { codex: installed, claude: installed, antigravity: installed }
      }))
      for (const name of ['session:preload', 'session:configure']) {
        ipcMain.removeHandler(name)
        ipcMain.handle(name, () => ({}))
      }
      ipcMain.removeHandler('session:prompt')
      ipcMain.handle('session:prompt', ({ sender }, { id }: Prompt) => new Promise(resolve => {
        sender.send('session:update', id, { type: 'text', text: 'Choose a target.' })
        sender.send('session:update', id, {
          type: 'review', id: 'picker', review: {
            kind: 'form', message: 'The agent has 2 questions.', form: { fields: [
              { key: 'target', title: 'Which target?', type: 'array', required: true, options: [{ value: 'ui', title: 'Desktop' }] },
              { key: 'target_custom', title: 'Other', type: 'string', required: false },
              { key: 'lint', title: 'Run lint?', type: 'boolean', required: true }
            ] }
          }
        })
        ipcMain.removeHandler('session:answer')
        ipcMain.handle('session:answer', (_event, _session, _request, answer) => {
          sender.send('session:update', id, { type: 'text', text: JSON.stringify(answer) })
          resolve('completed')
        })
      }))
    })
    await page.reload()
    const prompt = page.getByRole('textbox', { name: 'Message' })
    await prompt.fill('Run tests')
    await prompt.press('Enter')
    const picker = page.getByRole('region', { name: 'Agent question' })
    await expect(picker).toBeVisible()
    const widths = () => page.locator('.messages, .question, .composer').evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().width))
    const wide = await widths()
    expect(wide).toHaveLength(3)
    expect(wide[0]).toBeGreaterThan(690)
    expect(Math.max(...wide) - Math.min(...wide)).toBeLessThan(1)
    const next = picker.getByRole('button', { name: 'Next' })
    await next.click()
    await expect(picker.getByRole('alert')).toContainText('Answer required')
    await picker.getByRole('checkbox').check()
    await picker.getByRole('textbox').fill('include lint')
    await next.click()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    await expect.poll(async () => (await widths())[0]).toBeLessThan(wide[0])
    const narrow = await widths()
    expect(Math.max(...narrow) - Math.min(...narrow)).toBeLessThan(1)
    await picker.getByRole('button', { name: 'Back' }).click()
    await expect(picker.getByRole('checkbox')).toBeChecked()
    await expect(picker.getByRole('textbox')).toHaveValue('include lint')
    await next.click()
    await picker.getByRole('radio', { name: 'Yes' }).check()
    await picker.getByRole('button', { name: 'Submit' }).click()
    await expect(page.getByRole('log')).toContainText('{"answers":{"target":["ui"],"target_custom":"include lint","lint":true}}')
  } finally {
    await app.close()
  }
})

test('agent settings diagnose missing dependencies and refresh CLI support without losing the draft', async ({}, info) => {
  const bin = info.outputPath('bin')
  const profile = info.outputPath('profile')
  mkdirSync(bin, { recursive: true })
  const app = await _electron.launch({
    args: ['.', '--user-data-dir=' + profile],
    env: { ...fixtureEnv(bin), CODEX_PATH: './private-path', CLAUDE_CODE_EXECUTABLE: process.execPath }
  })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    const message = page.getByRole('textbox', { name: 'Message' })
    await message.fill('Keep this draft')
    const setup = page.getByRole('button', { name: 'Open agent settings' })
    await setup.click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    const codex = settings.getByRole('region', { name: 'Codex' })
    const claude = settings.getByRole('region', { name: 'Claude Agent' })
    const agy = settings.getByRole('region', { name: 'Antigravity' })
    const check = settings.getByRole('button', { name: 'Check CLIs' })
    await expect(codex).toContainText('CODEX_PATH')
    await expect(codex).not.toContainText('private-path')
    await expect(codex.getByRole('button', { name: 'Check account' })).toHaveCount(0)
    await expect(claude).toContainText('Node.js missing')
    await claude.getByRole('button', { name: /^Claude Agent/ }).click()
    await expect(claude.getByRole('button', { name: 'Open terminal' })).toBeInViewport({ ratio: 1 })
    await expect(agy).toContainText('Not installed')
    await page.keyboard.press('Escape')
    const picker = page.getByRole('group', { name: 'Choose an agent' })
    await expect(picker.getByRole('button')).toHaveCount(2)
    await expect(picker.getByRole('button', { name: /^Antigravity/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
    await setup.click()
    await agy.getByRole('button', { name: /^Antigravity/ }).click()
    await expect(agy).toContainText('agy login')
    // Install a CLI after startup. It must run in the temporary profile, with fixed arguments.
    const executable = installAgy(bin)
    const script = join(profile, 'acp')
    writeFileSync(script, 'console.log("private CLI diagnostics")')
    await check.click()
    await expect(agy).toContainText('ACP unavailable')
    await expect(agy).not.toContainText('private CLI diagnostics')
    await expect(agy.getByRole('button', { name: 'Check account' })).toHaveCount(0)
    writeFileSync(script, 'setInterval(() => {}, 1000)')
    await check.click()
    await settings.getByRole('button', { name: 'Cancel check' }).click()
    await expect(check).toBeEnabled()
    await expect(agy).toContainText('ACP unavailable')
    writeFileSync(script, 'if (process.argv.slice(2).join(" ") === "--help") console.log("Usage: agy acp [flags]")')
    await check.click()
    await expect(agy).toContainText('ACP supported')
    await expect(agy.getByRole('button', { name: 'Check account' })).toBeEnabled()
    await expect(settings.getByRole('tab', { name: 'About' })).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Antigravity', exact: true }).click()
    await expect(message).toHaveValue('Keep this draft')
    await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
    // Windows keeps the file locked until the last check of it has exited.
    await expect(() => unlinkSync(executable)).toPass({ timeout: 5000 })
    await page.keyboard.press('Control+,')
    await settings.getByRole('tab', { name: 'Agents' }).click()
    await expect(agy).toContainText('ACP supported')
    await check.click()
    await expect(agy).toContainText('Not installed')
    await page.keyboard.press('Escape')
    // Removing the CLI drops it from the composer and leaves the draft with another agent.
    await expect(picker.getByRole('button', { name: /^Antigravity/ })).toHaveCount(0)
    await expect(message).toHaveValue('Keep this draft')
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
  } finally {
    await app.close()
  }
})

test('review edits and large writes in one thread while another stays usable', async ({}, info) => {
  const cwd = info.outputPath('example project')
  const bin = info.outputPath('bin')
  const profile = info.outputPath('profile')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(bin)
  mkdirSync(profile, { recursive: true })
  copyFileSync('tests/agent.mjs', join(cwd, 'acp'))
  copyFileSync('tests/agent.mjs', join(profile, 'acp'))
  const executable = installAgy(bin)
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + profile], env: fixtureEnv(bin) })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ BrowserWindow, dialog }, folder) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
      dialog.showMessageBox = async () => { throw new Error('Unexpected native dialog') }
    }, cwd)
    await expect(page.getByRole('combobox', { name: 'Project' })).toBeVisible()
    await page.keyboard.press('Control+o')
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(cwd)
    await page.getByRole('button', { name: 'Antigravity', exact: true }).click()
    const mode = page.getByRole('button', { name: 'Permission mode', exact: true })
    const modes = page.getByRole('group', { name: 'Permission modes' })
    await mode.click()
    await expect(mode).toHaveText('Auto review')
    await expect(modes).toContainText('Only ask about potentially unsafe actions')
    await modes.getByRole('button', { name: 'Read only' }).click()
    await expect(mode).toHaveText('Read only')
    const message = page.getByRole('textbox', { name: 'Message' })
    const log = page.getByRole('log')
    async function send(text: string) {
      await message.fill(text)
      await message.press('Enter')
    }
    await send('edit')
    const card = page.getByRole('region', { name: 'Permission requested' })
    await expect(card).toContainText('src/auth.ts')
    await expect(card).toContainText('return verify(token)')
    await expect(card).toContainText('return true')
    await expect(card.getByRole('button').first()).toHaveText('Deny')
    await expect(mode).toBeDisabled()
    await expect(mode).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Control+n')
    await expect(card).toBeHidden()
    await expect(page.getByRole('button', { name: /Needs review/ })).toBeVisible()
    await page.getByRole('button', { name: 'Antigravity', exact: true }).click()
    await send('second session')
    await expect(log).toContainText('Turn 1 received second session')
    await page.keyboard.press('Control+1')
    await expect(card).toContainText('return true')
    await card.getByRole('button', { name: 'Yes, grant these permissions for this turn' }).click()
    await expect(card).toBeHidden()
    await expect(log).toContainText('Permission choice turn')
    await log.getByText('Editing files', { exact: true }).click()
    await expect(log.getByText('Result received')).toBeVisible()
    await expect(log.getByText(/return verify/)).toBeVisible()

    await send('write')
    await expect(card).toContainText('last line of proposed write')
    await expect(card.getByRole('button', { name: 'Allow', exact: true })).toBeInViewport({ ratio: 1 })
    await card.getByRole('button', { name: 'Allow', exact: true }).click()
    await expect(log).toContainText('Permission choice yes')
    await send('blind')
    await expect(card).toContainText('no edit preview')
    await expect(card.getByRole('button')).toHaveCount(1)
    await card.getByRole('button', { name: 'Deny' }).click()
    await expect(log).toContainText('Permission choice no')
    await send('question')
    const form = page.getByRole('region', { name: 'Agent question' })
    await form.getByRole('checkbox', { name: 'Desktop tests' }).check()
    await form.getByRole('textbox', { name: 'Other' }).fill('also lint')
    await form.getByRole('button', { name: 'Submit' }).click()
    await expect(log).toContainText('Answered {"action":"accept","content":{"question_0":["desktop"],"question_0_custom":"also lint"}}')

    await send('activity')
    await expect(log).toContainText('Updated mode')
    await expect(mode).toHaveText('Auto review')
    await expect(page.getByText('0.0123 USD')).toBeHidden()
    await page.getByRole('button', { name: 'Session menu' }).click()
    await expect(page.getByText('0.0123 USD')).toBeVisible()
    await expect(page.getByText('Context 101 / 500')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(log.getByRole('region', { name: 'Plan' })).toContainText('Run checks')
    await expect(log.getByText(/Now the change/)).toBeInViewport()
    await log.getByText('Reasoning', { exact: true }).click()
    await expect(log.getByText('Considering options')).toBeVisible()
    await expect(log.locator('.response strong')).toHaveText('plan')
    await expect(log.locator('.response').filter({ hasText: /Let me plan this\./ })).not.toContainText('Now the change.')
    await expect(log.locator('img[src^="https:"]')).toHaveCount(0)
    await message.fill('/re')
    await page.getByRole('button', { name: '/review' }).click()
    await expect(message).toHaveValue('/review ')
    await send('exhausted')
    await expect(log).toContainText('Usage limit reached')
    expect(errors).toEqual([])
  } finally {
    await app.close()
    unlinkSync(executable)
  }
})

test('two-way ACP over stdio with a local agent', async ({}, info) => {
  const cwd = info.outputPath('example project')
  const bin = info.outputPath('bin')
  const profile = info.outputPath('profile')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(bin)
  mkdirSync(profile)
  // Run the fixture as "agy acp" from a project directory containing spaces.
  copyFileSync('tests/agent.mjs', join(cwd, 'acp'))
  // Account operations must run independently of the chosen project.
  copyFileSync('tests/agent.mjs', join(profile, 'acp'))
  writeFileSync(join(profile, 'login'), "process.exit(process.argv[2] === '--status' ? 1 : 2)")
  const executable = installAgy(bin)
  const env = fixtureEnv(bin)

  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + profile], env })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ dialog }, project) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] })
      dialog.showMessageBox = async () => { throw new Error('Unexpected native dialog') }
    }, cwd)
    const picker = page.getByRole('combobox', { name: 'Project' })
    await picker.click()
    await page.getByRole('option', { name: /^Open (another )?project…$/ }).click()
    await expect(picker).toHaveValue(cwd)
    await picker.selectOption({ index: 0 })
    await expect(picker).not.toHaveValue(cwd)
    await picker.selectOption(cwd)
    await expect(picker).toHaveValue(cwd)
    await app.evaluate(({ dialog }, outside) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [outside] })
    }, info.outputPath('outside.txt'))
    await page.getByRole('button', { name: 'Reference project files' }).click()
    await expect(page.getByRole('alert')).toContainText('Choose files inside the current project.')
    await expect(page.getByRole('textbox')).toHaveValue('')
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, join(cwd, 'acp'))
    await page.getByRole('button', { name: 'Reference project files' }).click()
    await expect(page.getByRole('textbox')).toHaveValue('@"acp" ')
    await page.getByRole('button', { name: 'Antigravity' }).click()
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByRole('tab', { name: 'Agents' }).click()
    const provider = page.getByRole('region', { name: 'Antigravity' })
    await expect(provider).toContainText('Installed CLI')
    await provider.getByRole('button', { name: /^Antigravity/ }).click()
    await provider.getByRole('button', { name: 'Check account' }).click()
    await expect(provider).toContainText('Setup needed')
    await provider.getByRole('button', { name: 'Sign in with Google' }).click()
    await expect(provider).toContainText('Signed in')
    await page.keyboard.press('Escape')
    const models = page.getByRole('group', { name: 'Available models' })
    await page.getByRole('button', { name: /Antigravity model/ }).click()
    await expect(models.getByRole('button')).toHaveText(['Gemini 3 Pro', 'Gemini 3 Flash'])
    await page.getByRole('button', { name: 'Codex', exact: true }).click()
    await expect(models).toBeHidden()
    await expect(page.getByText('Gemini 3 Pro')).toHaveCount(0)
    await expect(page.getByRole('textbox')).toHaveValue('@"acp" ')
    await page.getByRole('button', { name: 'Antigravity' }).click()
    await page.getByRole('button', { name: /Antigravity model/ }).click()
    await expect(models.getByText('Gemini 3 Pro')).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await expect(models).toBeHidden()
    await page.getByRole('button', { name: /Antigravity model/ }).click()
    await expect(models).toBeVisible()
    await picker.click()
    await expect(models).toBeHidden()
    await expect(page.getByRole('option', { name: 'Open another project…' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker).toHaveValue(cwd)
    await page.getByRole('button', { name: /Antigravity model/ }).click()
    await models.getByText('Gemini 3 Flash').click()
    await expect(models).toBeHidden()
    await page.getByRole('button', { name: 'Reasoning effort' }).click()
    await page.getByRole('button', { name: 'Low', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Reasoning effort' })).toHaveText('Low')
    const message = page.getByRole('textbox')
    const log = page.getByRole('log')
    await message.fill('first prompt')
    await message.press('Enter')
    await expect(log).toContainText('Turn 1 received first prompt using flash/low')
    await expect(page.locator('img.sky')).toHaveCount(0)
    await expect(log.getByText('Checking files')).toHaveCount(1)
    // A failed compatibility check applies to new sessions. Keep this ACP connection usable.
    writeFileSync(join(profile, 'acp'), 'process.exit(1)')
    await page.keyboard.press('Control+,')
    await page.getByRole('tab', { name: 'Agents' }).click()
    await page.getByRole('button', { name: 'Check CLIs' }).click()
    await expect(provider).toContainText('ACP unavailable')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /Antigravity model/ }).click()
    await expect(models.getByText('Gemini 3 Flash')).toHaveAttribute('aria-pressed', 'true')
    await models.getByText('Gemini 3 Pro').click()
    await expect(models).toBeHidden()
    await message.fill('permission')
    await message.press('Enter')
    await page.getByRole('button', { name: 'Deny', exact: true }).click()
    await expect(log).toContainText('Permission choice no')
    await message.fill('wait')
    await message.press('Enter')
    await expect(log).toContainText('Waiting for cancellation')
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(log).toContainText('Stopped')
    await page.keyboard.press('Control+n')
    await page.keyboard.press('Control+k')
    await page.getByRole('searchbox').fill('permission')
    await page.getByRole('dialog').getByText('first prompt').click()
    await message.fill('follow up')
    await message.press('Enter')
    await expect(log).toContainText('Turn 4 received follow up using pro/low')
    await page.getByRole('button', { name: 'New session', exact: true }).click()
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    await page.getByRole('dialog').getByText('first prompt').click()
    await expect(log).toContainText('Turn 4 received follow up using pro/low')
    await page.getByRole('button', { name: 'Close session', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Close session' }).click()
    await expect(log).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'What shall we build?' })).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await app.close()
    unlinkSync(executable)
  }
})
