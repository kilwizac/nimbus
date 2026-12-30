import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, Notification, shell } from 'electron'
import { basename, join, relative, isAbsolute } from 'node:path'
import { z } from 'zod'
import {
  agentIds, agents, links, scales,
  type AgentId, type AgentSetup, type Limits, type SessionKey, type Project,
  type Tool, type Workspace
} from '../shared/bridge'
import { getAgentSetup, getLaunch } from './agents'
import { runAccountAction } from './accounts'
import { attachmentsSchema, readDiff, readLink, searchFiles } from './attachments'
import { auditReview, buildHandoffCapsule, ThreadLedger, WorktreeManager } from './handoff'
import { applyScale, getScale, saveScale, scaledWindow } from './scale'
import { Session } from './session'
import { ClaudeTerminal, terminalRequest, terminalSize } from './terminal'
import { checkForUpdate, getUpdate, installUpdate, startUpdates } from './updates'
import { readLimits } from './usage'
import icon from '../../resources/nimbus.png?asset'

const sessionSchema = z.object({
  id: z.uuid(),
  agent: z.enum(agentIds),
  project: z.string(),
  threadId: z.uuid().optional(),
  readOnly: z.boolean().optional()
})
const alertSchema = z.object({
  id: z.uuid(),
  title: z.string().max(100),
  body: z.string().max(200)
})
const gitSnapshotSchema = z.object({
  isRepo: z.boolean(),
  branch: z.string().max(300).optional(),
  changedFiles: z.array(z.string().max(1_000)).max(200),
  diffStat: z.string().max(10_000),
  diffExcerpt: z.string().max(50_000)
})
const contextSchema = z.object({
  mode: z.enum(['relay', 'cold-read', 'full']),
  summary: z.string().max(20_000).optional(),
  git: gitSnapshotSchema.optional(),
  decisions: z.array(z.string().max(1_000)).max(50).optional(),
  negativeSpace: z.array(z.string().max(1_000)).max(50).optional(),
  transcript: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    agent: z.enum(agentIds).optional(),
    text: z.string().max(20_000)
  })).max(100).optional(),
  attachedThreads: z.array(z.object({
    title: z.string().max(300),
    agents: z.array(z.enum(agentIds)).max(10),
    summary: z.string().max(10_000),
    touchedFiles: z.array(z.string().max(1_000)).max(100)
  })).max(20).optional(),
  readOnly: z.boolean().optional()
})
const messageSchema = z.object({
  id: z.uuid(),
  text: z.string().trim().max(100_000),
  attachments: attachmentsSchema.optional()
})
const hasContent = ({ text, attachments }: Pick<z.infer<typeof messageSchema>, 'text' | 'attachments'>) =>
  !!text || !!attachments?.length
const steerSchema = messageSchema.refine(hasContent)
const promptSchema = messageSchema.extend({
  ...sessionSchema.shape,
  context: contextSchema.optional()
}).refine(hasContent)
const handoffPrepareSchema = z.object({
  threadId: z.uuid(),
  project: z.string(),
  sourceSessionIds: z.array(z.uuid()).max(50),
  sourceTitle: z.string().max(300),
  sourceAgents: z.array(z.enum(agentIds)).max(10),
  targetAgent: z.enum(agentIds).optional(),
  fromMessageId: z.string().max(200).optional(),
  fallbackMessages: z.array(z.object({
    id: z.string().max(200),
    type: z.enum(['user', 'text', 'error', 'status', 'tool', 'plan']),
    agent: z.enum(agentIds).optional(),
    text: z.string().max(20_000),
    toolStatus: z.string().max(100).optional(),
    locations: z.array(z.string().max(1_000)).max(100).optional()
  })).max(300).optional()
})
const forkSessionSchema = z.object({
  sourceSessionId: z.uuid(),
  newSessionId: z.uuid(),
  agent: z.enum(agentIds),
  project: z.string(),
  threadId: z.uuid().optional()
})
const auditReviewSchema = z.object({
  sessionId: z.uuid(),
  requestId: z.uuid(),
  reviewerAgent: z.enum(agentIds),
  project: z.string(),
  tool: z.object({
    toolCallId: z.string().max(300)
  }).passthrough()
})

