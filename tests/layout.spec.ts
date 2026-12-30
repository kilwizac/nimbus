import { _electron, expect, test, type ElectronApplication } from '@playwright/test'
import type { Configuration, Prompt, Review, ReviewAuditRequest } from '../src/shared/bridge'

for (const [width, height] of [[1320, 860], [780, 600]]) {
  test(`opening lists and rows leaves the rest of the page in place at ${width}x${height}`, async ({}, info) => {
    const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
    try {
      const page = await app.firstWindow()
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      await app.evaluate(({ BrowserWindow, ipcMain }, size) => {
        BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height)
        const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
          ipcMain.removeHandler(name)
          ipcMain.handle(name, action)
        }
        const setup = { claudeTerminal: true, launchers: {
          codex: { source: 'installed' }, claude: { source: 'installed' }, antigravity: { source: 'installed', validation: { issue: 'no-acp' } }
        } }
        handle('workspace', () => ({ projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, ...setup }))
        handle('agent:account', () => 'signed-in')
        handle('project:files', () => { throw new Error('Choose files inside the current project.') })
        handle('project:reveal', () => { throw new Error('Cannot open the folder.') })
        const mode: Record<string, string> = {}
        // Codex's modes, which make the longest list.
        const modes = [
          ['Read-only', 'Requires approval to edit files and access the internet.'],
          ['Workspace access', 'Edit workspace files; ask before writing outside the workspace or accessing the network.'],
          ['Auto review', 'Only ask for actions detected as potentially unsafe'],
          ['Full access', 'Unrestricted access to the internet and any file on your computer']
        ].map(([name, description]) => ({ value: name, name, description }))
        handle('session:configure', (_event, { id, agent, change }: Configuration) => {
          if (change) mode[id] = change.value
          const choice = (current: string, ...names: string[]) =>
            ({ current, options: [current, ...names].map(name => ({ value: name, name })) })
          return {
            model: choice('A longer model', 'Mini'),
            // Claude reports no effort levels here.
            ...(agent === 'codex' && { thought_level: choice('High', 'Low') }),
            mode: { current: mode[id] ?? 'Auto review', options: modes }
          }
        })
        handle('session:prompt', ({ sender }, { id }: Prompt) => {
          sender.send('session:update', id, { type: 'text', text: 'A long reply.\n\n'.repeat(30) })
          sender.send('session:update', id, { type: 'tool', tool: {
            toolCallId: 't', title: 'Run checks', status: 'completed', rawOutput: 'line\n'.repeat(40) + 'last line'
          } })
        })
      }, { width, height })
      await page.reload()

      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
      const message = page.getByRole('textbox', { name: 'Message' })
      const list = (name: string) => page.getByRole('group', { name, exact: true })
      const places = (selector: string) => page.locator(selector).evaluateAll(nodes => nodes.map(node => {
        const { x, y, width, height } = node.getBoundingClientRect()
        return [x, y, width, height].map(Math.round).join()
      }))

      // Everything on the start page except controls sized to the chosen agent and settings.
      const start = 'img.sky, h1, .composer, textarea, .toolbar .icon, .send'
      await expect(message).toBeVisible()
      await page.evaluate('document.fonts.ready.then(() => {})')
      const before = await places(start)
      expect(before).toHaveLength(6)
      // The mode button grows leftward, so its edge next to Send stays put.
      const modeEdge = () => page.locator('.mode').evaluate(node => Math.round(node.getBoundingClientRect().right))
      const edge = await modeEdge()
      await page.locator('img.sky').evaluate(node => node.setAttribute('data-original', ''))
      for (const [name, label] of [
        [/ model: /, 'Available models'], ['Reasoning effort', 'Effort levels'], ['Permission mode', 'Permission modes']
      ] as const) {
        await button(name).click()
        await expect(list(label).getByRole('button')).toHaveCount(label === 'Permission modes' ? 4 : 2)
        await expect(list(label)).toBeInViewport({ ratio: 1 })
        expect(await places(start)).toEqual(before)
        expect(await modeEdge()).toBe(edge)
      }
      // Every permission mode takes one short row, and choosing one doesn't move the rest.
      const modeList = list('Permission modes')
      expect(await modeList.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0)
      expect((await modeList.boundingBox())!.height).toBeLessThan(140)
      const rows = await places('.options button')
      await modeList.getByRole('button', { name: 'Workspace access' }).click()
      await expect(button('Permission mode')).toHaveText('Workspace access')
      expect(await page.locator('#current-mode').evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
      await button('Permission mode').click()
      await expect(modeList).toBeVisible()
      await expect.poll(() => places('.options button')).toEqual(rows)
      await page.keyboard.press('Escape')
      expect(await places(start)).toEqual(before)

      await button('Claude Agent').click()
      await expect(button('Open terminal')).toBeVisible()
      expect(await places(start)).toEqual(before)
      await button(/ model: /).click()
      await expect(list('Available models')).toBeVisible()
      await expect(button('Reasoning effort')).toBeDisabled()
      expect(await places(start)).toEqual(before)
      await button('Antigravity').click()
      await expect(page.getByText('Antigravity chat is unavailable.')).toBeVisible()
      await expect(button('Permission mode')).toBeDisabled()
      expect(await places(start)).toEqual(before)
      await button('Codex').click()
      await button('Reference project files').click()
      await expect(page.getByRole('alert')).toContainText('Choose files')
      expect(await places(start)).toEqual(before)
      // An error belongs to the session that caused it.
      await button('Claude Agent').click()
      await expect(page.getByRole('alert')).toHaveCount(0)
      await button('Codex').click()
      await message.fill('/')
      await expect(list('Slash commands')).toBeInViewport({ ratio: 1 })
      expect(await places(start)).toEqual(before)
      // Switching agents keeps the page instead of rebuilding it.
      await expect(page.locator('img.sky[data-original]')).toHaveCount(1)

      await message.fill('Hello')
      await message.press('Enter')
      const summary = page.locator('summary')
      // The reply takes a moment to finish appearing.
      await expect(page.locator('.response p')).toHaveCount(30)
      await expect(summary).toBeInViewport({ ratio: 1 })
      const thread = '.log, .composer, textarea, .user, .response, summary'
      const open = await places(thread)
      await button(/ model: /).click()
      await expect(list('Available models')).toBeInViewport({ ratio: 1 })
      expect(await places(thread)).toEqual(open)
      await message.fill('/')
      await expect(list('Slash commands')).toBeInViewport({ ratio: 1 })
      expect(await places(thread)).toEqual(open)
      await message.fill('')
      // The opened row stays under the pointer even at the end of the conversation.
      await summary.click()
      await expect(page.getByText('last line')).toBeVisible()
      expect(await places(thread)).toEqual(open)
      await summary.click()
      await expect(page.getByText('last line')).toBeHidden()
      expect(await places(thread)).toEqual(open)
      await button('Session menu').click()
      await expect(page.getByRole('toolbar', { name: 'Session actions' })).toBeInViewport({ ratio: 1 })
      expect(await places(thread)).toEqual(open)
      await button(/^Show in/).click()
      await expect(page.getByRole('alert')).toContainText('Cannot open the folder.')
      expect(await places(thread)).toEqual(open)

      await button('Settings').click()
      const settings = page.getByRole('dialog', { name: 'Settings' })
      await settings.getByRole('tab', { name: 'Agents' }).click()
      const top = 'dialog h2, dialog header button, dialog [role="tab"], dialog h3, dialog section:first-of-type .summary'
      const fixed = await places(top)
      for (const name of ['Codex', 'Claude Agent']) {
        const region = settings.getByRole('region', { name })
        const row = region.locator('.summary')
        const place = await row.boundingBox()
        await row.click()
        await region.getByRole('button', { name: 'Check account' }).click()
        await expect(region).toContainText('Signed in')
        expect(await row.boundingBox()).toEqual(place)
        expect(await places(top)).toEqual(fixed)
      }
      // Closing with the button returns focus to the control that opened the dialog.
      await settings.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(settings).toHaveCount(0)
      await expect(button('Settings')).toBeFocused()
      expect(errors).toEqual([])
    } finally {
      await app.close()
    }
  })
}

