import { _electron, expect, test, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import type { Nimbus } from '../src/shared/bridge'
import { History } from '../src/main/history'
import { transcript } from '../src/renderer/src/transcript'
import { acceptTitle, editPoint, parseTags, titleFrom, type Thread } from '../src/renderer/src/workspace'

type Bridge = { nimbus: Nimbus }

function setup(info: TestInfo, extra: Record<string, string> = {}) {
  const [cwd, other, bin, profile, store] = ['atlas', 'borealis', 'bin', 'profile', 'store'].map(name => info.outputPath(name))
  for (const dir of [cwd, other, bin, profile, store]) mkdirSync(dir, { recursive: true })
  // The agent is started with "acp", which Node resolves against the folder it runs in.
  for (const dir of [cwd, other, profile]) copyFileSync('tests/history-agent.mjs', join(dir, 'acp'))
  const executable = join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy')
  if (process.platform === 'win32') copyFileSync(process.execPath, executable)
  else symlinkSync(process.execPath, executable)
  const callsFile = info.outputPath('calls.log')
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(PATH|CODEX_PATH|CLAUDE_CODE_EXECUTABLE)$/i.test(key)) env[key] = value
  }
  Object.assign(env, { PATH: bin, CALLS: callsFile, STORE: store, ...extra })
  let app: ElectronApplication | undefined
  return {
    cwd, other, profile, store,
    calls: () => existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split('\n') : [],
    saved: () => existsSync(join(profile, 'history', 'threads')) ? readdirSync(join(profile, 'history', 'threads')) : [],
    async open(more: Record<string, string> = {}) {
      app = await _electron.launch({ args: ['.', '--user-data-dir=' + profile], env: { ...env, ...more } })
      const page = await app.firstWindow()
      await expect(page.getByRole('heading', { name: 'What shall we build?' })).toBeVisible()
      return { app, page }
    },
    async close() {
      await app?.close()
      app = undefined
    },
    async end() {
      await app?.close()
      // Windows keeps the file locked until the agent has exited.
      await expect.poll(() => {
        try { unlinkSync(executable); return true } catch { return !existsSync(executable) }
      }).toBe(true)
    }
  }
}

async function openProject(app: ElectronApplication, page: Page, folder: string) {
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, folder)
  await page.keyboard.press('Control+o')
  await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(folder)
}

const message = (page: Page) => page.getByRole('textbox', { name: 'Message', exact: true })
const log = (page: Page) => page.getByRole('log')
const rail = (page: Page) => page.getByRole('navigation', { name: 'Workspace' })

async function send(page: Page, text: string) {
  await message(page).fill(text)
  await message(page).press('Enter')
  await expect(log(page)).toContainText(text)
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
}

async function menu(page: Page, name: string) {
  await page.getByRole('button', { name: 'Session menu' }).click()
  await page.getByRole('toolbar', { name: 'Session actions' }).getByRole('button', { name }).click()
}

