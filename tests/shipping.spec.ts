import { _electron, expect as baseExpect, test, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'

// Every step here starts Git, the GitHub CLI or an agent, which takes a while on a busy machine.
const expect = baseExpect.configure({ timeout: 15_000 })
test.describe.configure({ timeout: 120_000 })

type Step = { when: string; files?: Record<string, string | null>; reply?: string; hang?: boolean }

function setup(info: TestInfo, steps: Step[], hub: object = {}) {
  // On Windows, Git only finds everything it needs to push when it's started from the folder its installer puts on the PATH.
  const gitFolder = process.platform === 'win32' ? resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '../../../cmd')
    : dirname(execFileSync('which', ['git'], { encoding: 'utf8' }).trim())
  const [cwd, bin, profile, remote] = ['atlas', 'bin', 'profile', 'remote.git'].map(name => info.outputPath(name))
  for (const dir of [cwd, bin, profile]) mkdirSync(dir, { recursive: true })
  // The agent is started with "acp", which Node resolves against the folder it runs in.
  for (const dir of [cwd, profile]) copyFileSync('tests/editing-agent.mjs', join(dir, 'acp'))
  const executables = ['agy', 'gh'].map(name => join(bin, name + (process.platform === 'win32' ? '.exe' : '')))
  for (const path of executables) process.platform === 'win32' ? copyFileSync(process.execPath, path) : symlinkSync(process.execPath, path)
  const [script, prompts, state] = ['script.json', 'prompts.log', 'gh.json'].map(name => info.outputPath(name))
  const plan = (next: Step[]) => writeFileSync(script, JSON.stringify(next))
  plan(steps)
  writeFileSync(state, JSON.stringify(hub))
  const run = (dir: string, ...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  const git = (...args: string[]) => run(cwd, ...args)
  run(info.outputPath(), 'init', '-q', '--bare', '-b', 'main', remote)
  git('init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.autocrlf', 'false']]) git('config', key, value)
  writeFileSync(join(cwd, 'a.ts'), 'export const one = 1\n')
  git('add', '.')
  git('commit', '-qm', 'Start')
  git('remote', 'add', 'origin', remote.replaceAll('\\', '/'))
  git('push', '-qu', 'origin', 'main')
  git('remote', 'set-head', 'origin', 'main')
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(PATH|CODEX_PATH|CLAUDE_CODE_EXECUTABLE|NODE_OPTIONS)$/i.test(key)) env[key] = value
  }
  Object.assign(env, { PATH: bin + delimiter + gitFolder, SCRIPT: script, PROMPTS: prompts, GH_STATE: state })
  let app: ElectronApplication | undefined
  return {
    git, plan, cwd, profile,
    remote: (...args: string[]) => run(remote, ...args),
    folders: () => existsSync(join(profile, 'worktrees')) ? readdirSync(join(profile, 'worktrees')) : [],
    prompts: () => readFileSync(prompts, 'utf8').trim().split('\n').map(line => JSON.parse(line) as { mode: string; text: string }),
    change: (change: object) => writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf8')), ...change })),
    calls: () => existsSync(state + '.log') ? readFileSync(state + '.log', 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
    app: () => app!,
    async open() {
      app = await _electron.launch({ args: ['.', '--user-data-dir=' + profile], env })
      // Playwright drops this from the environment of an Electron app.
      await app.evaluate((_electron, path) => { process.env.NODE_OPTIONS = '--require ' + JSON.stringify(path) }, resolve('tests/fake-gh.cjs').replaceAll('\\', '/'))
      const page = await app.firstWindow()
      await expect(page.getByRole('heading', { name: 'What shall we build?' })).toBeVisible()
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, cwd)
      await page.keyboard.press('Control+o')
      await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(cwd)
      return page
    },
    async end() {
      await app?.close()
      // Windows keeps the files locked until everything has exited.
      for (const path of executables) await expect.poll(() => {
        try { unlinkSync(path); return true } catch { return !existsSync(path) }
      }).toBe(true)
    }
  }
}

const status = (page: Page) => page.getByRole('button', { name: /^Git: / })
const panel = (page: Page) => page.getByRole('complementary', { name: 'Git' })
const section = (page: Page, name: string) => panel(page).getByRole('region', { name, exact: true })
const log = (page: Page) => page.getByRole('log')

