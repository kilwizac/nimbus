import { _electron, expect, test, type TestInfo } from '@playwright/test'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

function fixtureEnv(bin: string, extra: Record<string, string> = {}) {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(PATH|CODEX_PATH|CLAUDE_CODE_EXECUTABLE)$/i.test(key)) env[key] = value
  }
  env.PATH = bin
  // A configured but broken Codex stays in the composer, next to the agent under test.
  env.CODEX_PATH = './codex'
  return { ...env, ...extra }
}

function installAgy(bin: string) {
  const executable = join(bin, process.platform === 'win32' ? 'agy.exe' : 'agy')
  if (process.platform === 'win32') copyFileSync(process.execPath, executable)
  else symlinkSync(process.execPath, executable)
  return executable
}

function setupFixture(info: TestInfo, install = true) {
  const cwd = info.outputPath('example project')
  const bin = info.outputPath('bin')
  const profile = info.outputPath('profile')
  const callsLog = join(cwd, 'calls.log')
  mkdirSync(cwd, { recursive: true })
  mkdirSync(bin, { recursive: true })
  mkdirSync(profile, { recursive: true })
  copyFileSync('tests/agent.mjs', join(cwd, 'acp'))
  copyFileSync('tests/agent.mjs', join(profile, 'acp'))
  const executable = install ? installAgy(bin) : undefined
  const calls = () => existsSync(callsLog) ? readFileSync(callsLog, 'utf8').split('\n').filter(Boolean) : []
  return {
    cwd, bin, profile, calls, executable,
    env: fixtureEnv(bin, { CALLS: callsLog }),
    cleanup() {
      if (executable && existsSync(executable)) unlinkSync(executable)
    }
  }
}

test('startup CLI validation runs automatically in the background without clicking Check CLIs', async ({}, info) => {
  const fixture = setupFixture(info)
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + fixture.profile], env: fixture.env })
  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('tab', { name: 'Agents' }).click()
    const agy = settings.getByRole('region', { name: 'Antigravity' })
    await expect(agy).toContainText('ACP supported')
  } finally {
    await app.close()
    fixture.cleanup()
  }
})

test('copying a sign-in command uses only the fixed CLI text and never starts account setup', async ({}, info) => {
  const fixture = setupFixture(info, false)
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + fixture.profile], env: fixture.env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }) => {
      const calls: string[] = []
      Object.assign(globalThis, { calls })
      ipcMain.removeHandler('app:copy')
      ipcMain.handle('app:copy', (_, text: string) => {
        calls.push(text)
        if (calls.length === 2) throw new Error('private clipboard error')
      })
      ipcMain.removeHandler('agent:account')
      ipcMain.handle('agent:account', () => calls.push('account'))
    })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    await page.getByRole('tab', { name: 'Agents' }).click()
    const codex = page.getByRole('region', { name: 'Codex' })
    await codex.getByRole('button', { name: /^Codex/ }).click()
    await expect(codex).toContainText('CODEX_PATH')
    const copy = codex.getByRole('button', { name: 'Copy Codex sign-in command' })
    await copy.press('Enter')
    await expect(codex.getByRole('status')).toHaveText('Copied')
    await expect(copy).toBeFocused()
    await copy.click()
    await expect(codex.getByRole('status')).toHaveText('Copy failed')
    await expect(codex).not.toContainText('private clipboard error')
    expect(await app.evaluate(() => (globalThis as unknown as { calls: string[] }).calls)).toEqual(['codex login', 'codex login'])
    expect(fixture.calls()).toEqual([])
  } finally {
    await app.close()
    fixture.cleanup()
  }
})