test('threads, drafts, names, pins, tags and archives survive a restart, and the agent carries on', async ({}, info) => {
  const fixture = setup(info)
  try {
    let { app, page } = await fixture.open()
    await openProject(app, page, fixture.cwd)
    await send(page, 'first question')
    await expect(log(page)).toContainText('I remember: first question')
    await page.getByRole('button', { name: 'Permission mode' }).click()
    await page.getByRole('button', { name: 'Auto', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Permission mode' })).toHaveText('Auto')
    await page.keyboard.press('F2')
    await page.getByRole('textbox', { name: 'Session name' }).fill('My named thread')
    await page.keyboard.press('Enter')
    await expect.poll(fixture.calls).toContain('title My named thread')
    await menu(page, 'Pin session')
    await menu(page, 'Edit tags…')
    await page.getByRole('searchbox', { name: 'Add a tag' }).fill('#backend, urgent')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('list', { name: 'Tags' }).getByRole('listitem')).toHaveText(['backend', 'urgent'])
    await page.keyboard.press('Escape')
    await message(page).fill('unsent follow-up')

    await page.keyboard.press('Control+n')
    await send(page, 'to be archived')
    await page.keyboard.press('Control+Shift+A')
    await message(page).fill('unsent first prompt')
    // Closing right away must not lose what was typed last.
    await fixture.close()

    ;({ app, page } = await fixture.open())
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(fixture.cwd)
    await expect(message(page)).toHaveValue('unsent first prompt')
    const thread = rail(page).getByRole('button', { name: 'My named thread · atlas · Pinned', exact: true })
    await expect(thread).toBeVisible()
    await expect(rail(page).locator('button.thread')).toHaveCount(1)
    await page.keyboard.press('Control+k')
    const dialog = page.getByRole('dialog', { name: 'Threads' })
    await expect(dialog.getByText('Archived (1)')).toBeVisible()
    await dialog.getByRole('group', { name: 'Filter by tag' }).getByRole('button', { name: 'backend' }).click()
    await expect(dialog.locator('.row')).toHaveCount(1)
    await expect(dialog.locator('.row')).toContainText('My named thread')
    await page.keyboard.press('Escape')

    await thread.click()
    await expect(log(page)).toContainText('I remember: first question')
    await expect(message(page)).toHaveValue('unsent follow-up')
    // The agent started in its own default. The person's choice comes back before anything is sent.
    await expect(page.getByRole('button', { name: 'Permission mode' })).toHaveText('Auto')
    await send(page, 'second question')
    await expect(log(page)).toContainText('I remember: first question > second question')
    // Agents start ahead of time in more than one folder, so which one is first varies.
    expect(fixture.calls().filter(call => /^(resume|prompt)/.test(call)).map(call => call.replace(/agent-\d+/, 'agent'))).toEqual([
      'prompt ask first question', 'prompt ask to be archived', 'resume agent', 'prompt auto second question'
    ])

    // Closing a thread deletes the saved copy too.
    expect(fixture.saved()).toHaveLength(2)
    await page.getByRole('button', { name: 'Close session', exact: true }).click()
    await page.getByRole('dialog', { name: 'Close session' }).getByRole('button', { name: 'Close session' }).click()
    await expect.poll(fixture.saved).toHaveLength(1)
  } finally {
    await fixture.end()
  }
})

test('a turn cut short by closing says so, and an agent that can’t resume is told what was said', async ({}, info) => {
  const fixture = setup(info, { FORGETFUL: '1' })
  try {
    let { app, page } = await fixture.open()
    await openProject(app, page, fixture.cwd)
    await send(page, 'remember the number 42')
    await message(page).fill('hang')
    await message(page).press('Enter')
    await expect(log(page)).toContainText('Partial answer')
    await fixture.close()

    ;({ app, page } = await fixture.open())
    await rail(page).getByRole('button', { name: /remember the number 42/ }).click()
    await expect(log(page)).toContainText('Partial answer')
    await expect(log(page)).toContainText('Nimbus closed before this turn finished.')
    await expect(page.getByText('Antigravity will see: Recent messages')).toBeVisible()
    await send(page, 'what was it?')
    await expect(log(page)).toContainText('Antigravity started a new session · Recent messages')
    await expect(log(page)).toContainText('I remember: what was it? with context true')
  } finally {
    await fixture.end()
  }
})

test('attachments and queued messages survive a restart, and nothing is sent until the queue resumes', async ({}, info) => {
  const fixture = setup(info)
  const paste = (page: Page, text: string) => page.evaluate(`{
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', ${JSON.stringify(text)})
    document.querySelector('textarea[aria-label="Message"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  }`)
  const attached = (page: Page, name: string) => page.getByRole('button', { name: 'Preview ' + name })
  const sent = () => fixture.calls().filter(call => call.startsWith('prompt'))
  try {
    let { app, page } = await fixture.open()
    await openProject(app, page, fixture.cwd)
    await paste(page, 'long log\n' + 'line\n'.repeat(30))
    await expect(attached(page, 'long log')).toBeVisible()
    await send(page, 'read this')
    await expect(log(page)).toContainText('I remember: read this with context')
    await message(page).fill('hang')
    await message(page).press('Enter')
    await expect(log(page)).toContainText('Partial answer')
    await message(page).fill('sent later')
    await message(page).press('Enter')
    await expect(page.getByRole('group', { name: 'Queued messages' })).toContainText('sent later')
    await page.keyboard.press('Control+n')
    await paste(page, 'unsent log\n' + 'line\n'.repeat(30))
    await expect(attached(page, 'unsent log')).toBeVisible()
    await fixture.close()

    ;({ app, page } = await fixture.open())
    await expect(attached(page, 'unsent log')).toBeVisible()
    await rail(page).getByRole('button', { name: /read this/ }).click()
    await expect(log(page).getByRole('button', { name: 'Preview long log' })).toBeVisible()
    await expect(page.getByText('Queue paused')).toBeVisible()
    expect(sent()).toHaveLength(2)
    await page.getByRole('button', { name: 'Resume' }).click()
    await expect(log(page)).toContainText('I remember: read this > sent later')

    // Editing the text keeps what was attached to it.
    await log(page).getByText('read this', { exact: true }).hover()
    await log(page).getByRole('button', { name: 'Edit message' }).first().click()
    await log(page).getByRole('textbox', { name: 'Edit message' }).fill('read it again')
    await log(page).getByRole('button', { name: 'Resend' }).click()
    await expect(log(page)).toContainText('I remember: read it again with context')
    await expect(log(page).getByRole('button', { name: 'Preview long log' })).toBeVisible()
    await expect(log(page)).not.toContainText('sent later')
  } finally {
    await fixture.end()
  }
})

test('a changed permission mode is saved by itself, and losing it holds the next message', async ({}, info) => {
  const fixture = setup(info)
  const savedModes = () => fixture.saved().filter(name => name.endsWith('.json')).flatMap(name =>
    Object.values(JSON.parse(readFileSync(join(fixture.profile, 'history', 'threads', name), 'utf8')).sessions as Record<string, { choices: { mode?: string } }>)
      .map(session => session.choices.mode))
  try {
    let { app, page } = await fixture.open()
    await openProject(app, page, fixture.cwd)
    await send(page, 'first question')
    await expect.poll(savedModes).toEqual(['ask'])
    // Long enough for every change from the turn itself to be saved.
    await page.waitForTimeout(2500)
    await page.getByRole('button', { name: 'Permission mode' }).click()
    await page.getByRole('button', { name: 'Auto', exact: true }).click()
    await expect.poll(savedModes).toEqual(['auto'])
    await fixture.close()

    for (const MODES of ['ask', 'none']) {
      ;({ app, page } = await fixture.open({ MODES }))
      const resumes = fixture.calls().filter(call => call.startsWith('resume')).length
      await rail(page).getByRole('button', { name: /first question · atlas/ }).click()
      // The agent is running again before anything is sent.
      await expect.poll(() => fixture.calls().filter(call => call.startsWith('resume')).length).toBe(resumes + 1)
      await page.waitForTimeout(500)
      await message(page).fill('held ' + MODES)
      await message(page).press('Enter')
      await expect(page.getByText('Permission mode changed on resume.').last()).toBeVisible()
      await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible()
      expect(fixture.calls().filter(call => call.includes('held'))).toEqual([])
      if (MODES === 'none') {
        await send(page, 'sent knowingly')
        await expect(log(page)).toContainText('I remember: first question > sent knowingly')
      } else {
        // Put the choice back for the next round.
        await fixture.close()
        for (const name of fixture.saved()) {
          const file = join(fixture.profile, 'history', 'threads', name)
          writeFileSync(file, readFileSync(file, 'utf8').replaceAll('"mode":"ask"', '"mode":"auto"'))
        }
      }
    }
  } finally {
    await fixture.end()
  }
})

test('removing a folder and opening it again tells an agent that can’t resume what was said', async ({}, info) => {
  const fixture = setup(info, { FORGETFUL: '1' })
  try {
    const { app, page } = await fixture.open()
    await openProject(app, page, fixture.cwd)
    await send(page, 'remember the number 42')
    await page.keyboard.press('Control+,')
    await page.getByRole('list', { name: 'Trusted folders' }).getByRole('button', { name: 'Remove atlas' }).click()
    await expect(page.getByRole('list', { name: 'Trusted folders' })).not.toContainText('atlas')
    await page.keyboard.press('Escape')
    await openProject(app, page, fixture.cwd)
    await rail(page).getByRole('button', { name: /remember the number 42/ }).click()
    await send(page, 'what was it?')
    await expect(log(page)).toContainText('I remember: what was it? with context true')
  } finally {
    await fixture.end()
  }
})

test('editing a message makes the agent forget what came after it, even after a restart', async ({}, info) => {
  const fixture = setup(info)
  try {
    let { app, page } = await fixture.open()
    await openProject(app, page, fixture.cwd)
    await send(page, 'one')
    await send(page, 'two')
    await send(page, 'three')
    await expect(log(page)).toContainText('I remember: one > two > three')

    const edit = async (from: string, to: string) => {
      const prompt = page.locator('.prompt').filter({ has: page.getByText(from, { exact: true }) })
      await prompt.hover()
      await prompt.getByRole('button', { name: 'Edit message' }).click()
      const box = page.getByRole('textbox', { name: 'Edit message' })
      await expect(box).toHaveValue(from)
      await expect(page.getByText('File changes stay.')).toBeVisible()
      await box.fill(to)
      await box.press('Enter')
    }
    // Esc leaves the conversation alone.
    await page.locator('.prompt').first().hover()
    await page.getByRole('button', { name: 'Edit message' }).first().click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('textbox', { name: 'Edit message' })).toHaveCount(0)

    await message(page).fill('a draft to keep')
    await edit('two', 'TWO')
    await expect(log(page)).toContainText('I remember: one > TWO')
    await expect(log(page)).not.toContainText('three')
    await expect(page.locator('.user')).toHaveText(['one', 'TWO'])
    await expect(message(page)).toHaveValue('a draft to keep')
    const original = fixture.calls().map(call => /^fork (agent-\d+) after-0$/.exec(call)?.[1]).find(Boolean)
    expect(original).toBeTruthy()
    await fixture.close()

    ;({ app, page } = await fixture.open())
    await rail(page).getByRole('button', { name: /one · atlas/ }).click()
    await message(page).fill('')
    await send(page, 'four')
    await expect(log(page)).toContainText('I remember: one > TWO > four')
    // The first message has nothing before it, so the agent simply starts over.
    await edit('one', 'ONE')
    await expect(log(page)).toContainText('I remember: ONE')
    await expect(page.locator('.user')).toHaveText(['ONE'])
    // What the agent had is still in its own history.
    expect(JSON.parse(readFileSync(join(fixture.store, original + '.json'), 'utf8')).turns).toHaveLength(3)
  } finally {
    await fixture.end()
  }
})

