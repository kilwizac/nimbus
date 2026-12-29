import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron'
import { basename, join, relative, isAbsolute } from 'node:path'
import { z } from 'zod'
import type { RequestPermissionRequest, RequestPermissionResponse } from '@agentclientprotocol/sdk'
import { agentIds, type SessionKey, type Project, type Workspace } from '../shared/bridge'
import { getLaunch } from './agents'
import { Session } from './session'
import icon from '../../resources/nimbus.png?asset'

const sessionSchema = z.object({
  id: z.uuid(),
  agent: z.enum(agentIds),
  project: z.string()
})
const promptSchema = sessionSchema.extend({
  text: z.string().trim().min(1).max(100_000)
})

async function askPermission(
  window: BrowserWindow, source: string, request: RequestPermissionRequest
): Promise<RequestPermissionResponse> {
  const allow = request.options.find(option => option.kind === 'allow_once')
  const deny = request.options.find(option => option.kind === 'reject_once')
  const { title, rawInput, locations } = request.toolCall
  const detail = JSON.stringify(rawInput ?? locations, null, 2) ?? ''
  const canApprove = allow && detail.length <= 4000
  const { response } = await dialog.showMessageBox(window, {
    type: 'question',
    title: 'Permission requested',
    message: source + ' • ' + (title ?? 'Run a tool?'),
    detail: detail.length > 4000 ? 'The request is too large to preview safely.' : detail,
    buttons: canApprove ? ['Deny', 'Allow once'] : ['Deny'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  })
  const choice = response === 1 ? allow : deny
  return { outcome: choice
    ? { outcome: 'selected', optionId: choice.optionId }
    : { outcome: 'cancelled' } }
}

function setupBridge(window: BrowserWindow) {
  const sessions = new Map<string, Session>()
  const projects = new Map<string, Project>()
  function addProject(path: string) {
    const project = { name: basename(path) || path, path }
    projects.set(path, project)
    return project
  }
  if (!app.isPackaged) addProject(app.getAppPath())

  function projectPath(value: unknown) {
    if (typeof value !== 'string' || !projects.has(value)) throw new Error('Open this project first.')
    return value
  }

  const channels: string[] = []
  function handle<T extends unknown[]>(name: string, action: (...args: T) => unknown) {
    channels.push(name)
    ipcMain.handle(name, (event, ...args) => {
      if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        throw new Error('Unexpected sender.')
      }
      return action(...args as T)
    })
  }

  handle('workspace', (): Workspace => ({
    projects: [...projects.values()],
    available: {
      codex: !!getLaunch('codex'),
      claude: !!getLaunch('claude'),
      antigravity: !!getLaunch('antigravity')
    },
    platform: process.platform
  }))

  handle('project:open', async () => {
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] })
    return result.canceled ? null : addProject(result.filePaths[0])
  })

  handle('project:reveal', async (value: unknown) => {
    const error = await shell.openPath(projectPath(value))
    if (error) throw new Error(error)
  })

  handle('project:files', async (value: unknown) => {
    const cwd = projectPath(value)
    const result = await dialog.showOpenDialog(window, {
      title: 'Reference project files', defaultPath: cwd, properties: ['openFile', 'multiSelections']
    })
    return result.filePaths.map(path => {
      const name = relative(cwd, path)
      if (isAbsolute(name) || /^\.\.([/\\]|$)/.test(name)) {
        throw new Error('Choose files inside the current project.')
      }
      return name
    })
  })

  function getSession({ id, agent, project }: SessionKey) {
    projectPath(project)
    let session = sessions.get(id)
    if (!session) {
      const launch = getLaunch(agent)
      if (!launch) throw new Error('Agent unavailable. Check Agents for setup instructions.')
      session = new Session(agent, project, launch, update => {
        if (!window.isDestroyed() && sessions.has(id)) window.webContents.send('session:update', id, update)
      }, request => askPermission(window, agent + ' in ' + project, request))
      sessions.set(id, session)
    }
    if (session.project !== project || session.agent !== agent) throw new Error('Session mismatch.')
    return session
  }

  const configuration = sessionSchema.extend({
    change: z.object({ setting: z.enum(['model', 'thought_level']), value: z.string() }).optional()
  })
  handle('session:configure', async (value: unknown) => {
    const request = configuration.parse(value)
    return getSession(request).configure(request.change)
  })
  handle('session:prompt', async (value: unknown) => {
    const request = promptSchema.parse(value)
    await getSession(request).prompt(request.text)
  })
  handle('session:cancel', (id: unknown) => sessions.get(z.uuid().parse(id))?.cancel())
  handle('session:close', (id: unknown) => {
    const key = z.uuid().parse(id)
    sessions.get(key)?.close()
    sessions.delete(key)
  })

  function closeSessions() {
    for (const session of sessions.values()) session.close()
    sessions.clear()
  }
  window.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) closeSessions()
  })
  window.webContents.on('render-process-gone', closeSessions)
  window.on('closed', () => {
    closeSessions()
    for (const name of channels) ipcMain.removeHandler(name)
  })
}

function createWindow() {
  const window = new BrowserWindow({
    title: 'Nimbus',
    icon,
    width: 1320,
    height: 860,
    minWidth: 780,
    minHeight: 600,
    backgroundColor: '#111216',
    titleBarStyle: 'hidden',
    // Native controls align with the zoomed 50px header, excluding its bottom border.
    titleBarOverlay: { color: '#111216', symbolColor: '#c3c8cf', height: 44 },
    trafficLightPosition: { x: 14, y: 15 },
    show: false,
    webPreferences: {
      zoomFactor: 0.9,
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', event => event.preventDefault())
  window.webContents.on('will-redirect', event => event.preventDefault())
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  window.once('ready-to-show', () => window.show())
  setupBridge(window)
  // "electron ." also runs unpackaged builds. Only the local dev server needs the bridge over HTTP.
  const devUrl = import.meta.env.DEV && process.env.ELECTRON_RENDERER_URL
  if (!app.isPackaged && devUrl && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(devUrl)) {
    void window.loadURL(devUrl)
  } else {
    void window.loadFile(join(import.meta.dirname, '../renderer/index.html'))
  }
}

app.whenReady().then(() => {
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  createWindow()
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