test('opening a project preloads pickers and slash commands and reuses the session on first prompt', async ({}, info) => {
  const fixture = setupFixture(info)
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + fixture.profile], env: fixture.env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    }, fixture.cwd)
    await expect(page.getByRole('combobox', { name: 'Project' })).toBeVisible()
    await page.keyboard.press('Control+o')
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(fixture.cwd)
    // Preloading must start automatically once the project is open, even before selecting Antigravity.
    await expect.poll(fixture.calls).toContain('session/new')

    await page.getByRole('button', { name: 'Antigravity', exact: true }).click()
    await expect(page.getByRole('button', { name: /Antigravity model/ })).toHaveText('Gemini 3 Pro')
    await expect(page.getByRole('button', { name: 'Reasoning effort' })).toHaveText('High')
    await expect(page.getByRole('button', { name: 'Permission mode' })).toHaveText('Auto review')

    const message = page.getByRole('textbox', { name: 'Message' })
    await message.fill('/')
    await expect(page.getByRole('button', { name: '/review' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Load slash commands' })).toHaveCount(0)

    await message.fill('first preloaded prompt')
    await message.press('Enter')
    await expect(page.getByRole('log')).toContainText('Turn 1 received first preloaded prompt using pro/high')
    expect(fixture.calls().filter(method => method === 'session/new')).toHaveLength(1)
  } finally {
    await app.close()
    fixture.cleanup()
  }
})

test('switching agents on the welcome screen preserves warm drafts without closing the previous session', async ({}, info) => {
  const fixture = setupFixture(info)
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + fixture.profile], env: fixture.env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    }, fixture.cwd)
    await expect(page.getByRole('combobox', { name: 'Project' })).toBeVisible()
    await page.keyboard.press('Control+o')
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(fixture.cwd)
    // Preloading must start automatically once the project is open, even before selecting Antigravity.
    await expect.poll(fixture.calls).toContain('session/new')

    await page.getByRole('button', { name: 'Antigravity', exact: true }).click()
    const modelButton = page.getByRole('button', { name: /Antigravity model/ })
    await expect(modelButton).toHaveText('Gemini 3 Pro')
    await modelButton.click()
    await page.getByRole('group', { name: 'Available models' }).getByRole('button', { name: 'Gemini 3 Flash' }).click()
    await expect(modelButton).toHaveText('Gemini 3 Flash')

    const message = page.getByRole('textbox', { name: 'Message' })
    await message.fill('keep this draft')

    await page.getByRole('button', { name: 'Codex', exact: true }).click()
    await expect(message).toHaveValue('keep this draft')
    await expect(page.getByText('Gemini 3 Flash')).toHaveCount(0)

    await page.getByRole('button', { name: 'Antigravity', exact: true }).click()
    await expect(message).toHaveValue('keep this draft')
    await expect(modelButton).toHaveText('Gemini 3 Flash')
    expect(fixture.calls().filter(method => method === 'session/new')).toHaveLength(1)

    await message.press('Enter')
    await expect(page.getByRole('log')).toContainText('Turn 1 received keep this draft using flash/high')
    expect(fixture.calls().filter(method => method === 'session/new')).toHaveLength(1)
  } finally {
    await app.close()
    fixture.cleanup()
  }
})

test('installing a CLI after startup and clicking Check CLIs triggers preloading', async ({}, info) => {
  const fixture = setupFixture(info, false)
  let installed: string | undefined
  const app = await _electron.launch({ args: ['.', '--user-data-dir=' + fixture.profile], env: fixture.env })
  try {
    const page = await app.firstWindow()
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
    }, fixture.cwd)
    await expect(page.getByRole('combobox', { name: 'Project' })).toBeVisible()
    await page.keyboard.press('Control+o')
    await expect(page.getByRole('combobox', { name: 'Project' })).toHaveValue(fixture.cwd)

    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('tab', { name: 'Agents' }).click()
    const agy = settings.getByRole('region', { name: 'Antigravity' })
    await expect(agy).toContainText('Not installed')

    installed = installAgy(fixture.bin)
    await settings.getByRole('button', { name: 'Check CLIs' }).click()
    await expect(agy).toContainText('ACP supported')
    // Check CLIs must trigger preloading automatically for the newly available agent.
    await expect.poll(fixture.calls).toContain('session/new')
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: 'Antigravity', exact: true }).click()
    await expect(page.getByRole('button', { name: /Antigravity model/ })).toHaveText('Gemini 3 Pro')
    await expect(page.getByRole('button', { name: 'Reasoning effort' })).toHaveText('High')
    await expect(page.getByRole('button', { name: 'Permission mode' })).toHaveText('Auto review')
    expect(fixture.calls().filter(method => method === 'session/new')).toHaveLength(1)
  } finally {
    await app.close()
    if (installed && existsSync(installed)) unlinkSync(installed)
    fixture.cleanup()
  }
})