async function openRequest(app: ElectronApplication, review: Review) {
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow, ipcMain }, review) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1320, 860)
    const installed = { source: 'installed' }
    const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
      ipcMain.removeHandler(name)
      ipcMain.handle(name, action)
    }
    handle('workspace', () => ({
      projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform,
      launchers: { codex: installed, claude: installed, antigravity: installed }
    }))
    handle('session:preload', () => ({}))
    handle('session:configure', () => ({}))
    handle('session:prompt', ({ sender }, { id }: Prompt) => new Promise(resolve => {
      sender.send('session:update', id, { type: 'review', id: 'first', review })
      handle('session:answer', (_event, _id, request, answer) => {
        sender.send('session:update', id, { type: 'dismiss', id: request })
        sender.send('session:update', id, { type: 'text', text: JSON.stringify(answer) })
        resolve('completed')
      })
    }))
  }, review)
  await page.reload()
  const prompt = page.getByRole('textbox', { name: 'Message' })
  await prompt.fill('Check the build')
  await prompt.press('Enter')
  return page
}

test('question limits, accessible errors and grouped answers survive Back and resize', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await openRequest(app, {
      kind: 'form', message: 'The agent has 2 questions.', form: { fields: [
        { key: 'tests', title: 'Which suites?', type: 'array', required: true, min: 2, max: 3, options: [
          { value: 'api', title: '(Recommended) API', description: 'Include integration checks' },
          { value: 'ui', title: 'Desktop' }, { value: 'unit', title: 'Unit' }, { value: 'git', title: 'Git' }
        ] },
        { key: 'tests_custom', title: 'Other', type: 'string', required: false, max: 5 },
        { key: 'tries', title: 'Retries', type: 'integer', required: true, min: 0, max: 3 }
      ] }
    })
    const card = page.getByRole('region', { name: 'Agent question' })
    const next = card.getByRole('button', { name: 'Next' })
    const checks = card.getByRole('checkbox')
    const api = checks.first()
    const details = card.getByRole('textbox', { name: 'Other' })
    const retries = card.getByRole('spinbutton', { name: 'Retries' })
    await expect(card).toContainText('Question 1 of 2')
    await expect(card).toContainText('0 selected')
    await expect(api).toHaveAccessibleDescription(/Include integration checks.*Select 2 to 3/)
    await expect(retries).toBeHidden()
    await api.check()
    await next.click()
    await expect(api).toBeFocused()
    await expect(api).toHaveAttribute('aria-invalid', 'true')
    await expect(api).toHaveAccessibleDescription(/1 selected.*Minimum of 2 selections required/)
    await details.fill('smoke')
    await expect(card.getByRole('alert')).toBeInViewport()
    for (const i of [1, 2, 3]) await checks.nth(i).check()
    await expect(card.getByRole('alert')).toHaveCount(0)
    await next.click()
    await expect(api).toHaveAccessibleDescription(/4 selected.*Maximum of 3 selections allowed/)
    await checks.last().uncheck()
    await details.fill('too long')
    await next.click()
    await expect(details).toHaveAccessibleDescription(/Maximum of 5 characters allowed/)
    await expect(details).toBeFocused()
    await details.fill('smoke')
    await next.click()
    await expect(checks).toHaveCount(0)
    await retries.fill('0')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(780, 600))
    await card.getByRole('button', { name: 'Back' }).click()
    await expect(card).toContainText('3 selected')
    await expect(card.getByRole('checkbox', { checked: true })).toHaveCount(3)
    await expect(details).toHaveValue('smoke')
    await details.focus()
    await expect(next).toBeInViewport({ ratio: 1 })
    await next.click()
    await expect(retries).toHaveValue('0')
    const submit = card.getByRole('button', { name: 'Submit' })
    await retries.fill('4')
    await submit.click()
    await expect(retries).toHaveAccessibleDescription(/0 to 3.*Maximum of 3 allowed/)
    await retries.fill('0')
    await expect(card.getByRole('alert')).toHaveCount(0)
    await submit.click()
    await expect(page.getByRole('log')).toContainText('{"answers":{"tests":["api","ui","unit"],"tests_custom":"smoke","tries":0}}')
  } finally {
    await app.close()
  }
})