function setupBridge(window: BrowserWindow) {
  const sessions = new Map<string, Session>()
  const terminals = new Map<string, ClaudeTerminal>()
  const projects = new Map<string, Project>()
  const sessionThreads = new Map<string, string>()
  const knownThreads = new Set<string>()
  const ledger = new ThreadLedger()
  const worktrees = new WorktreeManager()
  const accounts = new Map<AgentId, AbortController>()
  const limitReads = new Map<AgentId, { result: Promise<Limits>; cancel: AbortController }>()
  const limitsReadAt = new Map<AgentId, number>()
  // Off until the renderer passes on the user's choice, so nothing here can read Claude's limits first.
  let claudeLimits = false
  // Holding each notification keeps its click handler alive.
  const alerts = new Map<string, Notification>()
  let cliCheck: { controller: AbortController; promise: Promise<AgentSetup>; background: boolean } | undefined
  // Opening a folder trusts it. Only folders opened here (or Nimbus-created worktrees) can run agents.
  function addProject(path: string) {
    const project = { name: basename(path) || path, path }
    projects.set(path, project)
    return project
  }
  if (!app.isPackaged) addProject(app.getAppPath())

  function projectPath(value: unknown) {
    if (typeof value !== 'string' || (!projects.has(value) && !worktrees.has(value))) {
      throw new Error('Open this project first.')
    }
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
      scale: getScale(),
      update: getUpdate()
    }
  })

  handle('app:link', (value: unknown) =>
    shell.openExternal(links[z.enum(['guide', 'security', 'issues', 'releases']).parse(value)]))
  handle('app:scale', (value: unknown) => {
    saveScale(z.literal(scales).parse(value))
    applyScale(window)
  })
  handle('update:check', () => checkForUpdate())
  handle('update:install', () => installUpdate())

  // One read per agent at a time. Never opens a project or sends a prompt.
  function getLimits(agent: AgentId) {
    if (agent === 'claude' && !claudeLimits) return Promise.resolve<Limits>({ state: 'unsupported' })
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
  async function updateLimits(agent: AgentId, minAge = 0) {
    if (agent === 'claude' && !claudeLimits) return
    if (window.isDestroyed() || Date.now() - (limitsReadAt.get(agent) ?? 0) < minAge) return
    const limits = await getLimits(agent)
    if (!window.isDestroyed()) window.webContents.send('agent:limits-update', agent, limits)
  }
  handle('agent:limits', (value: unknown) => getLimits(z.enum(agentIds).parse(value)))
  handle('agent:claude-limits', (value: unknown) => {
    claudeLimits = z.boolean().parse(value)
    if (claudeLimits) return
    limitReads.get('claude')?.cancel.abort()
    limitReads.delete('claude')
    limitsReadAt.delete('claude')
  })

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
      if (action === 'login' && (state === 'signed-in' || state === 'subscription')) void updateLimits(agent)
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

  handle('project:search', (project: unknown, query: unknown) =>
    searchFiles(projectPath(project), z.string().max(1_000).parse(query)))
  handle('project:diff', (project: unknown) => readDiff(projectPath(project)))
  handle('project:link', (project: unknown, link: unknown) =>
    readLink(projectPath(project), z.string().trim().max(2_000).parse(link), (url, init) => net.fetch(url, init)))

  function getSession({ id, agent, project, threadId, readOnly }: SessionKey) {
    projectPath(project)
    if (terminals.has(id)) throw new Error('Session mismatch.')
    if (threadId) {
      sessionThreads.set(id, threadId)
      knownThreads.add(threadId)
    }
    let session = sessions.get(id)
    if (!session) {
      const launch = getLaunch(agent)
      if (!launch) throw new Error('Agent unavailable. Check Settings → Agents for setup instructions.')
      session = new Session(agent, project, launch, update => {
        if (sessions.get(id) === session) ledger.recordUpdate(id, agent, update)
        if (!window.isDestroyed() && sessions.get(id) === session) window.webContents.send('session:update', id, update)
      })
      sessions.set(id, session)
    }
    if (session.project !== project || session.agent !== agent) throw new Error('Session mismatch.')
    if (readOnly !== undefined) session.configureOptions({ readOnly })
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
    const session = getSession(request)
    session.configureOptions({ readOnly: !!request.readOnly })
    ledger.recordPrompt(request.id, request.agent, request.text)
    try {
      const outcome = await session.prompt(request.text, request.context, request.attachments)
      if (outcome) ledger.recordOutcome(request.id, outcome)
      return outcome
    } finally {
      void updateLimits(request.agent, 30_000)
    }
  })
  handle('session:steer', async (value: unknown) => {
    const { id, text, attachments } = steerSchema.parse(value)
    const session = sessions.get(id)
    const added = !!session && await session.steer(text, attachments)
    if (added) ledger.recordPrompt(id, session.agent, text)
    return added
  })
  const answer = z.union([
    z.strictObject({ optionId: z.string() }),
    z.strictObject({ answers: z.record(z.string(), z.union([z.string(), z.boolean(), z.number(), z.array(z.string())])) }),
    z.null()
  ])
  handle('session:answer', (id: unknown, requestId: unknown, value: unknown) => {
    const sessionId = z.uuid().parse(id)
    const reqId = z.uuid().parse(requestId)
    const parsedAnswer = answer.parse(value)
    const session = sessions.get(sessionId)
    if (!session) throw new Error('Session unavailable.')
    session.answer(reqId, parsedAnswer)
    ledger.recordReviewAnswer(sessionId, reqId, parsedAnswer)
  })
  handle('handoff:prepare', async (value: unknown) => {
    const request = handoffPrepareSchema.parse(value)
    projectPath(request.project)
    knownThreads.add(request.threadId)
    const canNativeFork = request.sourceSessionIds.some(sessionId => {
      const session = sessions.get(sessionId)
      if (!session || !session.canFork || !session.acpSessionId) return false
      return !request.targetAgent || session.agent === request.targetAgent
    })
    return buildHandoffCapsule(ledger, request, canNativeFork)
  })
  handle('session:fork', async (value: unknown) => {
    const request = forkSessionSchema.parse(value)
    projectPath(request.project)
    const source = sessions.get(request.sourceSessionId)
    if (!source) return { forked: false, reason: 'Source session is not active.' }
    if (sessions.has(request.newSessionId) || terminals.has(request.newSessionId)) {
      return { forked: false, reason: 'Target session already exists.' }
    }
    if (source.project !== request.project || source.agent !== request.agent) {
      return { forked: false, reason: 'Native fork requires the same project and agent.' }
    }
    const launch = getLaunch(request.agent)
    if (!launch) return { forked: false, reason: 'Agent unavailable.' }
    if (request.threadId) {
      sessionThreads.set(request.newSessionId, request.threadId)
      knownThreads.add(request.threadId)
    }
    const target = new Session(request.agent, request.project, launch, update => {
      if (sessions.get(request.newSessionId) === target) ledger.recordUpdate(request.newSessionId, request.agent, update)
      if (!window.isDestroyed() && sessions.get(request.newSessionId) === target) {
        window.webContents.send('session:update', request.newSessionId, update)
      }
    })
    sessions.set(request.newSessionId, target)
    const result = await target.forkFrom(source)
    if (!result.forked) {
      sessions.delete(request.newSessionId)
      sessionThreads.delete(request.newSessionId)
      ledger.clearSession(request.newSessionId)
      target.close()
    }
    return result
  })
  handle('handoff:audit', async (value: unknown) => {
    const request = auditReviewSchema.parse(value)
    projectPath(request.project)
    const launch = getLaunch(request.reviewerAgent)
    if (!launch) return { agent: request.reviewerAgent, verdict: 'caution', summary: 'Reviewer agent is unavailable.' }
    return auditReview(launch, request.reviewerAgent, request.project, request.tool as unknown as Tool)
  })
  handle('app:copy', (value: unknown) => {
    clipboard.writeText(z.string().max(200_000).parse(value))
  })
  handle('worktree:create', async (project: unknown, label: unknown) => {
    const parentProject = projectPath(project)
    return worktrees.createWorktree(parentProject, z.string().max(100).parse(label))
  })
  handle('worktree:diff', async (worktreePath: unknown) => {
    const path = z.string().max(1_000).parse(worktreePath)
    if (!worktrees.has(path)) throw new Error('Worktree not found.')
    return worktrees.diffWorktree(path)
  })
  handle('worktree:apply', async (worktreePath: unknown) => {
    const path = z.string().max(1_000).parse(worktreePath)
    if (!worktrees.has(path)) throw new Error('Worktree not found.')
    return worktrees.applyWorktree(path)
  })
  handle('worktree:discard', async (worktreePath: unknown) => {
    const path = z.string().max(1_000).parse(worktreePath)
    if (!worktrees.has(path)) return
    await worktrees.discardWorktree(path)
  })
  handle('session:notify', (value: unknown) => {
    const { id, title, body } = alertSchema.parse(value)
    if ((!sessions.has(id) && !terminals.has(id) && !knownThreads.has(id)) || window.isFocused() || !Notification.isSupported()) return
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
    sessionThreads.delete(key)
    ledger.clearSession(key)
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
    claudeLimits = false
    for (const alert of alerts.values()) alert.close()
    alerts.clear()
    for (const terminal of terminals.values()) terminal.close()
    terminals.clear()
    for (const session of sessions.values()) session.close()
    sessions.clear()
    sessionThreads.clear()
    knownThreads.clear()
    ledger.clearAll()
    void worktrees.cleanupAll()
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
  void startUpdates(status => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('update:status', status)
  })
  app.on('activate', () => {
    if (!BrowserWindow.getAllWindows().length) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