async function send(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Message' }).fill(text)
  await page.keyboard.press('Enter')
}

async function handOff(page: Page, goal: string, isolate = true) {
  // A reply can be there before its turn is over.
  await expect(log(page)).not.toContainText('is working…')
  await page.keyboard.press('Control+Shift+H')
  const handoff = page.getByRole('dialog', { name: 'Hand off' })
  await handoff.getByRole('textbox', { name: 'Next goal' }).fill(goal)
  if (isolate) {
    await handoff.getByText('Options').click()
    await handoff.getByRole('checkbox', { name: 'Isolate in Git worktree' }).check()
  }
  await handoff.getByRole('button', { name: 'Hand off & start' }).click()
}

const check = (name: string, conclusion: string, job: number) => ({
  __typename: 'CheckRun', id: name, name, status: 'COMPLETED', conclusion, startedAt: '2026-01-01T00:00:00Z', title: null,
  detailsUrl: `https://github.com/acme/atlas/actions/runs/5/job/${job}`, checkSuite: { workflowRun: { workflow: { name: 'CI' } } }
})
const checks = (...items: object[]) => ({ state: 'FAILURE', contexts: { totalCount: items.length, nodes: items } })
const issue = {
  number: 12, title: 'Export the number two', url: 'https://github.com/acme/atlas/issues/12', state: 'OPEN', body: 'We only have one.',
  assignees: { nodes: [{ login: 'octo' }] }
}
const thread = {
  id: 'T1', isResolved: false, isOutdated: false, path: 'a.ts', line: 2, originalLine: 2,
  comments: { nodes: [{
    id: 'C1', body: 'Please add **three** too.', createdAt: '2026-01-02T00:00:00Z', isMinimized: false, author: { login: 'maya' },
    url: 'https://github.com/acme/atlas/pull/7#r1', diffHunk: '@@ -1 +1,2 @@\n export const one = 1\n+export const two = 2'
  }] }
}