test('past session search keeps keyboard selection visible across pages and opens the filtered session', async ({}, info) => {
  const fixture = setup(info)
  for (let i = 0; i < 62; i++) {
    const id = 'past-' + i
    writeFileSync(join(fixture.store, id + '.json'), JSON.stringify({
      id, cwd: fixture.cwd, title: 'Session ' + i, updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, 62 - i)).toISOString(),
      turns: [{ prompt: 'Question ' + i, reply: 'Answer ' + i }]
    }))
  }
  try {
    const { app, page } = await fixture.open()
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    await openProject(app, page, fixture.cwd)
    await page.keyboard.press('Control+k')
    await page.getByRole('button', { name: 'Open a past session…' }).click()
    const dialog = page.getByRole('dialog', { name: 'Past sessions' })
    const search = dialog.getByRole('searchbox')
    const selected = dialog.locator('.highlighted')
    await expect(search).toBeFocused()
    await expect(dialog.getByText('Show more (2)')).toBeVisible()
    await search.press('ArrowUp')
    await expect(selected).toContainText('Session 59')
    await expect(selected).toBeInViewport({ ratio: 1 })
    await expect(search).toBeInViewport({ ratio: 1 })
    await search.press('ArrowDown')
    await expect(selected).toContainText('Session 60')
    await expect(selected).toBeInViewport({ ratio: 1 })
    await search.fill('unmatched')
    await search.press('Enter')
    await expect(dialog).toContainText('No matching sessions.')
    await search.fill('session 6')
    await expect(selected).toContainText('Session 6')
    await search.press('ArrowDown')
    await expect(selected).toContainText('Session 60')
    await expect(search).toHaveAttribute('aria-activedescendant', (await selected.getAttribute('id'))!)
    await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await search.press('Shift+Enter')
    await expect(search).toBeFocused()
    await search.press('Enter')
    await expect(log(page)).toContainText('Answer 60')
    expect(fixture.calls().filter(call => call.startsWith('load past-'))).toEqual(['load past-60'])
  } finally {
    await fixture.end()
  }
})

