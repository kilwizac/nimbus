import { _electron, expect, test } from '@playwright/test'
import type { Configuration, Prompt } from '../src/shared/bridge'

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
