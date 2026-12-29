import { _electron, expect, test } from '@playwright/test'
import { copyFileSync, mkdirSync, symlinkSync, unlinkSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'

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

test('desktop shell, settings and keyboard shortcuts', async ({}, info) => {
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')] })
  try {
    const page = await app.firstWindow()
    await expect(page.getByRole('heading', { name: 'What shall we build?' })).toBeVisible()
    const artwork = page.locator('img.sky')
    await expect(artwork).toHaveJSProperty('naturalWidth', 1584)
    await expect(artwork).toBeInViewport({ ratio: 1 })
    await expect(page.getByLabel('Project', { exact: true })).toBeVisible()
    await expect(page.getByPlaceholder('Describe a task…')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
    await page.getByRole('button', { name: 'Claude Code' }).click()
    await expect(page.getByRole('button', { name: 'Claude Code' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.getByText('Review changes').click()
    await expect(page.getByRole('textbox')).toHaveValue(/Review the current changes/)
    await page.keyboard.press('Control+b')
    await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible()
    await page.keyboard.press('Control+b')
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByLabel('Default agent').selectOption('antigravity')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+n')
    await expect(page.getByRole('button', { name: 'Antigravity' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Agents', exact: true }).click()
    await expect(page.getByRole('dialog')).toContainText('agy acp')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Recent sessions' }).click()
    await expect(page.getByRole('dialog')).toContainText('Your sessions will appear here')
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
  }
})

test('two-way ACP over stdio with a local agent', async ({}, info) => {
  const cwd = info.outputPath('example project')
  const bin = info.outputPath('bin')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(bin)
  // Run the fixture as "agy acp" from a project directory containing spaces.
  copyFileSync('tests/agent.mjs', join(cwd, 'acp'))
  const executable = join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy')
  if (process.platform === 'win32') copyFileSync(process.execPath, executable)
  else symlinkSync(process.execPath, executable)
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && key.toUpperCase() !== 'PATH') env[key] = value
  }
  env.PATH = [bin, dirname(process.execPath)].join(delimiter)

  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + info.outputPath('profile')], env })
  try {
    const page = await app.firstWindow()
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await app.evaluate(({ dialog }, project) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [project] })
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })
    }, cwd)
    await page.getByRole('button', { name: 'Projects' }).click()
    await page.getByRole('button', { name: 'Open project', exact: true }).click()
    const picker = page.getByRole('combobox', { name: 'Project' })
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
    const message = page.getByRole('textbox')
    const log = page.getByRole('log')
    await message.fill('first prompt')
    await message.press('Enter')
    await expect(log).toContainText('Turn 1 received first prompt')
    await expect(page.locator('img.sky')).toHaveCount(0)
    await expect(log.getByText('Checking files')).toHaveCount(1)
    await message.fill('permission')
    await message.press('Enter')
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
    await expect(log).toContainText('Turn 4 received follow up')
    await page.getByRole('button', { name: 'New session', exact: true }).click()
    await page.getByRole('button', { name: 'Recent sessions' }).click()
    await page.getByRole('dialog').getByText('first prompt').click()
    await expect(log).toContainText('Turn 4 received follow up')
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