test('past sessions open with their history, once, and ask before trusting a new folder', async ({}, info) => {
  const fixture = setup(info)
  const past = (id: string, cwd: string, prompts: string[], title = '') => writeFileSync(join(fixture.store, id + '.json'), JSON.stringify({
    id, cwd, title, updatedAt: '2026-01-02T03:04:05Z', turns: prompts.map(prompt => ({ prompt, reply: 'Answer to ' + prompt }))
  }))
  past('past-a', fixture.cwd, ['alpha', 'beta'], 'Fix the login page')
  past('past-b', fixture.other, ['gamma'], 'Somewhere else')
  try {
    const { app, page } = await fixture.open()
    await openProject(app, page, fixture.cwd)
    const list = async () => {
      await page.keyboard.press('Control+k')
      await page.getByRole('button', { name: 'Open a past session…' }).click()
      return page.getByRole('dialog', { name: 'Past sessions' })
    }
    let dialog = await list()
    await expect(dialog.getByRole('button', { name: /Fix the login page/ })).toBeVisible()
    await expect(dialog.getByRole('button', { name: /Somewhere else/ })).toHaveCount(0)
    await dialog.getByRole('button', { name: /Fix the login page/ }).click()
    await expect(page.locator('.user')).toHaveText(['alpha', 'beta'])
    await expect(log(page)).toContainText('Answer to beta')
    await expect(log(page)).not.toContainText('private context')
    await expect(page.locator('.session-bar')).toContainText('Fix the login page')
    await send(page, 'delta')
    await expect(log(page)).toContainText('I remember: alpha > beta > delta')

    dialog = await list()
    await expect(dialog.getByRole('button', { name: /Fix the login page/ })).toContainText('In Nimbus')
    await dialog.getByRole('button', { name: /Fix the login page/ }).click()
    await expect(rail(page).locator('button.thread')).toHaveCount(1)

    await app.evaluate(({ dialog }) => {
      Object.assign(globalThis, { asked: [] as string[], answer: 1 })
      dialog.showMessageBox = (async (_window: unknown, options: Electron.MessageBoxOptions) => {
        const state = globalThis as unknown as { asked: string[]; answer: number }
        state.asked.push(options.detail!)
        return { response: state.answer, checkboxChecked: false }
      }) as typeof dialog.showMessageBox
    })
    dialog = await list()
    await dialog.getByRole('checkbox', { name: 'Show sessions from every folder' }).check()
    await dialog.getByRole('button', { name: /Somewhere else/ }).click()
    // Declining leaves the folder closed and starts nothing.
    await expect.poll(() => app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked.length)).toBe(1)
    expect(fixture.calls()).not.toContain('load past-b')
    await app.evaluate(() => { Object.assign(globalThis, { answer: 0 }) })
    await dialog.getByRole('button', { name: /Somewhere else/ }).click()
    await expect(page.locator('.user')).toHaveText(['gamma'])
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(fixture.other)

    // A message from before the import can be edited too.
    await rail(page).getByRole('button', { name: /Fix the login page/ }).click()
    const prompt = page.locator('.prompt').filter({ has: page.getByText('beta', { exact: true }) })
    await prompt.hover()
    await prompt.getByRole('button', { name: 'Edit message' }).click()
    await page.getByRole('textbox', { name: 'Edit message' }).fill('BETA')
    await page.keyboard.press('Enter')
    await expect(log(page)).toContainText('I remember: alpha > BETA')
    expect(fixture.calls()).toContain('fork past-a before-1')
  } finally {
    await fixture.end()
  }
})

