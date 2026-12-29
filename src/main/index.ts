import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, shell } from 'electron'
import { basename, join, relative, isAbsolute } from 'node:path'
import { z } from 'zod'
import {
  agentIds, agents, links, meteredAgents, scales,
  type AgentId, type AgentSetup, type Limits, type MeteredAgent, type SessionKey, type Project, type Workspace
} from '../shared/bridge'
import { getAgentSetup, getLaunch } from './agents'
import { runAccountAction } from './accounts'
import { applyScale, getScale, saveScale, scaledWindow } from './scale'
import { Session } from './session'
import { ClaudeTerminal, terminalRequest, terminalSize } from './terminal'
import { readLimits } from './usage'
import icon from '../../resources/nimbus.png?asset'

const sessionSchema = z.object({
  id: z.uuid(),
  agent: z.enum(agentIds),
  project: z.string()
})
const alertSchema = z.object({
  id: z.uuid(),
  title: z.string().max(100),
  body: z.string().max(200)
})
const promptSchema = sessionSchema.extend({
  text: z.string().trim().min(1).max(100_000)
})

function setupBridge(window: BrowserWindow) {
  const sessions = new Map<string, Session>()
  const terminals = new Map<string, ClaudeTerminal>()
  const projects = new Map<string, Project>()
  const accounts = new Map<AgentId, AbortController>()
  const limitReads = new Map<MeteredAgent, { result: Promise<Limits>; cancel: AbortController }>()
  const limitsReadAt = new Map<MeteredAgent, number>()
  // Holding each notification keeps its click handler alive.
  const alerts = new Map<string, Notification>()
  let cliCheck: { controller: AbortController; promise: Promise<AgentSetup>; background: boolean } | undefined
  // Opening a folder trusts it. Only folders opened here can run agents.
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

  function runCliCheck(background: boolean): Promise<AgentSetup> {
    if (cliCheck && !cliCheck.controller.signal.aborted) {
      if (!background && cliCheck.background) {
        cliCheck.background = false
        return cliCheck.promise
      }
      if (background) return cliCheck.promise
      throw new Error('Already checking CLIs.')
    }
    const controller = new AbortController()
    if (!window.isDestroyed()) window.webContents.send('agent:setup-update', { checking: true })
    const promise = (async () => {
      try {
        const setup = await getAgentSetup({
          cwd: app.getPath('userData'),
          signal: controller.signal,
          onUpdate(update) {
            if (!controller.signal.aborted && !window.isDestroyed() && cliCheck?.controller === controller) {
              window.webContents.send('agent:setup-update', { setup: update, checking: true })
            }
          }
        })
        if (!window.isDestroyed() && cliCheck?.controller === controller) {
          window.webContents.send('agent:setup-update', controller.signal.aborted ? { checking: false } : { setup, checking: false })
        }
        return setup
      } catch (error) {
        if (!window.isDestroyed() && cliCheck?.controller === controller) {
          window.webContents.send('agent:setup-update', { checking: false })
        }
        throw error
      } finally {
        if (cliCheck?.controller === controller) cliCheck = undefined
      }
    })()
    cliCheck = { controller, promise, background }
    return promise
  }

  handle('workspace', async (): Promise<Workspace> => {
    const initial = await getAgentSetup()
    void runCliCheck(true).catch(() => {})
    return {
      projects: [...projects.values()],
      ...initial,
      checkingClis: true,
      platform: process.platform,
      version: app.getVersion(),
      scale: getScale()
    }
  })

  handle('app:link', (value: unknown) =>
    shell.openExternal(links[z.enum(['guide', 'security', 'issues']).parse(value)]))
  handle('app:scale', (value: unknown) => {
    saveScale(z.literal(scales).parse(value))
    applyScale(window)
  })

  // One read per agent at a time. Never opens a project, starts a conversation or sends a prompt.
  function getLimits(agent: MeteredAgent) {
    const running = limitReads.get(agent)
    if (running) return running.result
    const launch = getLaunch(agent)
    if (!launch) return Promise.resolve<Limits>({ state: 'failed' })
    const cancel = new AbortController()
    limitsReadAt.set(agent, Date.now())
    const result = readLimits(agent, launch, app.getPath('userData'), cancel.signal).finally(() => {
      if (limitReads.get(agent)?.cancel === cancel) limitReads.delete(agent)
    })
    limitReads.set(agent, { result, cancel })
    return result
  }
  async function updateLimits(id: AgentId, minAge = 0) {
    const agent = meteredAgents.find(item => item === id)
    if (!agent || window.isDestroyed() || Date.now() - (limitsReadAt.get(agent) ?? 0) < minAge) return
    const limits = await getLimits(agent)
    if (!window.isDestroyed()) window.webContents.send('agent:limits-update', agent, limits)
  }
  handle('agent:limits', (value: unknown) => getLimits(z.enum(meteredAgents).parse(value)))

  const agentSchema = z.enum(agentIds)
  handle('agent:check-clis', () => runCliCheck(false))
  handle('agent:cancel-check', () => cliCheck?.controller.abort())
  handle('agent:docs', (value: unknown) => shell.openExternal(value === 'claude-terminal'
    ? 'https://code.claude.com/docs/en/quickstart'
    : agents[agentSchema.parse(value)].docs))
  handle('agent:account', async (value: unknown, operation: unknown) => {
    const agent = agentSchema.parse(value)
    const action = z.enum(['check', 'login']).parse(operation)
    const launch = getLaunch(agent)
    if (!launch || accounts.has(agent)) return 'failed'
    const controller = new AbortController()
    accounts.set(agent, controller)
    try {
      // Account setup never opens a project, starts a conversation or sends a prompt.
      const state = await runAccountAction(agent, action, launch, app.getPath('userData'), controller.signal)
      // The new account has its own limits.
      if (action === 'login' && state === 'signed-in') void updateLimits(agent)
      return state
    } finally {
      if (accounts.get(agent) === controller) accounts.delete(agent)
    }
  })
  handle('agent:cancel', (value: unknown) => accounts.get(agentSchema.parse(value))?.abort())

  handle('terminal:open', async (value: unknown) => {
    const request = terminalRequest.parse(value)
    const { id, project } = request
    projectPath(project)
    if (sessions.has(id) || terminals.has(id)) throw new Error('Session already exists.')
    const terminal = new ClaudeTerminal()
    terminals.set(id, terminal)
    try {
      await terminal.open(request, data => {
        if (!window.isDestroyed() && terminals.get(id) === terminal) {
          window.webContents.send('terminal:data:' + id, data)
        }
      })
    } catch (error) {
      if (terminals.get(id) === terminal) terminals.delete(id)
      terminal.close()
      throw error
    }
  })
  handle('terminal:write', (id: unknown, data: unknown) => {
    terminals.get(z.uuid().parse(id))?.write(z.string().max(1_048_576).parse(data))
  })
  handle('terminal:resize', (id: unknown, size: unknown) => {
    terminals.get(z.uuid().parse(id))?.resize(terminalSize.parse(size))
  })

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
    if (terminals.has(id)) throw new Error('Session mismatch.')
    let session = sessions.get(id)
    if (!session) {
      const launch = getLaunch(agent)
      if (!launch) throw new Error('Agent unavailable. Check Settings → Agents for setup instructions.')
      session = new Session(agent, project, launch, update => {
        if (!window.isDestroyed() && sessions.get(id) === session) window.webContents.send('session:update', id, update)
      })
      sessions.set(id, session)
    }
    if (session.project !== project || session.agent !== agent) throw new Error('Session mismatch.')
    return session
  }

  const configuration = sessionSchema.extend({
    change: z.object({ setting: z.enum(['model', 'thought_level', 'mode']), value: z.string() }).optional()
  })
  handle('session:preload', async (value: unknown) => {
    const request = sessionSchema.parse(value)
    try {
      return await getSession(request).preload()
    } catch {
      return null
    }
  })
  handle('session:configure', async (value: unknown) => {
    const request = configuration.parse(value)
    return getSession(request).configure(request.change)
  })
  handle('session:prompt', async (value: unknown) => {
    const request = promptSchema.parse(value)
    try {
      return await getSession(request).prompt(request.text)
    } finally {
      void updateLimits(request.agent, 30_000)
    }
  })
  const answer = z.union([
    z.strictObject({ optionId: z.string() }),
    z.strictObject({ answers: z.record(z.string(), z.union([z.string(), z.boolean(), z.number(), z.array(z.string())])) }),
    z.null()
  ])
  handle('session:answer', (id: unknown, requestId: unknown, value: unknown) => {
    const session = sessions.get(z.uuid().parse(id))
    if (!session) throw new Error('Session unavailable.')
    session.answer(z.uuid().parse(requestId), answer.parse(value))
  })
  handle('session:notify', (value: unknown) => {
    const { id, title, body } = alertSchema.parse(value)
    if ((!sessions.has(id) && !terminals.has(id)) || window.isFocused() || !Notification.isSupported()) return
    alerts.get(id)?.close()
    const alert = new Notification({ title, body })
    alerts.set(id, alert)
    alert.on('click', () => {
      if (window.isDestroyed()) return
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      window.webContents.send('session:open', id)
    })
    alert.on('close', () => {
      if (alerts.get(id) === alert) alerts.delete(id)
    })
    alert.show()
  })
  handle('session:dismiss-notification', (id: unknown) => {
    const key = z.uuid().parse(id)
    alerts.get(key)?.close()
    alerts.delete(key)
  })
  handle('app:badge', (value: unknown) => {
    const count = z.int().min(0).max(999).parse(value)
    if (process.platform === 'darwin') app.setBadgeCount(count)
  })
  handle('session:cancel', (id: unknown) => sessions.get(z.uuid().parse(id))?.cancel())
  handle('session:park', (id: unknown) => {
    const key = z.uuid().parse(id)
    alerts.get(key)?.close()
    alerts.delete(key)
    return sessions.get(key)?.park() ?? false
  })
  handle('session:close', (id: unknown) => {
    const key = z.uuid().parse(id)
    sessions.get(key)?.close()
    sessions.delete(key)
    terminals.get(key)?.close()
    terminals.delete(key)
    alerts.get(key)?.close()
    alerts.delete(key)
  })

  function closeSessions() {
    cliCheck?.controller.abort()
    cliCheck = undefined
    for (const controller of accounts.values()) controller.abort()
    accounts.clear()
    for (const { cancel } of limitReads.values()) cancel.abort()
    limitReads.clear()
    limitsReadAt.clear()
    for (const alert of alerts.values()) alert.close()
    alerts.clear()
    for (const terminal of terminals.values()) terminal.close()
    terminals.clear()
    for (const session of sessions.values()) session.close()
    sessions.clear()
    if (process.platform === 'darwin') app.setBadgeCount(0)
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
  const { zoomFactor, ...chrome } = scaledWindow()
  const window = new BrowserWindow({
    title: 'Nimbus',
    icon,
    width: 1320,
    height: 860,
    minWidth: 780,
    minHeight: 600,
    backgroundColor: '#111216',
    titleBarStyle: 'hidden',
    ...chrome,
    show: false,
    webPreferences: {
      zoomFactor,
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  // Chromium remembers zoom per host in the profile, which would override the saved size.
  window.webContents.on('did-navigate', () => applyScale(window))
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