test('second opinions recover from dismissal, late results and failure without answering', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await openRequest(app, {
      kind: 'permission', missingEdit: false, tool: {
        toolCallId: 'build', title: 'Run checks', name: 'Bash', rawInput: 'line\n'.repeat(200) + 'last line'
      },
      options: [
        { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
        { optionId: 'session', name: 'Allow for this session', kind: 'allow_always' },
        { optionId: 'no', name: 'Deny', kind: 'reject_once' }
      ]
    })
    await app.evaluate(({ BrowserWindow, ipcMain }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(780, 600)
      let finish: () => void
      let attempts = 0
      ipcMain.removeHandler('handoff:audit')
      ipcMain.handle('handoff:audit', (_, { reviewerAgent: agent }: ReviewAuditRequest) => {
        if (++attempts === 1) return new Promise(resolve => {
          finish = () => resolve({ agent, verdict: 'safe', summary: 'Discarded opinion' })
        })
        if (attempts === 2) {
          finish()
          throw new Error('Reviewer disconnected')
        }
        return { agent, verdict: 'caution', summary: 'Check the environment first.' }
      })
    })
    const card = page.getByRole('region', { name: 'Permission requested' })
    const button = (name: string) => card.getByRole('button', { name, exact: true })
    const opinion = button('Second opinion')
    const audit = button('Audit with Claude Agent')
    await expect(card).toContainText('last line')
    await expect(button('Allow')).toHaveAccessibleDescription('This time only')
    await expect(button('Allow for this session')).toHaveAccessibleDescription('Applies to future requests')
    await opinion.click()
    await expect(audit).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(opinion).toBeFocused()
    await opinion.click()
    await audit.click()
    await expect(card.getByRole('status')).toContainText('Claude Agent is auditing')
    await button('Stop waiting').click()
    await expect(opinion).toBeFocused()
    await expect(card.getByRole('status')).toContainText('Stopped waiting')
    await opinion.click()
    await audit.click()
    await expect(card.getByRole('alert')).toContainText('Reviewer disconnected')
    await expect(card).not.toContainText('Discarded opinion')
    await button('Audit with Antigravity').click()
    await expect(card.getByRole('status')).toContainText('Check the environment first.')
    await expect(card.getByRole('status')).toBeInViewport({ ratio: 1 })
    await expect(card.getByRole('alert')).toHaveCount(0)
    await button('Deny').click()
    await expect(page.getByRole('log')).toContainText('{"optionId":"no"}')
  } finally {
    await app.close()
  }
})