test('find steps through matches in the open conversation without stopping the agent', async ({}, info) => {
  const fixture = setup(info)
  try {
    const { app, page } = await fixture.open()
    await openProject(app, page, fixture.cwd)
    await send(page, 'find the **needle** here')
    await send(page, 'another Needle')
    await expect(log(page)).toContainText('I remember: find the needle here > another Needle')
    await page.keyboard.press('Control+f')
    const find = page.getByRole('search', { name: 'Find in conversation' })
    const box = find.getByRole('textbox')
    await expect(box).toBeFocused()
    await box.fill('needle')
    // Two prompts, and two replies that repeat them.
    await expect(find.getByRole('status')).toHaveText('5 of 5')
    await box.press('Enter')
    await expect(find.getByRole('status')).toHaveText('1 of 5')
    await box.press('Shift+Enter')
    await expect(find.getByRole('status')).toHaveText('5 of 5')
    // Formatting inside a phrase doesn't hide it.
    await box.fill('the needle here')
    await expect(find.getByRole('status')).toHaveText('2 of 2')
    await box.fill('nothing like this')
    await expect(find.getByRole('status')).toHaveText('No matches')
    await box.fill('partial')
    await message(page).fill('hang')
    await message(page).press('Enter')
    await expect(find.getByRole('status')).toHaveText('1 of 1')
    await box.press('Escape')
    await expect(find).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  } finally {
    await fixture.end()
  }
})