test('an issue goes from a worktree to a merged pull request, and the thread carries on in the project', async ({}, info) => {
  const two = 'export const one = 1\nexport const two = 2\n'
  const fixture = setup(info, [
    { when: 'Git commit', reply: '```json\n{"title": "Export two", "body": "Closes a gap."}\n```' },
    { when: 'pull request for the changes', reply: '```json\n{"title": "Export the number two", "body": "Adds two."}\n```' },
    { when: 'Work on this issue.', files: { 'a.ts': two }, reply: 'Added two.' }
  ], { issues: [issue], threads: [thread], checks: checks(check('Test', 'SUCCESS', 1), check('Lint', 'FAILURE', 2)), log: 'Lint\tRun lint\t2026-01-01T00:00:01.0Z Missing semicolon in a.ts\n' })
  try {
    const page = await fixture.open()
    await expect(status(page)).toHaveAccessibleName(/^Git: main, no changes/)
    await page.getByRole('button', { name: 'Start from an issue' }).click()
    const dialog = page.getByRole('dialog', { name: 'Start from an issue' })
    await dialog.getByRole('button', { name: /#12 Export the number two/ }).click()
    await expect(dialog.getByRole('textbox', { name: 'Branch' })).toHaveValue('12-export-the-number-two')
    await expect(dialog).toContainText('We only have one.')
    await page.screenshot({ path: info.outputPath('issue.png') })
    await dialog.getByRole('button', { name: /^Start with/ }).click()
    await expect(log(page)).toContainText('Added two.')
    expect(fixture.prompts().at(-1)!.text).toContain('This is the issue the user wants you to work on')
    expect(fixture.prompts().at(-1)!.text).toContain('We only have one.')
    await expect(status(page)).toHaveAccessibleName(/^Git: 12-export-the-number-two, 1 changed file/)
    expect(readFileSync(join(fixture.cwd, 'a.ts'), 'utf8')).toBe('export const one = 1\n')

    await page.keyboard.press('Control+Shift+G')
    const changes = section(page, 'Uncommitted changes')
    await changes.getByRole('button', { name: 'a.ts' }).click()
    await expect(page.getByRole('dialog', { name: 'a.ts' })).toContainText('+export const two = 2')
    await page.keyboard.press('Escape')
    await changes.getByRole('button', { name: 'Draft' }).click()
    await expect(changes.getByRole('textbox', { name: 'Commit message' })).toHaveValue('Export two\n\nCloses a gap.')
    expect(fixture.prompts().at(-1)).toMatchObject({ mode: 'plan' })
    await page.screenshot({ path: info.outputPath('changes.png') })
    await changes.getByRole('button', { name: 'Commit all' }).click()
    await expect(changes).toContainText('Nothing to commit.')
    await expect(status(page)).toHaveAccessibleName(/no changes, 1 to push/)

    const pull = section(page, 'Pull request')
    await pull.getByRole('button', { name: 'Create pull request' }).click()
    await expect(pull.getByRole('textbox', { name: 'Title' })).toHaveValue('Export two')
    await pull.getByRole('button', { name: 'Draft' }).click()
    await expect(pull.getByRole('textbox', { name: 'Description' })).toHaveValue('Adds two.\n\nCloses #12')
    await page.screenshot({ path: info.outputPath('pull.png') })
    await pull.getByRole('button', { name: 'Push and open' }).click()
    await expect(pull).toContainText('#7 into main')
    expect(fixture.calls().at(-1)).toMatchObject({ name: 'create', base: 'main', head: '12-export-the-number-two', title: 'Export the number two' })
    expect(fixture.remote('log', '-1', '--format=%s', '12-export-the-number-two')).toBe('Export two')
    await expect(status(page)).toHaveAccessibleName(/pull request #7, checks failed/)

    await section(page, 'Checks').getByRole('button', { name: 'Send CI / Lint to agent' }).click()
    await expect(log(page)).toContainText('The check “CI / Lint” failed.')
    await expect.poll(() => fixture.prompts().at(-1)!.text).toContain('Missing semicolon in a.ts')
    const review = section(page, 'Review')
    await page.screenshot({ path: info.outputPath('review.png') })
    await review.getByRole('group', { name: 'Comment on a.ts:2' }).getByRole('button', { name: 'Send to agent' }).click()
    await expect.poll(() => fixture.prompts().at(-1)!.text).toContain('maya: Please add **three** too.')
    await review.getByRole('button', { name: 'Reply' }).click()
    await review.getByRole('textbox', { name: 'Reply on a.ts:2' }).fill('Three comes later.')
    await page.keyboard.press('Enter')
    await expect(review).toContainText('Three comes later.')
    await review.getByRole('button', { name: 'Resolve' }).click()
    await expect(review).toContainText('1 resolved')
    expect(fixture.calls().slice(-2)).toMatchObject([{ name: 'addPullRequestReviewThreadReply', body: 'Three comes later.' }, { name: 'resolveReviewThread', thread: 'T1' }])

    const merge = section(page, 'Merge')
    await merge.getByRole('combobox', { name: 'How to merge' }).selectOption('squash')
    await merge.getByRole('button', { name: 'Merge' }).click()
    await expect(merge).toContainText('Merge #7 into main?')
    await page.screenshot({ path: info.outputPath('merge.png') })
    const [folder] = fixture.folders().filter(name => !name.includes('.'))
    expect(folder).toBeTruthy()
    await merge.getByRole('button', { name: 'Merge', exact: true }).click()
    await expect(page.getByText('Cleaned up after #7.')).toBeVisible({ timeout: 20_000 })
    await page.screenshot({ path: info.outputPath('clean.png') })
    expect(fixture.calls().at(-1)).toMatchObject({ name: 'merge', method: '--squash' })
    expect(fixture.folders()).toEqual([])
    expect(fixture.git('branch', '--list')).toBe('* main')
    expect(fixture.git('worktree', 'list').split('\n')).toHaveLength(1)
    expect(fixture.remote('branch', '--list')).toBe('* main')

    await expect(status(page)).toHaveAccessibleName(/^Git: main/)
    fixture.plan([{ when: 'and now', reply: 'Still here.' }])
    await send(page, 'and now')
    await expect(log(page)).toContainText('Still here.')
    // The new session was told what happened before.
    expect(fixture.prompts().at(-1)!.text).toContain('Added two.')
  } finally {
    await fixture.end()
  }
})

test('discarding a worktree asks about unfinished work, removes the folder and leaves a thread that works', async ({}, info) => {
  const fixture = setup(info, [{ when: 'try it', files: { 'a.ts': 'export const one = 1.0\n' }, reply: 'Tried it.' }])
  try {
    const page = await fixture.open()
    await send(page, 'hello')
    await expect(log(page)).toContainText('Done.')
    await handOff(page, 'try it')
    await expect(log(page)).toContainText('Tried it.')
    const bar = page.getByRole('region', { name: 'Isolated worktree' })
    await bar.getByRole('button', { name: 'Discard worktree' }).click()
    const dialog = page.getByRole('dialog', { name: 'Discard worktree' })
    await expect(dialog).toContainText('This deletes 1 file that isn’t committed.')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(fixture.folders().length).toBeGreaterThan(0)
    await bar.getByRole('button', { name: 'Discard worktree' }).click()
    await dialog.getByRole('button', { name: 'Discard worktree' }).click()
    await expect(bar).toBeHidden({ timeout: 20_000 })
    expect(fixture.folders()).toEqual([])
    expect(fixture.git('branch', '--list')).toBe('* main')
    await send(page, 'still there?')
    await expect(log(page).getByText('Done.')).toBeVisible()
    await expect(log(page)).not.toContainText('Session mismatch')
    expect(fixture.prompts().at(-1)!.text).toContain('Tried it.')
  } finally {
    await fixture.end()
  }
})

test('closing a thread warns before its worktree takes unmerged commits with it', async ({}, info) => {
  const fixture = setup(info, [{ when: 'try it', files: { 'a.ts': 'export const one = 1.0\n' }, reply: 'Tried it.' }])
  try {
    const page = await fixture.open()
    await page.evaluate(() => localStorage.setItem('confirm-idle-close', 'false'))
    await page.reload()
    await page.keyboard.press('Control+o')
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(fixture.cwd)
    await send(page, 'hello')
    await expect(log(page)).toContainText('Done.')
    await handOff(page, 'try it')
    await expect(log(page)).toContainText('Tried it.')
    await page.keyboard.press('Control+Shift+G')
    const changes = section(page, 'Uncommitted changes')
    await changes.getByRole('textbox', { name: 'Commit message' }).fill('Try')
    await changes.getByRole('button', { name: 'Commit all' }).click()
    await expect(changes).toContainText('Nothing to commit.')
    await page.getByRole('button', { name: 'Close session' }).click()
    const dialog = page.getByRole('dialog', { name: 'Close session' })
    await expect(dialog).toContainText('Its worktree goes too, with 1 commit that isn’t pushed or on another branch.')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(fixture.folders().length).toBeGreaterThan(0)

    // Pushed work is safe, so there's nothing to ask.
    await panel(page).getByRole('button', { name: 'Push' }).click()
    await expect(status(page)).not.toHaveAccessibleName(/to push/)
    await page.getByRole('button', { name: 'Close session' }).click()
    await expect(page.getByRole('region', { name: 'Isolated worktree' })).toBeHidden()
    await expect.poll(fixture.folders, { timeout: 20_000 }).toEqual([])
  } finally {
    await fixture.end()
  }
})

test('copying a long branch name by keyboard leaves partial staging and the commit draft intact', async ({}, info) => {
  const fixture = setup(info, [])
  try {
    const branch = 'feature/handle-cache-expiry-across-the-entire-workspace'
    fixture.git('switch', '-qc', branch)
    writeFileSync(join(fixture.cwd, 'a.ts'), 'export const one = 1.0\n')
    fixture.git('add', 'a.ts')
    writeFileSync(join(fixture.cwd, 'a.ts'), 'export const one = 1.00\n')
    const index = fixture.git('diff', '--cached')
    const page = await fixture.open()
    await fixture.app().evaluate(({ ipcMain, BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      ipcMain.removeHandler('app:copy')
      ipcMain.handle('app:copy', (_event, text: string) => {
        if ('copied' in globalThis) throw new Error('Clipboard unavailable')
        Object.assign(globalThis, { copied: text })
      })
    })
    await page.keyboard.press('Control+Shift+G')
    const message = panel(page).getByRole('textbox', { name: 'Commit message' })
    await message.fill('Keep this draft')
    const copy = panel(page).getByRole('button', { name: 'Copy branch name' })
    await copy.press('Enter')
    await expect(panel(page).getByRole('status').filter({ hasText: 'Branch name copied' })).toBeVisible()
    expect(await fixture.app().evaluate(() => (globalThis as unknown as { copied: string }).copied)).toBe(branch)
    await expect(copy).toBeFocused()
    await copy.press('Space')
    await expect(panel(page).getByRole('status').filter({ hasText: 'Couldn’t copy branch name' })).toBeVisible()
    await expect(message).toHaveValue('Keep this draft')
    await expect(panel(page).getByRole('checkbox', { name: 'Stage a.ts' })).toBeChecked({ indeterminate: true })
    expect(fixture.git('diff', '--cached')).toBe(index)
  } finally {
    await fixture.end()
  }
})

test('revealing long lists of checks and open threads preserves unsent replies', async ({}, info) => {
  const fixture = setup(info, [], {
    checks: checks(...Array.from({ length: 6 }, (_, i) => check(`Suite ${i}`, 'FAILURE', i + 1)),
      { ...check('Package', '', 7), status: 'IN_PROGRESS' }),
    threads: Array.from({ length: 4 }, (_, i) => ({ ...thread, id: `T${i}`, line: i + 1, isResolved: i === 3 }))
  })
  try {
    fixture.git('switch', '-qc', 'feature')
    fixture.git('commit', '-qm', 'Test change', '--allow-empty')
    const page = await fixture.open()
    await page.keyboard.press('Control+Shift+G')
    const pull = section(page, 'Pull request')
    await pull.getByRole('button', { name: 'Create pull request' }).click()
    await pull.getByRole('button', { name: 'Push and open' }).click()
    await expect(pull).toContainText('#7 into main')
    const runs = section(page, 'Checks')
    await expect(runs).toContainText('6 failed')
    await expect(runs).toContainText('1 running')
    const last = runs.getByRole('button', { name: 'Send CI / Suite 5 to agent' })
    await expect(last).toBeHidden()
    await runs.getByRole('button', { name: 'Show all 7 checks' }).press('Enter')
    await expect(last).toBeVisible()
    await runs.getByRole('button', { name: 'Show fewer checks' }).press('Space')
    await expect(last).toBeHidden()
    const review = section(page, 'Review')
    await expect(review).toContainText('1 resolved')
    const third = review.getByRole('group', { name: 'Comment on a.ts:3' })
    await expect(third).toBeHidden()
    const show = review.getByRole('button', { name: 'Show all 3 open threads' })
    await show.press('Enter')
    await third.getByRole('button', { name: 'Reply' }).click()
    const reply = third.getByRole('textbox')
    await reply.fill('Not ready yet')
    await review.getByRole('button', { name: 'Show fewer open threads' }).press('Space')
    await expect(reply).toBeHidden()
    await show.press('Enter')
    await expect(reply).toHaveValue('Not ready yet')
    expect(fixture.calls().map(call => call.name)).toEqual(['create'])
  } finally {
    await fixture.end()
  }
})

test('large Git changes can be browsed and filtered without narrowing the commit', async ({}, info) => {
  const fixture = setup(info, [])
  try {
    for (let i = 0; i < 200; i++) writeFileSync(join(fixture.cwd, `change-${i}.ts`), '')
    mkdirSync(join(fixture.cwd, 'src'))
    writeFileSync(join(fixture.cwd, 'src', 'target.ts'), 'export const two = 2\n')
    fixture.git('mv', 'a.ts', 'renamed.ts')
    const page = await fixture.open()
    await fixture.app().evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    await page.keyboard.press('Control+Shift+G')
    const changes = section(page, 'Uncommitted changes')
    const filter = changes.getByRole('searchbox', { name: 'Filter changed files' })
    const target = changes.getByRole('checkbox', { name: 'Stage src/target.ts' })
    const message = changes.getByRole('textbox', { name: 'Commit message' })
    await expect(changes.getByRole('listitem')).toHaveCount(200)
    await expect(target).toHaveCount(0)
    await page.screenshot({ path: info.outputPath('large-changes.png') })
    await filter.fill('A.TS')
    await expect(changes.getByRole('checkbox', { name: 'Stage renamed.ts' })).toBeChecked()
    await filter.fill('SRC/tar')
    await expect(changes.getByRole('checkbox', { name: 'Stage everything' })).toHaveCount(0)
    await changes.getByRole('button', { name: 'target.ts' }).press('Enter')
    await expect(page.getByRole('dialog', { name: 'src/target.ts' })).toContainText('+export const two = 2')
    await page.keyboard.press('Escape')
    await target.press('Space')
    await expect(target).toBeChecked()
    await expect(message).toHaveAccessibleDescription('Next commit: staged changes in 2 files (1 hidden).')
    await page.screenshot({ path: info.outputPath('filtered-changes.png') })
    await filter.press('Escape')
    await expect(filter).toHaveValue('')
    await changes.getByRole('button', { name: 'Show more (2)' }).press('Enter')
    await expect(changes.getByRole('button', { name: 'renamed.ts' })).toBeFocused()
    await expect(target).toBeChecked()
    await filter.fill('target.ts')
    await message.fill('Rename and add')
    await page.keyboard.press('Control+Enter')
    await expect(changes).toContainText('No matching files.')
    expect(fixture.git('diff', '-M', '--name-only', 'HEAD~', 'HEAD').split(/\r?\n/)).toEqual(['renamed.ts', 'src/target.ts'])
    await filter.fill('change-42.ts')
    const all = changes.getByRole('button', { name: 'Commit all' })
    await expect(all).toHaveAccessibleDescription('Next commit: all changes in 200 files (199 hidden).')
    await message.fill('Add the rest')
    await all.click()
    await expect(changes).toContainText('Nothing to commit.')
  } finally {
    await fixture.end()
  }
})

test('Escape clears the Git file filter without stopping the agent', async ({}, info) => {
  const fixture = setup(info, [{ when: 'wait', reply: 'Waiting.', hang: true }])
  try {
    for (let i = 0; i < 12; i++) writeFileSync(join(fixture.cwd, `change-${i}.ts`), '')
    const page = await fixture.open()
    await send(page, 'wait')
    await expect(log(page)).toContainText('Waiting.')
    await page.keyboard.press('Control+Shift+G')
    const changes = section(page, 'Uncommitted changes')
    const filter = changes.getByRole('searchbox', { name: 'Filter changed files' })
    await filter.fill('missing')
    await expect(changes).toContainText('No matching files.')
    await filter.press('Escape')
    await expect(filter).toHaveValue('')
    await expect(filter).toBeFocused()
    await expect(changes.getByRole('checkbox', { name: 'Stage everything' })).toBeDisabled()
    await page.keyboard.press('Control+Shift+G')
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
  } finally {
    await fixture.end()
  }
})

test('the Git panel opens even if its shortcut comes before Git has answered', async ({}, info) => {
  const fixture = setup(info, [{ when: 'try it', reply: 'Tried it.' }])
  try {
    const page = await fixture.open()
    await send(page, 'hello')
    await expect(log(page)).toContainText('Done.')
    await fixture.app().evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('git:status')
      ipcMain.handle('git:status', async () => {
        await new Promise(done => setTimeout(done, 3_000))
        return { state: 'ready', files: [], branch: 'slow', ahead: 0, behind: 0, commits: 0 }
      })
    })
    await handOff(page, 'try it')
    await expect(log(page)).toContainText('Tried it.')
    await page.keyboard.press('Control+Shift+G')
    await expect(panel(page)).toBeHidden()
    await expect(panel(page).getByRole('heading', { name: 'slow' })).toBeVisible()
  } finally {
    await fixture.end()
  }
})

test('a worktree saved by an earlier version is still there, and stays while another thread uses it', async ({}, info) => {
  const fixture = setup(info, [{ when: 'try it', files: { 'a.ts': 'export const one = 1.0\n' }, reply: 'Tried it.' }, { when: 'go on', reply: 'Went on.' }])
  try {
    let page = await fixture.open()
    await send(page, 'hello')
    await expect(log(page)).toContainText('Done.')
    await handOff(page, 'try it')
    await expect(log(page)).toContainText('Tried it.')
    await expect(log(page)).not.toContainText('is working…')
    await fixture.app().close()

    // It used to be part of the hand-off.
    const threads = join(fixture.profile, 'history', 'threads')
    let moved = 0
    for (const name of readdirSync(threads)) {
      const saved = JSON.parse(readFileSync(join(threads, name), 'utf8'))
      const { worktree, ...thread } = saved.thread
      if (!worktree) continue
      moved++
      writeFileSync(join(threads, name), JSON.stringify({ ...saved, thread: { ...thread, handoff: { ...thread.handoff, worktree } } }))
    }
    expect(moved).toBe(1)

    page = await fixture.open()
    const bar = page.getByRole('region', { name: 'Isolated worktree' })
    await page.keyboard.press('Control+2')
    await expect(bar).toBeVisible()
    await handOff(page, 'go on', false)
    await expect(log(page)).toContainText('Went on.')
    await page.keyboard.press('Control+2')
    await expect(log(page)).toContainText('Tried it.')
    await page.getByRole('button', { name: 'Close session' }).click()
    const dialog = page.getByRole('dialog', { name: 'Close session' })
    await expect(dialog).toContainText('remove the conversation')
    await expect(dialog).not.toContainText('worktree')
    await dialog.getByRole('button', { name: 'Close session' }).click()
    await expect(dialog).toBeHidden()
    await page.keyboard.press('Control+2')
    await expect(log(page)).toContainText('Went on.')
    await expect(bar).toBeVisible()
    expect(fixture.folders().length).toBeGreaterThan(0)
  } finally {
    await fixture.end()
  }
})

test('Linear connects in Settings, and its issues can start a session in the project', async ({}, info) => {
  const fixture = setup(info, [{ when: 'Work on this issue.', reply: 'On it.' }], { signedOut: true })
  try {
    const page = await fixture.open()
    await page.getByRole('button', { name: 'Start from an issue' }).click()
    const dialog = page.getByRole('dialog', { name: 'Start from an issue' })
    await expect(dialog).toContainText('gh auth login')
    await dialog.getByRole('button', { name: 'Linear' }).click()
    await dialog.getByRole('button', { name: 'Open settings' }).click()
    await fixture.app().evaluate(({ net }) => {
      const issue = {
        identifier: 'ENG-2', title: 'Rename one', url: 'https://linear.app/acme/issue/ENG-2', state: { name: 'Todo' }, assignee: { isMe: true },
        description: 'Call it first.', branchName: 'maya/eng-2-rename-one', comments: { nodes: [] }
      }
      net.fetch = (async (_url: string, init: RequestInit) => {
        const { query } = JSON.parse(String(init.body))
        const ok = (init.headers as Record<string, string>).authorization === 'lin_api_right'
        const data = query.includes('issue(id') ? { issue } : query.includes('organization') ? { viewer: { displayName: 'maya', organization: { name: 'Acme' } } }
          : { viewer: { assignedIssues: { nodes: [issue] } }, issues: { nodes: [issue] } }
        return new Response(JSON.stringify(ok ? { data } : {}), { status: ok ? 200 : 401 })
      }) as typeof net.fetch
    })
    const settings = page.getByRole('tabpanel', { name: 'Issues' })
    await settings.getByRole('textbox', { name: 'Linear API key' }).fill('lin_api_wrong')
    await page.keyboard.press('Enter')
    await expect(settings.getByRole('alert')).toContainText('Linear didn’t accept your token')
    await settings.getByRole('textbox', { name: 'Linear API key' }).fill('lin_api_right')
    await page.keyboard.press('Enter')
    await expect(settings).toContainText('Connected as maya, Acme.')
    await page.screenshot({ path: info.outputPath('settings.png') })
    expect(readFileSync(join(fixture.profile, 'connections.json'), 'utf8')).not.toContain('lin_api_right')
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Start from an issue' }).click()
    await dialog.getByRole('button', { name: /ENG-2 Rename one/ }).click()
    await dialog.getByRole('checkbox', { name: /new worktree/ }).uncheck()
    await dialog.getByRole('button', { name: /^Start with/ }).click()
    await expect(log(page)).toContainText('On it.')
    await expect(page.getByRole('button', { name: 'Open issue ENG-2' })).toBeVisible()
    expect(fixture.prompts().at(-1)!.text).toContain('Call it first.')
    expect(fixture.folders()).toEqual([])
  } finally {
    await fixture.end()
  }
})
