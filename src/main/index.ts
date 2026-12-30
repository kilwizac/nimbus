import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, Notification, shell } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { basename, join, relative, isAbsolute } from 'node:path'
import { z } from 'zod'
import {
  agentIds, agents, links, scales,
  type AgentId, type AgentSetup, type ForkSessionResult, type ImportedSession, type Limits, type PastSession,
  type PastSessions, type SavedHistory, type SavedThread, type SessionKey, type SessionUpdate, type Project,
  type Tool, type Workspace
} from '../shared/bridge'
import { getAgentSetup, getLaunch } from './agents'
import { runAccountAction } from './accounts'
import { attachmentsSchema, readDiff, readLink, searchFiles } from './attachments'
import { Checkpoints } from './checkpoints'
import { auditReview, buildHandoffCapsule, ThreadLedger, WorktreeManager } from './handoff'
import { History, homeDraft, type SavedSession } from './history'
import { listPastSessions } from './past'
import { reviewChanges } from './review'
import { applyScale, getScale, rememberBounds, savedBounds, saveScale, scaledWindow } from './scale'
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
const rewindSchema = sessionSchema.extend({
  newSessionId: z.uuid(),
  cursor: z.object({ session: z.string().max(300), id: z.string().max(1_000) }).optional()
})
const savedThreadSchema = z.object({
  id: z.uuid(),
  sessionIds: z.array(z.uuid()).max(50),
  data: z.string()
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

const versions = { from: z.string().regex(/^[0-9a-f]{40,64}$/), to: z.string().regex(/^[0-9a-f]{40,64}$/) }
const changesSchema = z.object({ threadId: z.uuid(), project: z.string() })
const changedFileSchema = changesSchema.extend({ ...versions, path: z.string().max(4_000), oldPath: z.string().max(4_000).optional() })
const rejectSchema = changesSchema.extend({ ...versions, path: z.string().max(4_000), hunk: z.string().max(100).optional() })
const changeReviewSchema = changesSchema.extend({ ...versions, id: z.uuid(), reviewer: z.enum(agentIds) })
const resolutionSchema = z.object({
  version: z.string().max(200),
  files: z.record(z.string(), z.union([z.enum(['project', 'worktree']), z.array(z.string().max(2_000_000)).max(10_000)]))
})

function setupBridge(window: BrowserWindow) {
  const sessions = new Map<string, Session>()
  const terminals = new Map<string, ClaudeTerminal>()
  const projects = new Map<string, Project>()
  const sessionThreads = new Map<string, string>()
  const knownThreads = new Set<string>()
  const ledger = new ThreadLedger()
  const history = new History(join(app.getPath('userData'), 'history'))
  const worktrees = new WorktreeManager(join(app.getPath('userData'), 'worktrees'), history.worktrees,
    saved => history.saveWorktrees(saved))
  const checkpoints = new Checkpoints(join(app.getPath('userData'), 'checkpoints'))
  const changeReviews = new Map<string, AbortController>()
  // How to pick up each session that was saved in an earlier run.
  const savedSessions = new Map<string, SavedSession>()
  // What each agent last listed. Only these can be imported.
  const pastSessions = new Map<AgentId, PastSession[]>()
  const accounts = new Map<AgentId, AbortController>()
  const limitReads = new Map<AgentId, { result: Promise<Limits>; cancel: AbortController }>()
  const limitsReadAt = new Map<AgentId, number>()
  // Off until the renderer passes on the user's choice, so nothing here can read Claude's limits first.
  let claudeLimits = false
  // Holding each notification keeps its click handler alive.
  const alerts = new Map<string, Notification>()
  let cliCheck: { controller: AbortController; promise: Promise<AgentSetup>; background: boolean } | undefined
  // Opening a folder trusts it, until it's removed in Settings. Only folders opened here (or
  // Nimbus-created worktrees) can run agents.
  function addProject(path: string) {
    const project = { name: basename(path) || path, path }
    projects.set(path, project)
    return project
  }
  for (const path of history.projects) addProject(path)
  if (!app.isPackaged && !projects.has(app.getAppPath())) addProject(app.getAppPath())

  // Keeps the folders used last at the top of the list.
  function useProject(path: string) {
    if (!projects.has(path)) return
    try {
      history.useProject(path)
    } catch {
      // The folder still works. It just isn't remembered.
    }
  }

  function projectPath(value: unknown) {
    if (typeof value !== 'string' || (!projects.has(value) && !worktrees.has(value))) {
      throw new Error('Open this project first.')
    }
    return value
  }

  // Changing files under a running agent would confuse it, and make the change part of its turn.
  function requireIdle(project: string) {
    if ([...sessions.values()].some(session => session.project === project && session.running)) {
      throw new Error('An agent is working in this folder. Wait for it to finish, or stop it first.')
    }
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
      projects: [...projects.values()].filter(project => existsSync(project.path)),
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
    if (result.canceled) return null
    const project = addProject(result.filePaths[0])
    useProject(project.path)
    return project
  })
  handle('project:use', (value: unknown) => useProject(z.string().parse(value)))
  // Returns the sessions that can't be resumed if the folder is opened again.
  handle('project:forget', (value: unknown) => {
    const path = z.string().parse(value)
    if ([...sessions.values()].some(session => session.project === path && session.running)) {
      throw new Error('An agent is still working in this folder. Stop it first.')
    }
    history.forgetProject(path)
    projects.delete(path)
    const lost: string[] = []
    for (const [id, session] of sessions) {
      if (session.project !== path) continue
      const saved = session.saved
      savedSessions.set(id, saved)
      if (!saved.sessionId) lost.push(id)
      sessions.delete(id)
      session.close()
    }
    return lost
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

  function createSession(id: string, agent: AgentId, project: string, saved?: SavedSession) {
    const launch = getLaunch(agent)
    if (!launch) throw new Error('Agent unavailable. Check Settings → Agents for setup instructions.')
    const session: Session = new Session(agent, project, launch, (update: SessionUpdate) => {
      if (sessions.get(id) !== session) return
      ledger.recordUpdate(id, agent, update)
      if (!window.isDestroyed()) window.webContents.send('session:update', id, update)
    }, saved)
    return session
  }

  function getSession({ id, agent, project, threadId, readOnly }: SessionKey) {
    projectPath(project)
    if (terminals.has(id)) throw new Error('Session mismatch.')
    if (threadId) {
      sessionThreads.set(id, threadId)
      knownThreads.add(threadId)
    }
    let session = sessions.get(id)
    if (!session) {
      const saved = savedSessions.get(id)
      session = createSession(id, agent, project, saved?.agent === agent && saved.project === project ? saved : undefined)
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
    useProject(request.project)
    const threadId = request.threadId ?? request.id
    const turn = randomUUID()
    const update = (value: SessionUpdate) => {
      if (sessions.get(request.id) === session && !window.isDestroyed()) window.webContents.send('session:update', request.id, value)
    }
    const note = checkpoints.note(threadId)
    const ready = checkpoints.begin(threadId, turn, request).then(problem => { if (problem) update({ type: 'status', text: problem }) })
    let sent = true
    try {
      const outcome = await session.prompt(request.text, request.context, request.attachments, { ready, note })
      sent = outcome !== 'unsent'
      if (outcome) ledger.recordOutcome(request.id, outcome)
      return outcome
    } finally {
      void updateLimits(request.agent, 30_000)
      await ready
      // The turn isn't over until its files are captured. The next one can't start before that.
      const changes = await checkpoints.finish(threadId, turn, sent)
      if (changes) update({ type: 'changes', turn: changes })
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
  handle('session:rewind', async (value: unknown): Promise<ForkSessionResult> => {
    const request = rewindSchema.parse(value)
    const { id, newSessionId, agent, project, threadId, cursor } = request
    projectPath(project)
    if (sessions.has(newSessionId) || terminals.has(newSessionId)) throw new Error('Session already exists.')
    const saved = sessions.get(id)?.saved ?? savedSessions.get(id)
    // The same settings, but not the same conversation.
    const settings: SavedSession = { agent, project, choices: saved?.choices ?? {} }
    if (threadId) {
      sessionThreads.set(newSessionId, threadId)
      knownThreads.add(threadId)
    }
    const add = () => {
      const session = createSession(newSessionId, agent, project, settings)
      if (request.readOnly) session.configureOptions({ readOnly: true })
      sessions.set(newSessionId, session)
      return session
    }
    const session = add()
    if (!cursor) return { forked: false }
    const result = await session.fork(cursor.session, cursor.id)
    // Closed while the agent was working on it.
    if (sessions.get(newSessionId) !== session) return { forked: false, reason: 'Session closed.' }
    if (!result.forked) {
      sessions.delete(newSessionId)
      session.close()
      add()
    }
    return result
  })
  handle('session:rename', async (id: unknown, title: unknown) => {
    await sessions.get(z.uuid().parse(id))?.rename(z.string().trim().min(1).max(200).parse(title))
  })
  handle('handoff:audit', async (value: unknown) => {
    const request = auditReviewSchema.parse(value)
    projectPath(request.project)
    const launch = getLaunch(request.reviewerAgent)
    if (!launch) return { agent: request.reviewerAgent, verdict: 'caution', summary: 'Reviewer agent is unavailable.' }
    return auditReview(launch, request.reviewerAgent, request.project, request.tool as unknown as Tool)
  })
  handle('app:copy', (value: unknown) => clipboard.writeText(z.string().max(20_000_000).parse(value)))

  function sessionsOf(thread: SavedThread) {
    const saved: Record<string, SavedSession> = {}
    for (const id of thread.sessionIds) {
      const session = sessions.get(id)?.saved ?? savedSessions.get(id)
      if (session) saved[id] = session
    }
    return saved
  }
  handle('history:load', (): SavedHistory => {
    const { saved, unreadable, ids } = history.load()
    checkpoints.prune(new Set(ids))
    savedSessions.clear()
    for (const file of saved) {
      knownThreads.add(file.thread.id)
      for (const [id, session] of Object.entries(file.sessions)) savedSessions.set(id, session)
    }
    return {
      threads: saved.map(file => file.thread), unreadable, draft: history.draft,
      resumable: [...savedSessions].filter(([, session]) => session.sessionId).map(([id]) => id)
    }
  })
  handle('history:save', async (value: unknown) => {
    const thread = savedThreadSchema.parse(value)
    await history.save(thread.id, sessionsOf(thread), thread.data)
  })
  handle('history:delete', async (value: unknown) => {
    const id = z.uuid().parse(value)
    history.delete(id)
    await checkpoints.delete(id)
  })
  handle('history:draft', (value: unknown) => history.saveDraft(homeDraft.parse(value)))
  // Answers a blocking call, so the window can't close before its last changes are saved.
  const flush = (event: Electron.IpcMainEvent, threads: unknown, draft: unknown) => {
    event.returnValue = null
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) return
    for (const value of Array.isArray(threads) ? threads : []) {
      try {
        const thread = savedThreadSchema.parse(value)
        history.saveNow(thread.id, sessionsOf(thread), thread.data)
      } catch {
        // One thread that can't be saved shouldn't cost the others.
      }
    }
    try {
      history.saveDraft(homeDraft.parse(draft))
    } catch {
      // Nothing else to do as the window closes.
    }
  }
  ipcMain.on('history:flush', flush)

  handle('history:past', async (value: unknown): Promise<PastSessions> => {
    const agent = z.enum(agentIds).parse(value)
    const launch = getLaunch(agent)
    if (!launch) return { state: 'failed' }
    const result = await listPastSessions(launch, app.getPath('userData'))
    if (result.state !== 'ready') return result
    const open = new Map<string, string>()
    for (const [id, saved] of savedSessions) if (saved.agent === agent && saved.sessionId) open.set(saved.sessionId, id)
    for (const [id, { saved }] of sessions) if (saved.agent === agent && saved.sessionId) open.set(saved.sessionId, id)
    const found = result.sessions.map(session => ({ ...session, openAs: open.get(session.id) }))
    pastSessions.set(agent, found)
    return { state: 'ready', sessions: found }
  })
  handle('history:import', async (value: unknown): Promise<ImportedSession | null> => {
    const { id, agent, past: pastId } = z.object({ id: z.uuid(), agent: z.enum(agentIds), past: z.string() }).parse(value)
    const past = pastSessions.get(agent)?.find(session => session.id === pastId)
    if (!past) throw new Error('This session is no longer in the list. Refresh it and try again.')
    if (sessions.has(id) || terminals.has(id)) throw new Error('Session already exists.')
    const { path } = past.project
    if (!existsSync(path)) throw new Error('This session’s folder no longer exists: ' + path)
    if (!projects.has(path)) {
      const { response } = await dialog.showMessageBox(window, {
        type: 'question', buttons: ['Open folder', 'Cancel'], defaultId: 0, cancelId: 1,
        message: 'Open this session’s folder?',
        detail: path + '\n\nOnly open folders you trust. Agents can start in an open folder without asking again.'
      })
      if (response !== 0) return null
      addProject(path)
    }
    const session = createSession(id, agent, path)
    sessions.set(id, session)
    try {
      const loaded = await session.load(past.id)
      useProject(path)
      return { project: projects.get(path)!, title: past.title, ...loaded }
    } catch (error) {
      sessions.delete(id)
      session.close()
      throw error
    }
  })
  handle('history:export', async (name: unknown, text: unknown) => {
    const content = z.string().parse(text)
    // Windows doesn't allow these in a file name.
    const file = z.string().parse(name).replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '')
    const { canceled, filePath } = await dialog.showSaveDialog(window, {
      title: 'Export transcript', defaultPath: join(app.getPath('documents'), (file || 'Transcript') + '.md'),
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    })
    if (canceled || !filePath) return false
    await writeFile(filePath, content, 'utf8')
    return true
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
  handle('worktree:apply', async (worktreePath: unknown, resolution: unknown) => {
    const { path, parentProject } = worktrees.get(z.string().max(1_000).parse(worktreePath))
    requireIdle(parentProject)
    return worktrees.applyWorktree(path, resolutionSchema.optional().parse(resolution))
  })
  handle('worktree:discard', async (worktreePath: unknown) => {
    const path = z.string().max(1_000).parse(worktreePath)
    if (!worktrees.has(path)) return
    await worktrees.discardWorktree(path)
  })
  handle('changes:read', async (value: unknown) => {
    const request = changesSchema.extend({ turn: z.uuid().optional() }).parse(value)
    const project = projectPath(request.project)
    return checkpoints.changes(request, worktrees.has(project) ? await worktrees.baseOf(worktrees.get(project)) : undefined)
  })
  handle('changes:file', (value: unknown) => {
    const request = changedFileSchema.parse(value)
    return checkpoints.file(request.threadId, projectPath(request.project), request)
  })
  handle('changes:toggle', (threadId: unknown, id: unknown) =>
    checkpoints.toggle(z.uuid().parse(threadId), z.uuid().parse(id), project => requireIdle(projectPath(project))))
  handle('changes:reject', (value: unknown) => {
    const request = rejectSchema.parse(value)
    requireIdle(projectPath(request.project))
    return checkpoints.reject(request)
  })
  handle('changes:review', async (value: unknown) => {
    const { id, threadId, project, from, to, reviewer } = changeReviewSchema.parse(value)
    projectPath(project)
    const launch = getLaunch(reviewer)
    if (!launch) throw new Error('Agent unavailable. Check Settings → Agents for setup instructions.')
    const controller = new AbortController()
    changeReviews.set(id, controller)
    try {
      const files = await checkpoints.show(threadId, project, from, to)
      return await reviewChanges(launch, reviewer, project, files, controller.signal)
    } finally {
      changeReviews.delete(id)
      void updateLimits(reviewer, 30_000)
    }
  })
  handle('changes:cancel-review', (id: unknown) => changeReviews.get(z.uuid().parse(id))?.abort())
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
    savedSessions.delete(key)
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
    for (const controller of changeReviews.values()) controller.abort()
    changeReviews.clear()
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
    savedSessions.clear()
    pastSessions.clear()
    if (process.platform === 'darwin') app.setBadgeCount(0)
  }
  window.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) closeSessions()
  })
  window.webContents.on('render-process-gone', closeSessions)
  window.on('closed', () => {
    closeSessions()
    for (const name of channels) ipcMain.removeHandler(name)
    ipcMain.off('history:flush', flush)
  })
}

function createWindow() {
  const { zoomFactor, ...chrome } = scaledWindow()
  const { bounds, maximized } = savedBounds()
  const window = new BrowserWindow({
    title: 'Nimbus',
    icon,
    width: 1320,
    height: 860,
    ...bounds,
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
  window.once('ready-to-show', () => {
    if (maximized) window.maximize()
    window.show()
  })
  rememberBounds(window)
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