test('the window, recent folders and worktrees come back, and a removed folder stays closed', async ({}, info) => {
  const [gitPath] = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).trim().split(/\r?\n/)
  const fixture = setup(info, { PATH: info.outputPath('bin') + delimiter + dirname(gitPath) })
  const git = (...args: string[]) => execFileSync('git', ['-C', fixture.cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args])
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'start')
  try {
    let { app, page } = await fixture.open()
    await openProject(app, page, fixture.cwd)
    await openProject(app, page, fixture.other)
    const worktree = await page.evaluate(cwd => (globalThis as unknown as Bridge).nimbus.createWorktree(cwd, 'kept'), fixture.cwd)
    const set = await app.evaluate(({ BrowserWindow, screen }) => {
      const { x, y } = screen.getPrimaryDisplay().workArea
      const window = BrowserWindow.getAllWindows()[0]
      window.setBounds({ x: x + 40, y: y + 30, width: 900, height: 640 })
      return window.getNormalBounds()
    })
    await fixture.close()

    ;({ app, page } = await fixture.open())
    const bounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getNormalBounds())
    const reopened = await bounds()
    // Scaled displays round to whole pixels.
    for (const side of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(reopened[side] - set[side])).toBeLessThan(6)
    const picker = page.getByRole('combobox', { name: 'Project' })
    await expect(picker).toHaveValue(fixture.other)
    expect(await picker.locator('option').evaluateAll(options => options.map(option => (option as unknown as { value: string }).value).slice(0, 2)))
      .toEqual([fixture.other, fixture.cwd])
    expect(existsSync(worktree.path)).toBe(true)
    expect((await page.evaluate(path => (globalThis as unknown as Bridge).nimbus.diffWorktree(path), worktree.path)).changedFiles).toEqual([])
    await page.evaluate(path => (globalThis as unknown as Bridge).nimbus.discardWorktree(path), worktree.path)
    expect(existsSync(worktree.path)).toBe(false)

    await page.keyboard.press('Control+,')
    const folders = page.getByRole('list', { name: 'Trusted folders' })
    await folders.getByRole('button', { name: 'Remove borealis' }).click()
    await expect(folders).not.toContainText('borealis')
    await page.keyboard.press('Escape')
    await expect(picker).toHaveValue(fixture.cwd)
    const refused = await page.evaluate(project => (globalThis as unknown as Bridge).nimbus.configure({ id: crypto.randomUUID(), agent: 'antigravity', project })
      .then(() => '', (error: unknown) => String(error)), fixture.other)
    expect(refused).toContain('Open this project first')
    await fixture.close()

    // The rounding doesn't add up from one launch to the next.
    ;({ app, page } = await fixture.open())
    expect(await bounds()).toEqual(reopened)
    await fixture.close()

    // A screen that's gone, or a damaged file, can't leave the window out of reach.
    writeFileSync(join(fixture.profile, 'window.json'), '{"scale":100,"bounds":{"x":90000,"y":90000,"width":900,"height":640}}')
    ;({ app, page } = await fixture.open())
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds().x)).toBeLessThan(90000)
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(fixture.cwd)
  } finally {
    await fixture.end()
  }
})

