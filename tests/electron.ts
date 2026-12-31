import { _electron, expect, test as base, type ElectronApplication, type Page, type TestInfo } from '@playwright/test'
import type { AgentId, LauncherInfo, Project, UpdateStatus } from '../src/shared/bridge'

type LaunchOptions = { profile?: string; env?: Record<string, string> }

export const installedLauncher: LauncherInfo = { source: 'installed' }
export const missingLauncher: LauncherInfo = { source: null, reason: 'missing-cli' }
export const bundledLauncher: LauncherInfo = { source: 'bundled' }
const allInstalled: Record<AgentId, LauncherInfo> = {
  codex: installedLauncher, claude: installedLauncher, antigravity: installedLauncher
}

export const launchApp = (info: TestInfo, options: LaunchOptions = {}) => _electron.launch({
  args: ['.', '--user-data-dir=' + (options.profile ?? info.outputPath('profile'))],
  ...(options.env && { env: options.env })
})

export async function withApp<T>(
  info: TestInfo,
  options: LaunchOptions,
  run: (app: ElectronApplication, page: Page) => Promise<T>
): Promise<T> {
  const app = await launchApp(info, options)
  try { return await run(app, await app.firstWindow()) } finally { await app.close() }
}

export const test = base.extend<{ app: ElectronApplication }>({
  app: async ({}, use, info) => {
    const app = await launchApp(info)
    try { await use(app) } finally { await app.close() }
  },
  page: async ({ app }, use) => { await use(await app.firstWindow()) }
})

export const setSize = (app: ElectronApplication, width: number, height: number) =>
  app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height })

export const sendToWindow = (app: ElectronApplication, channel: string, ...args: unknown[]) =>
  app.evaluate(({ BrowserWindow }, { channel, args }) => BrowserWindow.getAllWindows()[0].webContents.send(channel, ...args), { channel, args })

export function stubOpenDialog(app: ElectronApplication, paths: string | string[], rejectMessageBox = false) {
  const repeatable = !Array.isArray(paths)
  const list = Array.isArray(paths) ? [...paths] : [paths]
  return app.evaluate(({ dialog }, { list, repeatable, rejectMessageBox }) => {
    dialog.showOpenDialog = async () => {
      const next = repeatable ? list[0] : list.shift()
      return { canceled: !next, filePaths: next ? [next] : [] }
    }
    if (rejectMessageBox) dialog.showMessageBox = async () => { throw new Error('Unexpected native dialog') }
  }, { list, repeatable, rejectMessageBox })
}

export async function openProject(app: ElectronApplication, page: Page, folder: string, rejectMessageBox = false) {
  await stubOpenDialog(app, folder, rejectMessageBox)
  const picker = page.getByRole('combobox', { name: 'Project' })
  await expect(picker).toBeVisible()
  await page.keyboard.press('Control+o')
  await expect(picker).toHaveValue(folder)
}

export const stubIpc = (app: ElectronApplication, handlers: Record<string, unknown>) =>
  app.evaluate(({ ipcMain }, entries) => {
    for (const [name, value] of entries) {
      ipcMain.removeHandler(name)
      ipcMain.handle(name, () => value)
    }
  }, Object.entries(handlers))

export async function mockWorkspace(app: ElectronApplication, page: Page, options: {
  size?: [number, number]
  projects?: Project[]
  launchers?: Record<AgentId, LauncherInfo>
  claudeTerminal?: boolean
  version?: string
  scale?: number
  update?: UpdateStatus
  checkingClis?: boolean
  ipc?: Record<string, unknown>
  quietSession?: boolean
  reload?: boolean
} = {}) {
  const {
    size, projects = [{ name: 'atlas', path: 'atlas' }], launchers = allInstalled,
    claudeTerminal = false, version = '0.1.0', scale = 100, update, checkingClis,
    ipc = {}, quietSession = false, reload = false
  } = options
  await app.evaluate(({ BrowserWindow, ipcMain }, cfg) => {
    if (cfg.size) BrowserWindow.getAllWindows()[0]?.setContentSize(cfg.size[0], cfg.size[1])
    const handle = (name: string, value: unknown) => {
      ipcMain.removeHandler(name)
      ipcMain.handle(name, () => value)
    }
    handle('workspace', {
      projects: cfg.projects, platform: process.platform, claudeTerminal: cfg.claudeTerminal,
      version: cfg.version, scale: cfg.scale, launchers: cfg.launchers,
      ...(cfg.update !== undefined && { update: cfg.update }),
      ...(cfg.checkingClis !== undefined && { checkingClis: cfg.checkingClis })
    })
    if (cfg.quietSession) {
      for (const ch of ['session:close', 'session:notify', 'session:dismiss-notification']) handle(ch, undefined)
    }
    for (const [name, value] of cfg.ipcEntries) handle(name, value)
  }, { size, projects, launchers, claudeTerminal, version, scale, update, checkingClis, ipcEntries: Object.entries(ipc), quietSession })
  if (reload) await page.reload()
}

export function trackPageErrors(page: Page) {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  return errors
}
