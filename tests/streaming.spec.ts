import { _electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Session } from '../src/main/session'
import type { Prompt, SessionUpdate } from '../src/shared/bridge'

test('command output is sent in batches, apart from the tool call it belongs to', async ({}, info) => {
  mkdirSync(info.outputDir, { recursive: true })
  const updates: SessionUpdate[] = []
  const session = new Session('codex', info.outputDir, {
    file: process.execPath, args: [fileURLToPath(new URL('./session-agent.mjs', import.meta.url))], env: {}, source: 'bundled'
  }, update => updates.push(update))
  try {
    await expect(session.prompt('command')).resolves.toBe('completed')
    const outputs = () => updates.filter(update => update.type === 'output')
    await expect.poll(() => outputs().at(-1)?.text).toBe('whole output')
    expect(outputs().at(-1)).toMatchObject({ toolCallId: 'command', replace: true })
    expect(outputs().length).toBeLessThan(50)
    const tools = updates.flatMap(update => update.type === 'tool' ? [update.tool] : [])
    expect(tools).toMatchObject([
      { toolCallId: 'command', status: 'in_progress' }, { toolCallId: 'command', status: 'failed', exitCode: 2 }
    ])
  } finally {
    session.close()
  }
})

// Opens a thread whose agent sends only what the test tells it to.
async function openThread(app: ElectronApplication) {
  const page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1100, 800)
    const handle = (name: string, action: Parameters<typeof ipcMain.handle>[1]) => {
      ipcMain.removeHandler(name)
      ipcMain.handle(name, action)
    }
    const installed = { source: 'installed' }
    handle('workspace', () => ({
      projects: [{ name: 'atlas', path: 'atlas' }], platform: process.platform, claudeTerminal: false,
      launchers: { codex: installed, claude: installed, antigravity: installed }
    }))
    for (const name of ['session:preload', 'session:configure']) handle(name, () => ({}))
    for (const name of ['session:close', 'session:notify', 'session:dismiss-notification']) handle(name, () => {})
    handle('session:prompt', ({ sender }, { id }: Prompt) => new Promise(resolve => {
      Object.assign(globalThis, {
        send: (update: SessionUpdate) => sender.send('session:update', id, update),
        finish: () => resolve('completed')
      })
    }))
  })
  await page.reload()
  const message = page.getByRole('textbox', { name: 'Message' })
  await message.fill('Go')
  await message.press('Enter')
  await expect(page.getByText('is working…')).toBeVisible()
  type Agent = { send(update: SessionUpdate): void; finish(): void }
  return {
    page, log: page.getByRole('log'),
    send: (update: SessionUpdate) => app.evaluate((_electron, update) => (globalThis as unknown as Agent).send(update), update),
    finish: () => app.evaluate(() => (globalThis as unknown as Agent).finish())
  }
}

test('a running command shows its latest output, then folds away with all of it inside', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const { page, log, send, finish } = await openThread(app)
    const tool = { toolCallId: 'c', title: 'pnpm test', kind: 'execute' as const, content: [{ type: 'terminal' as const, terminalId: 'c' }] }
    const latest = log.getByLabel('Latest output')
    await send({ type: 'tool', tool: { ...tool, status: 'in_progress' } })
    await send({ type: 'output', toolCallId: 'c', replace: false,
      text: Array.from({ length: 30 }, (_, i) => `\x1b[32mpassed ${i + 1}\x1b[0m\r\n`).join('') + '10%\r55%\r100%' })
    await expect(latest).toBeVisible()
    await expect(latest).toHaveText(['passed 24', 'passed 25', 'passed 26', 'passed 27', 'passed 28', 'passed 29', 'passed 30', '100%'].join('\n'))
    await expect(log.getByText('Running pnpm test')).toBeVisible()
    await expect(log.getByText(/^· \d+s$/)).toBeVisible()

    await send({ type: 'output', toolCallId: 'c', replace: false, text: '\nsummary' })
    await expect(latest).toContainText('100%\nsummary')
    await send({ type: 'tool', tool: { ...tool, status: 'failed', exitCode: 2 } })
    await expect(latest).toHaveCount(0)
    await expect(log.getByText('is working…')).toBeVisible()
    await finish()
    await expect(log.getByText('is working…')).toHaveCount(0)

    await log.locator('summary').click()
    const details = log.locator('.details')
    await expect(details).toContainText('passed 1\npassed 2\n')
    await expect(details).toContainText('passed 30\n100%\nsummary')
    await expect(details).toContainText('Exit code 2')
    await expect(details).not.toContainText('55%')
    expect(await page.locator('.details').textContent()).not.toContain('\x1b')
  } finally {
    await app.close()
  }
})