test('a transcript exports to a file, and agent titles never replace the person’s', async ({}, info) => {
  const fixture = setup(info)
  const target = info.outputPath('out.md')
  try {
    const { app, page } = await fixture.open()
    await openProject(app, page, fixture.cwd)
    await send(page, 'please give this a title')
    await expect(page.locator('.session-bar')).toContainText('A title from the agent')
    await page.locator('.session-bar').getByText('A title from the agent').dblclick()
    await page.getByRole('textbox', { name: 'Session name' }).fill('Mine: a/b')
    await page.keyboard.press('Enter')
    await send(page, 'another title')
    await expect(page.locator('.session-bar')).toContainText('Mine: a/b')

    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = (async (_window: unknown, options: Electron.SaveDialogOptions) => {
        Object.assign(globalThis, { suggested: options.defaultPath })
        return { canceled: false, filePath: path }
      }) as typeof dialog.showSaveDialog
    }, target)
    await menu(page, 'Export transcript…')
    await expect.poll(() => existsSync(target)).toBe(true)
    expect(await app.evaluate(() => (globalThis as unknown as { suggested: string }).suggested)).toMatch(/[\\/]Mine a b\.md$/)
    const text = readFileSync(target, 'utf8')
    expect(text).toContain('# Mine: a/b')
    expect(text).toContain('## You\n\nplease give this a title\n\n## Antigravity\n\nI remember: please give this a title')
    // The project's name is enough. Its path says more about the computer than the conversation.
    expect(text).not.toContain(fixture.cwd)
    await menu(page, 'Copy transcript')
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText()).then(copied => copied.replace(/\r\n/g, '\n'))).toBe(text)
  } finally {
    await fixture.end()
  }
})

const thread = (messages: Partial<Thread['messages'][number]>[], fields: Partial<Thread> = {}): Thread => ({
  id: crypto.randomUUID(), agent: 'codex', draft: '', project: { name: 'atlas', path: 'atlas' }, title: 'Title', busy: false, closed: false,
  messages: messages.map((item, i) => ({ id: String(i), type: 'text', text: '', ...item }) as Thread['messages'][number]), ...fields
})

