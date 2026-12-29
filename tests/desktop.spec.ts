import { _electron, expect, test } from '@playwright/test'
import { copyFileSync, mkdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Prompt } from '../src/shared/bridge'

function fixtureEnv(bin: string) {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(PATH|CODEX_PATH|CLAUDE_CODE_EXECUTABLE)$/i.test(key)) env[key] = value
  }
  env.PATH = bin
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
    await page.getByRole('button', { name: 'Claude Agent' }).click()
    await expect(page.getByRole('button', { name: 'Claude Agent' })).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Search', exact: true }).click()
    await page.getByText('Review changes').click()
    await expect(page.getByRole('textbox')).toHaveValue(/Review the current changes/)
    await page.keyboard.press('Control+b')
    await expect(page.getByRole('button', { name: 'Show sidebar' })).toBeVisible()
    await page.keyboard.press('Control+b')
    await expect(page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Agents' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Settings' }).click()
    await page.getByLabel('Default agent').selectOption('antigravity')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Control+n')
    await expect(page.getByRole('button', { name: 'Antigravity' })).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Control+,')
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings.getByRole('region')).toHaveCount(3)
    await expect(settings.getByLabel('Default agent')).toHaveValue('antigravity')
    await settings.getByRole('button', { name: /^Antigravity/ }).press('Enter')
    await expect(settings).toContainText('agy login')
    await settings.getByRole('button', { name: /^Claude Agent/ }).press('Space')
    await expect(settings).not.toContainText('agy login')
    await expect(settings).toContainText('claude auth login --console')
    await expect(settings.getByRole('button', { name: /sign in with claude/i })).toHaveCount(0)
    await settings.getByRole('button', { name: 'Keyboard shortcuts' }).click()
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toContainText('Send message')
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
        launchers: { codex: { source: 'installed' } }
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
    const picker = prompt.getByRole('combobox', { name: 'Project' })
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
    await page.getByRole('button', { name: 'Antigravity', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
    await setup.click()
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
    await expect(settings.getByRole('button', { name: 'Keyboard shortcuts' })).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await expect(message).toHaveValue('Keep this draft')
    await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
    unlinkSync(executable)
    await page.keyboard.press('Control+,')
    await expect(agy).toContainText('ACP supported')
    await check.click()
    await expect(agy).toContainText('Not installed')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled()
  } finally {
    await app.close()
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
    await page.getByRole('button', { name: 'Settings' }).click()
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
    await expect(page.getByRole('alert')).toContainText('Agent launch cancelled.')
    await expect(models).toBeHidden()
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async (_window, options?: Electron.MessageBoxOptions) => ({
        response: options?.title === 'Project trust' && options.defaultId === 0 ? 1 : 0,
        checkboxChecked: false
      })
    })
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
    await page.getByRole('button', { name: 'Check CLIs' }).click()
    await expect(provider).toContainText('ACP unavailable')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /Antigravity model/ }).click()
    await expect(models.getByText('Gemini 3 Flash')).toHaveAttribute('aria-pressed', 'true')
    await models.getByText('Gemini 3 Pro').click()
    await expect(models).toBeHidden()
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
    await expect(log).toContainText('Turn 4 received follow up using pro/low')
    await page.getByRole('button', { name: 'New session', exact: true }).click()
    await page.getByRole('button', { name: 'Recent sessions' }).click()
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