test('the conversation follows the latest reply until someone scrolls up', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const { page, log, send, finish } = await openThread(app)
    const top = () => log.evaluate(node => node.scrollTop)
    const fromEnd = () => log.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight)
    await send({ type: 'text', text: 'A long reply.\n\n'.repeat(60) })
    await expect(log.getByText('A long reply.')).toHaveCount(60)
    await expect.poll(top).toBeGreaterThan(500)
    // Right after Nimbus scrolls to a new row, that row disappears and others arrive.
    // The page hears about the scroll only after all of that.
    await page.evaluate(`{
      const log = document.querySelector('.log')
      const row = document.createElement('div')
      row.style.height = '100px'
      log.firstElementChild.append(row)
      new ResizeObserver((_entries, observer) => {
        observer.disconnect()
        row.style.height = '0'
        void log.scrollHeight
        row.style.height = '500px'
      }).observe(log.firstElementChild)
    }`)
    await page.waitForTimeout(200)
    expect(await fromEnd()).toBeLessThan(2)
    await log.hover()
    await page.mouse.wheel(0, -300)
    await expect.poll(fromEnd).toBeGreaterThan(200)
    // Let the scroll come to rest before the reply goes on.
    await page.waitForTimeout(500)
    const place = await top()
    await send({ type: 'text', text: 'More of it.\n\n'.repeat(20) })
    await expect(log.getByText('More of it.').last()).toBeAttached()
    await page.waitForTimeout(500)
    expect(await top()).toBe(place)
    await finish()
  } finally {
    await app.close()
  }
})

test('a reply that arrives at once is spread out, and streaming keeps selected text and earlier blocks', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const { page, log, send, finish } = await openThread(app)
    const reply = log.locator('.markdown')
    await page.evaluate(`
      lengths = new Set()
      new MutationObserver(() => lengths.add(document.querySelector('.markdown')?.textContent.length))
        .observe(document.body, { subtree: true, childList: true, characterData: true })
    `)
    const sentence = 'More about it. '
    await send({ type: 'text', messageId: 'm', text: 'The first paragraph explains the change.\n\n' + sentence.repeat(100) })
    await expect(reply.locator('p').last()).toHaveText(sentence.repeat(100).trim())
    expect(await page.evaluate('lengths.size')).toBeGreaterThan(8)

    await page.evaluate(`
      first = document.querySelector('.markdown p')
      getSelection().setBaseAndExtent(first.firstChild, 4, first.firstChild, 19)
    `)
    await send({ type: 'text', messageId: 'm', text: '\n\n1. one\n\n2' })
    await send({ type: 'text', messageId: 'm', text: '. two\n\n```\ncode' })
    await send({ type: 'text', messageId: 'm', text: '\n```\n\nThe **end**.' })
    await finish()
    await expect(reply.locator('p').last()).toHaveText('The end.')
    await expect(reply.locator('ol')).toHaveCount(1)
    await expect(reply.locator('ol > li')).toHaveText(['one', 'two'])
    await expect(reply.locator('pre')).toHaveText('code\n')
    expect(await page.evaluate('getSelection().toString()')).toBe('first paragraph')
    expect(await page.evaluate('first === document.querySelector(".markdown p")')).toBe(true)
  } finally {
    await app.close()
  }
})