test('titles come from what was asked, and generated ones only replace guesses', () => {
  expect(titleFrom('Done task')).toBe('Done task')
  expect(titleFrom('Hey, can you please fix the login page?\nIt broke')).toBe('Fix the login page?')
  expect(titleFrom('\n## Update @"src/app/main.ts" and `README`')).toBe('Update main.ts and README')
  expect(titleFrom('```\nTypeError: x\n```\nWhat does this mean?')).toBe('TypeError: x')
  const long = titleFrom('Investigate why the nightly export job sometimes writes an empty file when two workers start together')
  expect(long.length).toBeLessThanOrEqual(72)
  expect(long).toMatch(/\w…$/)

  const item = thread([{ type: 'user', text: 'fix the login page please' }], { participants: ['codex', 'claude'] })
  for (const [agent, title] of [
    ['codex', 'fix the login…'], ['codex', 'Old title (fork)'], ['codex', '<handoff_context>'], ['claude', 'Reviewer’s title']
  ] as const) acceptTitle(item, agent, title)
  expect(item.title).toBe('Title')
  acceptTitle(item, 'codex', 'Login page fix')
  expect(item).toMatchObject({ title: 'Login page fix', titled: 'agent' })
  item.titled = 'user'
  acceptTitle(item, 'codex', 'Something else')
  expect(item.title).toBe('Login page fix')
  expect(parseTags('#API, api, two  words, ,')).toEqual(['API', 'two words'])
})

test('edits branch at the agent’s own history and never at another agent’s', () => {
  const cursor = (id: string) => ({ session: 's', id })
  const item = thread([
    { type: 'user', text: 'a', agent: 'codex' }, { messageId: 'm1', agent: 'codex', cursorAfter: cursor('after-a') },
    { type: 'user', text: 'b', agent: 'claude' }, { messageId: 'm2', agent: 'claude', cursorAfter: cursor('claude') },
    { type: 'user', text: 'c', agent: 'codex' }, { type: 'user', text: 'd', agent: 'codex' }
  ])
  expect(editPoint(item, '0')).toMatchObject({ first: true, cursor: undefined })
  expect(editPoint(item, '2')).toMatchObject({ first: true, agent: 'claude', cursor: undefined })
  expect(editPoint(item, '4')).toMatchObject({ first: false, cursor: cursor('after-a') })
  // Nothing marks the place after a prompt that got no reply.
  expect(editPoint(item, '5')).toMatchObject({ first: false, cursor: undefined })
  expect(editPoint(item, '1')).toBeUndefined()
})

test('transcripts leave out reasoning and tool output', () => {
  const text = transcript(thread([
    { type: 'user', text: 'Go' }, { type: 'thought', text: 'secret reasoning' },
    { type: 'tool', text: 'Read .env', output: 'TOKEN=1', tool: { toolCallId: 't', status: 'completed', rawOutput: 'TOKEN=1' } },
    { type: 'tool', text: 'pnpm test', tool: { toolCallId: 'u', status: 'failed' } },
    { type: 'plan', text: 'x', plan: { type: 'items', planId: '', entries: [{ content: 'Ship', status: 'completed', priority: 'low' }] } },
    { text: 'All done.' }
  ]), new Date('2026-01-02T12:00:00Z'))
  expect(text).toBe(`# Title

- **Project:** atlas
- **Agents:** Codex
- **Exported from Nimbus:** January 2, 2026

## You

Go

## Codex

- Read .env
- pnpm test (failed)

**Plan**

- [x] Ship

All done.
`)
})

test('a damaged thread is reported and kept, and late writes can’t undo newer ones', async ({}, info) => {
  const dir = info.outputPath('history')
  const history = new History(dir)
  const id = crypto.randomUUID()
  const data = (title: string) => JSON.stringify(thread([], { id, title }))
  const slow = history.save(id, {}, data('older'))
  history.saveNow(id, {}, data('newer'))
  await slow
  const other = crypto.randomUUID()
  writeFileSync(join(dir, 'threads', other + '.json'), '{"version":1,"thr')
  const loaded = new History(dir).load()
  expect(loaded.saved.map(file => file.thread.title)).toEqual(['newer'])
  expect(loaded.unreadable).toBe(1)
  expect(existsSync(join(dir, 'threads', other + '.json'))).toBe(true)
  const late = history.save(id, {}, data('deleted'))
  history.delete(id)
  await late
  expect(new History(dir).load().saved).toEqual([])
  expect(readdirSync(join(dir, 'threads')).filter(name => name.endsWith('.tmp'))).toEqual([])
})
