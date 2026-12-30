<script lang="ts">
  import { onMount, tick } from 'svelte'
  import {
    Archive, ArchiveRestore, BookOpen, Bug, Copy, GitBranch, GitPullRequest, LoaderCircle, PanelLeft, X
  } from '@lucide/svelte'
  import {
    agentIds, agentInstalled, chatAvailable,
    type AgentId, type AgentSetupUpdate, type Configuration, type ContextMode, type HandoffCapsule,
    type PromptContextPayload, type PromptOutcome, type Workspace, type WorktreeInfo
  } from '../../shared/bridge'
  import {
    activeSession, agents, append, canArchive, contextModes, ensureSessions, errorText, findThreadBySession,
    formatCapsuleMarkdown, hasContent, highestAttention, isRunning, isSettledForArchive, needsContextBridge, nextContextMode,
    plainOutput, summarizeThreadForAttachment, threadParticipants, threadSessionIds, threadState,
    threadStatusLabel, turnCount, type Draft, type QueuedMessage, type Thread, type ThreadNavigation
  } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import BlackboardPanel from './BlackboardPanel.svelte'
  import ClaudeTerminal from './ClaudeTerminal.svelte'
  import Composer, { type OutputSource } from './Composer.svelte'
  import Conversation from './Conversation.svelte'
  import Dialog from './Dialog.svelte'
  import HandoffDialog, { type HandoffConfirmOptions } from './HandoffDialog.svelte'
  import ProjectPicker from './ProjectPicker.svelte'
  import { preferences, setPreference } from './preferences.svelte'
  import ReviewCard from './ReviewCard.svelte'
  import SessionMenu from './SessionMenu.svelte'
  import Settings from './Settings.svelte'
  import Sidebar from './Sidebar.svelte'
  import { applyLimits, limitNotice, selectedModel, watchLimits } from './usage.svelte'
  import UpdateButton from './UpdateButton.svelte'
  import UsagePanel from './UsagePanel.svelte'
  import Wordmark from './Wordmark.svelte'

  type Panel = 'Threads' | 'Settings' | 'Close session' | 'Hand off'
  const starters = [
    { name: 'Explore codebase', icon: BookOpen, prompt: 'Walk me through the project structure and explain how the main pieces fit together.' },
    { name: 'Review changes', icon: GitPullRequest, prompt: 'Review the current changes for bugs, regressions, and missing tests.' },
    { name: 'Find bugs', icon: Bug, prompt: 'Look for likely bugs in this project. Explain the most important ones with file references.' }
  ]

  const api = window.nimbus
  let sidebar = $state(true)
  let panel = $state<Panel>()
  let setupAgent = $state<AgentId>()
  let showPrompts = $state(false)
  let query = $state('')
  let error = $state('')
  let workspace = $state<Workspace>()
  let path = $state('')
  let threads = $state<Thread[]>([])
  let activeThreads = $derived(threads.filter(t => !t.archived))
  let archivedThreads = $derived(threads.filter(t => t.archived))
  // The Threads dialog is newest first. Append new shortcuts at the bottom of the rail.
  let rail = $derived(activeThreads.toReversed())
  let navigation = $state.raw<ThreadNavigation>()
  let terminalCount = 0
  let active = $state<Thread>()
  let closing = $state<Thread>()
  let windowFocused = $state(typeof document !== 'undefined' ? document.hasFocus() : true)
  let undoArchive = $state<{ threads: Thread[]; message: string }>()
  let undoTimer: ReturnType<typeof setTimeout> | undefined
  let undoPaused = false
  const makeDraft = (agent: AgentId): Draft => ({ id: crypto.randomUUID(), draft: '', agent })
  let drafts = $state<Record<AgentId, Draft>>({
    codex: makeDraft('codex'),
    claude: makeDraft('claude'),
    antigravity: makeDraft('antigravity')
  })
  let draftAgent = $state<AgentId>(preferences.defaultAgent)
  let draft = $derived(drafts[draftAgent])
  let pickedAgent = false
  let draftProject = ''
  let checkingClis = $state(false)
  const preloaded = new Set<string>()
  const pendingHandoffContexts = new Map<string, PromptContextPayload>()
  let handoffToken = 0
  let composer = $state<Composer>()
  const terminalViews = $state<Record<string, ClaudeTerminal | undefined>>({})
  // Sent messages, oldest first. Kept only until the window closes, like conversations.
  let history = $state.raw<string[]>([])
  let updateButton = $state<UpdateButton>()
  let current = $derived(active ?? draft)
  let project = $derived(active?.project ?? workspace?.projects.find(p => p.path === path))
  let running = $derived(activeThreads.filter(t => t.busy).length)
  let waiting = $derived(activeThreads.filter(t => threadState(t) === 'waiting').length)
  let settled = $derived(activeThreads.filter(isSettledForArchive))
  let hiddenAttention = $derived(!sidebar ? highestAttention(activeThreads) : undefined)
  let mac = $derived(workspace?.platform === 'darwin')
  let revealLabel = $derived(mac ? 'Show in Finder' : 'Show in Explorer')
  let modifier = $derived(mac ? '⌘' : 'Ctrl')
  let usageOpen = $state(false)
  let blackboardOpen = $state(false)
  let menuOpen = $state(false)
  let handoffSource = $state<Thread>()
  let handoffFromMessageId = $state<string>()
  let handoffCapsule = $state<HandoffCapsule>()
  let handoffLoading = $state(false)
  let handoffError = $state('')
  let worktreeBusy = $state(false)
  let worktreeMessage = $state<{ text: string; tone: 'ok' | 'warn' }>()
  // The model each agent would use next: the open session's, or the newest one that has started.
  let models = $derived({ codex: modelFor('codex'), claude: modelFor('claude'), antigravity: modelFor('antigravity') })
  let otherAvailableAgents = $derived(
    workspace ? agentIds.filter(a => a !== current.agent && chatAvailable(workspace!.launchers[a])) : []
  )
  let notice = $derived(active?.settings || (workspace && agentInstalled(workspace.launchers[current.agent]))
    ? limitNotice(current.agent, selectedModel(current.settings), otherAvailableAgents) : undefined)
  // Worth showing only once there's little room left. The session menu always has the numbers.
  let contextUsed = $derived(active?.usage && active.usage.size > 0 ? Math.round(active.usage.used / active.usage.size * 100) : 0)
  let matchingThreads = $derived([...activeThreads, ...archivedThreads].filter(t => matchesSearch(t, query)))
  let matchingStarters = $derived(!active && (query.trim() || !threads.length)
    ? starters.filter(s => s.name.toLowerCase().includes(query.trim().toLowerCase())) : [])
  let activeParticipants = $derived(active && !active.terminal ? threadParticipants(active) : [])
  // Only while there's still a choice to make. Once the message is sent, the thread shows what was used.
  let contextMode = $derived(active && !active.busy && needsContextBridge(active, active.agent) ? nextContextMode(active) : undefined)
  let attachableThreads = $derived(
    threads
      .filter(t => !t.terminal && t !== active && !active?.attachedThreads?.some(a => a.threadId === t.id))
      .map(t => ({ id: t.id, title: t.title, agents: threadParticipants(t), project: t.project.name }))
  )
  let reviewOtherAgents = $derived.by(() => {
    const rev = active?.reviews?.[0]
    if (!workspace || !active || !rev) return []
    const requester = rev.agent ?? active.agent
    return agentIds.filter(a => a !== requester && chatAvailable(workspace!.launchers[a]))
  })
  let handoffRecommendedAgent = $derived.by(() => {
    if (!workspace || !handoffSource || handoffSource.terminal || handoffSource.agent === 'claude') return undefined
    const { launchers } = workspace
    return limitNotice(handoffSource.agent, selectedModel(handoffSource.settings), agentIds.filter(a => chatAvailable(launchers[a])))?.switchTo
  })

  $effect(() => {
    if (workspace) void api.setBadge(waiting).catch(() => {})
  })

  function modelFor(agent: AgentId) {
    if (current.agent === agent && current.settings) return selectedModel(current.settings)
    return selectedModel(threads.find(thread => thread.agent === agent && thread.settings)?.settings)
      ?? selectedModel(drafts[agent].settings)
  }

  // The default agent, or one that is installed when the default isn't.
  function startAgent() {
    const preferred = preferences.defaultAgent
    if (!workspace || agentInstalled(workspace.launchers[preferred])) return preferred
    const { launchers } = workspace
    return agentIds.find(agent => chatAvailable(launchers[agent]))
      ?? agentIds.find(agent => agentInstalled(launchers[agent])) ?? preferred
  }

  function forgetPreload(id: string) {
    const prefix = id + ':'
    for (const key of preloaded) {
      if (key.startsWith(prefix)) preloaded.delete(key)
    }
  }

  async function preloadAgent(agent: AgentId, projectPath = path, force = false) {
    if (!workspace || !projectPath || !chatAvailable(workspace.launchers[agent])) return
    const launcher = workspace.launchers[agent]
    // Wait for incremental startup validation so we don't spawn an outdated or broken CLI.
    if (checkingClis && launcher.source && !launcher.validation && !force) return
    const target = drafts[agent]
    if (target.settings || target.configuring || target.preloading) return
    const key = `${target.id}:${projectPath}`
    if (!force && preloaded.has(key)) return
    preloaded.add(key)
    if (projectPath === path) draftProject = projectPath
    target.preloading = true
    try {
      const settings = await api.preload({ id: target.id, agent, project: projectPath })
      if (settings && drafts[agent] === target) target.settings = settings
    } catch {
      // Preloading is opportunistic; explicit actions surface errors.
    } finally {
      target.preloading = false
    }
  }

  function preloadAvailable(projectPath = path) {
    if (!workspace || !projectPath || (draftProject && draftProject !== projectPath)) return
    const order = [draftAgent, ...agentIds.filter(agent => agent !== draftAgent)]
    for (const agent of order) void preloadAgent(agent, projectPath)
  }

  function pruneUnavailableDrafts() {
    if (!workspace) return
    for (const agent of agentIds) {
      if (chatAvailable(workspace.launchers[agent])) continue
      const target = drafts[agent]
      if (target.configuring || active?.id === target.id) continue
      if (target.settings || target.preloading || target.commands?.length || target.notices?.length || target.usage) {
        resetDraft(agent, agent === draftAgent ? target : undefined)
      } else {
        forgetPreload(target.id)
      }
    }
    // A check can also rule out an agent that was only chosen as a stand-in.
    const launcher = workspace.launchers[draftAgent]
    const keep = pickedAgent || draft.customized || draft.configuring || chatAvailable(launcher)
    if (agentInstalled(launcher) && keep) return
    const next = startAgent()
    if (next === draftAgent) return
    pickedAgent = false
    moveDraft(next)
  }

  function moveDraft(agent: AgentId) {
    const { draft: text, attachments } = draft
    draft.draft = ''
    draft.attachments = undefined
    draftAgent = agent
    drafts[agent].draft = text
    drafts[agent].attachments = attachments
  }

  onMount(() => {
    let stopLimits: (() => void) | undefined
    let unmounted = false
    // A quick check can finish before the workspace arrives.
    let early: AgentSetupUpdate | undefined
    const stopAgentSetup = api.onAgentSetup(update => {
      const { setup, checking } = update
      checkingClis = checking
      if (!workspace) early = { ...early, ...update }
      else if (setup) {
        Object.assign(workspace, setup)
        pruneUnavailableDrafts()
        preloadAvailable()
      }
    })
    api.workspace().then(data => {
      if (unmounted) return
      workspace = { ...data, ...early?.setup }
      checkingClis = early?.checking ?? !!data.checkingClis
      draftAgent = startAgent()
      path = data.projects[0]?.path ?? ''
      draftProject = path
      // Pass the reactive copy, which follows later CLI checks.
      stopLimits = watchLimits(workspace)
      preloadAvailable(path)
    }).catch(e => error = errorText(e))
    const stopOpening = api.onOpenSession(id => {
      const thread = threads.find(item => item.id === id)
      if (thread) select(thread)
    })
    const stopLimitUpdates = api.onLimits(applyLimits)
    const stopUpdateStatus = api.onUpdateStatus(status => {
      if (workspace) workspace.update = status
    })
    const stopUpdates = api.onUpdate((id, update) => {
      const matched = findThreadBySession(threads, id)
      if (matched) {
        const { thread, agent, sessionId } = matched
        const hadReviews = (thread.reviews?.length ?? 0) > 0
        append(thread, update, { agent, sessionId })
        if (update.type === 'review') {
          if (!update.refreshed && !hadReviews) notify(thread, 'needs your input', 'attention', agent)
        } else if (update.type === 'dismiss') {
          if (!thread.reviews?.length) void api.dismissNotification(thread.id).catch(() => {})
        } else if (!thread.busy && !thread.archived && (update.type === 'error' || update.type === 'closed')) {
          if (active !== thread || !windowFocused) thread.attention = 'problem'
        }
        return
      }
      const slot = agentIds.find(agent => drafts[agent].id === id)
      if (!slot) return
      if (update.type === 'closed') resetDraft(slot, slot === draftAgent ? drafts[slot] : undefined)
      else append(drafts[slot], update, { agent: slot, sessionId: id })
    })
    return () => {
      unmounted = true
      clearTimeout(undoTimer)
      stopAgentSetup()
      stopOpening()
      stopUpdates()
      stopLimitUpdates()
      stopUpdateStatus()
      stopLimits?.()
    }
  })

  // The main process skips notifications while the window has focus.
  function notify(thread: Thread, event: string, level: 'attention' | 'completion', speaker: AgentId = thread.agent) {
    if (preferences.notifications === 'off') return
    if (level === 'completion' && preferences.notifications !== 'all') return
    const subject = thread.terminal ? 'Claude Code terminal' : agents[speaker].name
    api.notify({ id: thread.id, title: subject + ' ' + event, body: thread.title })
      .catch(e => error = errorText(e))
  }

  function settleAttention(thread: Thread) {
    thread.attention = undefined
    void api.dismissNotification(thread.id).catch(() => {})
  }

  function handleFocus() {
    windowFocused = true
    if (active) settleAttention(active)
  }

  function handleBlur() {
    windowFocused = false
    navigation = undefined
  }

  function scheduleUndoHide() {
    clearTimeout(undoTimer)
    if (!undoArchive || undoPaused) return
    undoTimer = setTimeout(() => {
      undoArchive = undefined
      undoTimer = undefined
    }, 6000)
  }

  function clearUndo() {
    clearTimeout(undoTimer)
    undoTimer = undefined
    undoPaused = false
    undoArchive = undefined
  }

  function showUndo(batch: Thread[]) {
    undoPaused = false
    undoArchive = {
      threads: batch,
      message: batch.length === 1 ? 'Thread archived' : `${batch.length} settled threads archived`
    }
    scheduleUndoHide()
  }

  function clearUndoFor(id: string) {
    if (!undoArchive) return
    const remaining = undoArchive.threads.filter(t => t.id !== id)
    if (!remaining.length) clearUndo()
    else undoArchive = { ...undoArchive, threads: remaining }
  }

  function clearHandoff() {
    handoffToken++
    handoffSource = undefined
    handoffFromMessageId = undefined
    handoffCapsule = undefined
    handoffLoading = false
    handoffError = ''
  }

  function show(name: Panel, agent?: AgentId) {
    navigation = undefined
    if (name !== 'Hand off') clearHandoff()
    panel = name
    setupAgent = agent
    showPrompts = false
    query = ''
  }

  function toggleSidebar() {
    navigation = undefined
    sidebar = !sidebar
  }

  function resetDraft(agent: AgentId, kept?: Pick<Draft, 'draft' | 'attachments'>) {
    const old = drafts[agent]
    forgetPreload(old.id)
    // Opening a picker or preloading can start an ACP session before the first prompt.
    void api.closeSession(old.id)
    drafts[agent] = { ...makeDraft(agent), draft: kept?.draft ?? '', attachments: kept?.attachments }
  }

  function resetAllDrafts(preserve: boolean) {
    const kept = preserve ? draft : undefined
    for (const agent of agentIds) {
      resetDraft(agent, agent === draftAgent ? kept : undefined)
    }
    draftProject = path
  }

  function changeDefaultAgent(agent: AgentId) {
    // Follow the new default only if this session is untouched. Keep an agent the user picked.
    const untouched = !hasContent(draft) && !draft.customized && !draft.configuring && !pickedAgent && draftAgent === startAgent()
    setPreference('defaultAgent', agent)
    if (untouched) {
      draftAgent = startAgent()
      void preloadAgent(draftAgent)
    }
  }

  function switchAgent(agent: AgentId) {
    if (agent === draftAgent) return
    moveDraft(agent)
    pickedAgent = true
    void preloadAgent(agent)
    tick().then(() => composer?.focus())
  }

  function switchThreadAgent(agent: AgentId, preferredMode?: ContextMode) {
    if (!active || active.terminal || active.busy) return
    if (agent === active.agent && !preferredMode) return
    const prevAgent = active.agent
    const sessions = ensureSessions(active)
    let session = sessions[agent]
    if (!session) {
      session = {
        sessionId: crypto.randomUUID(),
        agent,
        role: preferredMode === 'cold-read' ? 'cold-read' : 'driver',
        busy: false,
        closed: false,
        lastSeenTurnIndex: 0
      }
      sessions[agent] = session
    } else if (preferredMode === 'relay' && session.role === 'cold-read') {
      session.role = 'driver'
    } else if (preferredMode === 'cold-read' && session.lastSeenTurnIndex === 0) {
      session.role = 'cold-read'
    }
    const existing = active.participants ?? [prevAgent]
    if (!existing.includes(agent)) active.participants = [...existing, agent]
    active.agent = agent
    active.settings = session.settings
    active.commands = session.commands
    active.usage = session.usage
    active.steerable = session.steerable
    active.configuring = session.configuring
    active.preloading = session.preloading
    active.busy = session.busy
    active.stopping = session.stopping
    active.closed = session.closed
    active.outcome = session.outcome
    if (preferredMode) active.pendingContextMode = preferredMode
    else if (needsContextBridge(active, agent) && !active.pendingContextMode) active.pendingContextMode = 'relay'
    if (!session.settings && !session.configuring && !session.preloading && !session.closed && workspace && chatAvailable(workspace.launchers[agent])) {
      const targetThread = active
      const targetSession = session
      targetSession.preloading = true
      targetThread.preloading = true
      void api.preload({
        id: targetSession.sessionId, agent, project: targetThread.project.path,
        threadId: targetThread.id, readOnly: targetSession.role === 'cold-read'
      }).then(settings => {
        if (settings) {
          targetSession.settings = settings
          if (targetThread.agent === agent) targetThread.settings = settings
        }
      }).catch(() => {}).finally(() => {
        targetSession.preloading = false
        if (targetThread.agent === agent) targetThread.preloading = false
      })
    }
    tick().then(() => composer?.focus())
  }

  function promoteMessage(agent: AgentId, messageId: string) {
    if (!active || active.terminal) return
    const msg = active.messages.find(m => m.id === messageId)
    if (msg) msg.promoted = true
    switchThreadAgent(agent, 'relay')
    // Show the agent's usual permission mode before the next message, not after it's sent.
    if (!active.closed) configure().catch(e => error = errorText(e))
  }

  function attachThread(threadId: string) {
    if (!active || active.terminal) return
    const source = threads.find(t => t.id === threadId && !t.terminal && t !== active)
    if (!source) return
    const existing = active.attachedThreads ?? []
    if (existing.some(a => a.threadId === source.id)) return
    active.attachedThreads = [...existing, summarizeThreadForAttachment(source)]
  }

  function detachThread(threadId: string) {
    if (!active?.attachedThreads) return
    active.attachedThreads = active.attachedThreads.filter(a => a.threadId !== threadId)
  }

  async function configure(change?: Configuration['change']) {
    if (!project || current.configuring || active?.busy) return
    if (active) {
      const target = active
      const session = activeSession(target)
      session.configuring = true
      target.configuring = true
      try {
        const settings = await api.configure({
          id: session.sessionId, agent: session.agent, project: project.path,
          threadId: target.id, readOnly: session.role === 'cold-read', change
        })
        session.settings = settings
        if (target.agent === session.agent) target.settings = settings
      } finally {
        session.configuring = false
        if (target.agent === session.agent) target.configuring = false
      }
      return
    }
    const target = draft
    if (change) target.customized = true
    draftProject = project.path
    target.configuring = true
    try {
      target.settings = await api.configure({
        id: target.id, agent: target.agent, project: project.path, change
      })
    } finally {
      target.configuring = false
      // The agent may have been removed while it was starting.
      pruneUnavailableDrafts()
    }
  }

  function newSession(nextPath?: string) {
    navigation = undefined
    worktreeMessage = undefined
    if (nextPath && nextPath !== path) {
      path = nextPath
      resetAllDrafts(false)
      draftAgent = startAgent()
      pickedAgent = false
      preloadAvailable(path)
    } else if (!active || !hasContent(draft)) {
      // Return to a pending first prompt with its original folder and agent.
      if (draftProject && draftProject !== path) resetAllDrafts(false)
      else if (!active && (hasContent(draft) || draft.customized)) resetDraft(draftAgent)
      draftAgent = startAgent()
      pickedAgent = false
      preloadAvailable(path)
    }
    active = undefined
    panel = undefined
    tick().then(() => composer?.focus())
  }

  function select(thread: Thread) {
    navigation = undefined
    panel = undefined
    worktreeMessage = undefined
    active = thread
    settleAttention(thread)
    if (!hasContent(draft)) path = thread.project.path
    tick().then(() => composer?.focus())
  }

  async function openProject(nextPath = '') {
    if (!workspace) return
    try {
      if (!nextPath) {
        const selected = await api.openProject()
        if (!selected) return
        if (!workspace.projects.some(p => p.path === selected.path)) workspace.projects.push(selected)
        nextPath = selected.path
      }
      panel = undefined
      if (active) newSession(nextPath)
      else if (nextPath !== path) {
        path = nextPath
        resetAllDrafts(true)
        preloadAvailable(path)
        await tick()
        composer?.focus()
      }
    } catch (e) {
      panel = undefined
      error = errorText(e)
    }
  }

  async function reveal(projectPath: string) {
    panel = undefined
    try { await api.revealProject(projectPath) }
    catch (e) { error = errorText(e) }
  }

  function confirmClose(thread: Thread) {
    if (!isRunning(thread) && !preferences.confirmIdleClose) return closeSession(thread)
    closing = thread
    show('Close session')
  }

  function archiveThreads(batch: Thread[]) {
    const targets = batch.filter(canArchive)
    if (!targets.length) return
    for (const thread of targets) {
      thread.archived = true
      thread.archivedAt = Date.now()
      thread.attention = undefined
      for (const sid of threadSessionIds(thread)) {
        void api.parkSession(sid).catch(() => {})
      }
    }
    if (active && targets.includes(active)) newSession()
    showUndo(targets)
  }

  function unarchiveSession(thread: Thread, open = true) {
    if (!thread.archived) return
    thread.archived = false
    thread.archivedAt = undefined
    clearUndoFor(thread.id)
    if (open) select(thread)
  }

  function undoLastArchive() {
    if (!undoArchive) return
    const restored = undoArchive.threads.filter(t => threads.includes(t) && t.archived)
    clearUndo()
    for (const thread of restored) {
      thread.archived = false
      thread.archivedAt = undefined
    }
    if (restored.length === 1 && !active) select(restored[0])
  }

  function cancelThread(thread: Thread) {
    if (!thread.busy || thread.stopping) return
    const session = activeSession(thread)
    session.stopping = true
    thread.stopping = true
    thread.queuePaused = !!thread.queue?.length
    thread.attention = undefined
    void api.dismissNotification(thread.id).catch(() => {})
    void api.cancel(session.sessionId)
  }

  function fallbackMessagesFor(thread: Thread) {
    if (thread.terminal) return []
    return thread.messages
      .filter(m => m.type !== 'thought' && m.type !== 'divider')
      .map(m => ({
        id: m.id,
        type: m.type as 'user' | 'text' | 'error' | 'status' | 'tool' | 'plan',
        agent: m.agent ?? thread.agent,
        text: m.text,
        toolStatus: m.tool?.status,
        locations: m.tool?.locations?.map(l => l.path).filter(Boolean)
      }))
  }

  async function openHandoff(fromMessageId?: string) {
    if (!active || active.busy || !workspace) return
    const source = active
    const token = ++handoffToken
    navigation = undefined
    handoffSource = source
    handoffFromMessageId = fromMessageId
    handoffCapsule = undefined
    handoffError = ''
    handoffLoading = true
    panel = 'Hand off'
    try {
      const capsule = await api.prepareHandoff({
        threadId: source.id,
        project: source.project.path,
        sourceSessionIds: source.terminal ? [] : threadSessionIds(source),
        sourceTitle: source.title,
        sourceAgents: source.terminal ? ['claude'] : threadParticipants(source),
        fromMessageId,
        fallbackMessages: fallbackMessagesFor(source)
      })
      if (token !== handoffToken) return
      handoffCapsule = capsule
    } catch (e) {
      if (token !== handoffToken) return
      handoffError = errorText(e)
    } finally {
      if (token === handoffToken) handoffLoading = false
    }
  }

  async function executeHandoff(options: HandoffConfirmOptions) {
    if (!handoffSource || !handoffCapsule || !workspace) return
    const source = handoffSource
    const capsule = handoffCapsule
    const fromMessageId = handoffFromMessageId
    const parentAgents = source.terminal ? (['claude'] as AgentId[]) : threadParticipants(source)
    clearHandoff()
    panel = undefined

    const goalText = options.goal.trim()
    const effectiveCapsule: HandoffCapsule = { ...capsule, objective: goalText || capsule.objective }

    if (options.target === 'claude-terminal') {
      const markdown = formatCapsuleMarkdown(
        effectiveCapsule, options.selectedDecisions, options.selectedNegativeSpace, options.includeGit
      )
      try {
        await api.copyText(markdown)
      } catch (e) {
        error = 'Couldn’t copy handoff brief. ' + errorText(e)
      }
      if (options.archiveSource && canArchive(source)) archiveThreads([source])
      const existing = threads.find(t => t.terminal && !t.closed && t.project.path === source.project.path)
      if (existing) {
        existing.terminalBanner = 'Handoff brief copied — paste into Claude Code'
        select(existing)
        return
      }
      terminalCount++
      const term: Thread = {
        id: crypto.randomUUID(),
        project: source.project,
        agent: 'claude',
        terminal: true,
        title: 'Claude Code terminal' + (terminalCount > 1 ? ' ' + terminalCount : ''),
        messages: [],
        busy: false,
        closed: false,
        draft: '',
        terminalBanner: 'Handoff brief copied — paste into Claude Code',
        handoff: {
          parentThreadId: source.id,
          parentTitle: source.title,
          parentAgents,
          mode: 'capsule',
          fromMessageId
        }
      }
      threads.unshift(term)
      const created = threads[0]
      select(created)
      return
    }

    const targetAgent = options.target
    let targetProject = source.project
    let worktree: WorktreeInfo | undefined
    if (options.isolateWorktree && capsule.git.isRepo) {
      try {
        worktree = await api.createWorktree(source.project.path, goalText || source.title)
        targetProject = { name: source.project.name, path: worktree.path }
      } catch (e) {
        error = 'Couldn’t create Git worktree. ' + errorText(e)
        return
      }
    }

    const newThreadId = crypto.randomUUID()
    let modeToUse = options.mode

    if (modeToUse === 'fork' && targetAgent === source.agent && !source.terminal) {
      try {
        const res = await api.forkSession({
          sourceSessionId: activeSession(source).sessionId,
          newSessionId: newThreadId,
          agent: targetAgent,
          project: targetProject.path,
          threadId: newThreadId
        })
        if (res.forked) {
          const forked: Thread = {
            id: newThreadId,
            project: targetProject,
            agent: targetAgent,
            settings: res.settings,
            title: (goalText || source.title).slice(0, 90),
            messages: [],
            busy: false,
            closed: false,
            draft: goalText,
            participants: [targetAgent],
            handoff: {
              parentThreadId: source.id,
              parentTitle: source.title,
              parentAgents,
              mode: 'fork',
              fromMessageId,
              worktree
            }
          }
          ensureSessions(forked)
          append(forked, {
            type: 'divider',
            text: `Forked from “${source.title}”`,
            agent: targetAgent
          }, { agent: targetAgent, sessionId: newThreadId })
          threads.unshift(forked)
          const created = threads[0]
          if (options.archiveSource && canArchive(source)) archiveThreads([source])
          select(created)
          if (options.sendNow && goalText) await send()
          return
        }
        error = 'Couldn’t copy the full history, so this was handed off with a summary. ' + (res.reason ?? '')
        modeToUse = 'capsule'
      } catch (e) {
        error = 'Couldn’t copy the full history, so this was handed off with a summary. ' + errorText(e)
        modeToUse = 'capsule'
      }
    }

    const contextMode: ContextMode = modeToUse === 'cold-read' ? 'cold-read' : 'relay'
    const selectedDecisions = contextMode === 'cold-read' ? [] : options.selectedDecisions
    const decisionTexts = contextMode === 'cold-read'
      ? undefined
      : capsule.decisions.filter(d => selectedDecisions.includes(d.id)).map(d => d.summary)
    const negativeTexts = capsule.negativeSpace
      .filter(n => options.selectedNegativeSpace.includes(n.id))
      .map(n => n.summary)
    const context: PromptContextPayload = {
      mode: contextMode,
      summary: formatCapsuleMarkdown(effectiveCapsule, selectedDecisions, options.selectedNegativeSpace, options.includeGit),
      git: options.includeGit ? $state.snapshot(capsule.git) : undefined,
      decisions: decisionTexts,
      negativeSpace: negativeTexts,
      readOnly: contextMode === 'cold-read' ? true : undefined
    }

    const detailParts: string[] = []
    if (options.includeGit && capsule.git.isRepo) {
      detailParts.push(`Git: ${capsule.git.branch || 'detached'} (${capsule.git.changedFiles.length} changed)`)
    }
    if (decisionTexts?.length) detailParts.push(`Plan: ${decisionTexts.join('; ')}`)
    if (negativeTexts.length) detailParts.push(`What went wrong: ${negativeTexts.join('; ')}`)

    const handedOff: Thread = {
      id: newThreadId,
      project: targetProject,
      agent: targetAgent,
      title: (goalText || source.title).slice(0, 90),
      messages: [],
      busy: false,
      closed: false,
      draft: goalText,
      participants: [targetAgent],
      pendingContextMode: contextMode,
      handoff: {
        parentThreadId: source.id,
        parentTitle: source.title,
        parentAgents,
        mode: modeToUse,
        fromMessageId,
        worktree
      }
    }
    const sessions = ensureSessions(handedOff)
    if (contextMode === 'cold-read' && sessions[targetAgent]) {
      sessions[targetAgent]!.role = 'cold-read'
    }
    append(handedOff, {
      type: 'divider',
      text: `Handed off from “${source.title}” · ${contextModes[contextMode].label}`,
      agent: targetAgent,
      contextMode,
      contextDetail: detailParts.join('\n') || undefined
    }, { agent: targetAgent, sessionId: newThreadId })

    pendingHandoffContexts.set(newThreadId, context)
    threads.unshift(handedOff)
    const created = threads[0]
    if (options.archiveSource && canArchive(source)) archiveThreads([source])
    select(created)
    if (options.sendNow && goalText) await send()
  }

  async function applyActiveWorktree() {
    const wt = active?.handoff?.worktree
    if (!wt || worktreeBusy) return
    worktreeBusy = true
    worktreeMessage = undefined
    try {
      const res = await api.applyWorktree(wt.path)
      worktreeMessage = { text: res.message || (res.applied ? 'Applied to project.' : 'Could not apply changes.'), tone: res.applied ? 'ok' : 'warn' }
    } catch (e) {
      worktreeMessage = { text: errorText(e), tone: 'warn' }
    } finally {
      worktreeBusy = false
    }
  }

  async function discardActiveWorktree() {
    const thread = active
    const wt = thread?.handoff?.worktree
    if (!thread || !wt || worktreeBusy) return
    worktreeBusy = true
    worktreeMessage = undefined
    try {
      await api.discardWorktree(wt.path)
      const parentProj = workspace?.projects.find(p => p.path === wt.parentProject)
      thread.project = parentProj ?? { name: thread.project.name, path: wt.parentProject }
      if (thread.handoff) thread.handoff.worktree = undefined
    } catch (e) {
      worktreeMessage = { text: errorText(e), tone: 'warn' }
    } finally {
      worktreeBusy = false
    }
  }

  function matchesSearch(thread: Thread, raw: string) {
    const q = raw.trim().toLowerCase()
    if (!q) return true
    if (thread.title.toLowerCase().includes(q)) return true
    if (thread.project.name.toLowerCase().includes(q)) return true
    if (thread.terminal) return false
    if (threadParticipants(thread).some(a => agents[a].name.toLowerCase().includes(q) || a.includes(q))) return true
    return thread.messages.some(m =>
      m.text.toLowerCase().includes(q) ||
      (m.tool?.locations?.some(l => l.path.toLowerCase().includes(q)) ?? false)
    )
  }
  function terminalAttention(thread: Thread) {
    if (thread.closed || (active === thread && windowFocused)) return
    const first = thread.attention !== 'terminal'
    thread.attention = 'terminal'
    if (first) notify(thread, 'needs your attention', 'attention')
  }

  function terminalExit(thread: Thread) {
    thread.closed = true
    if (thread.attention === 'terminal') thread.attention = undefined
    void api.dismissNotification(thread.id).catch(() => {})
  }

  async function openTerminal() {
    if (!project) await openProject()
    if (!project) return
    // This is a new, interactive process. Never forward the composer draft.
    terminalCount++
    threads.unshift({
      id: crypto.randomUUID(), project, agent: 'claude', terminal: true,
      title: 'Claude Code terminal' + (terminalCount > 1 ? ' ' + terminalCount : ''),
      messages: [], busy: false, closed: false, draft: ''
    })
    select(threads[0])
  }

  function showTerminal() {
    const open = threads.find(thread => thread.terminal && !thread.closed)
    if (open) select(open)
    else void openTerminal()
  }

  // Command output and terminals that can be attached to a message, newest first.
  function listOutputs(): OutputSource[] {
    const terminals = threads.filter(t => t.terminal && terminalViews[t.id])
      .map(t => ({ id: t.id, name: t.title, detail: t.project.name, read: () => terminalViews[t.id]?.output() ?? '' }))
    const commands = (active ? [active, ...threads.filter(t => t !== active)] : threads).flatMap(t =>
      t.messages.filter(m => m.output).toReversed()
        .map(m => ({ id: m.id, name: m.text, detail: t.title, read: () => plainOutput(m.output ?? '') })))
    return [...terminals, ...commands].slice(0, 30)
  }

  function runQueue(thread: Thread) {
    const next = thread.queue?.[0]
    if (!next || next.steering || thread.busy || thread.configuring || thread.closed || thread.queuePaused || !threads.includes(thread)) return
    thread.queue = thread.queue?.slice(1)
    void deliver(thread, next, true)
  }

  async function steerMessage(thread: Thread, id: string) {
    const item = thread.queue?.find(message => message.id === id)
    if (!item || item.steering || !thread.busy) return
    const { sessionId, agent } = activeSession(thread)
    const { text, attachments } = item
    item.steering = true
    try {
      if (await api.steer($state.snapshot({ id: sessionId, text, attachments }))) {
        thread.queue = thread.queue?.filter(message => message.id !== id)
        append(thread, { type: 'user', text, attachments, steered: true }, { agent, sessionId })
      }
    } catch (e) {
      append(thread, { type: 'error', text: errorText(e) }, { agent, sessionId })
    } finally {
      item.steering = false
      // The turn may have ended while the message was on its way.
      runQueue(thread)
    }
  }

  function removeQueued(thread: Thread, id: string) {
    const item = thread.queue?.find(message => message.id === id)
    thread.queue = thread.queue?.filter(message => message.id !== id)
    if (!thread.queue?.length) thread.queuePaused = false
    return item
  }

  function editQueued(thread: Thread, id: string) {
    const item = removeQueued(thread, id)
    if (!item) return
    thread.draft = [item.text, thread.draft].filter(text => text.trim()).join('\n\n')
    thread.attachments = [...item.attachments ?? [], ...thread.attachments ?? []]
    composer?.focus()
  }

  function resumeQueue(thread: Thread) {
    thread.queuePaused = false
    runQueue(thread)
  }

  async function send(steer = false) {
    if (!hasContent(current) || current.configuring || active?.closed) return
    if (!project) return openProject()
    const text = current.draft.trim()
    const message: QueuedMessage = { id: crypto.randomUUID(), text, attachments: current.attachments }
    if (text) history = [...history.filter(item => item !== text), text].slice(-100)
    if (active) {
      active.draft = ''
      active.attachments = undefined
    }
    if (active?.busy) {
      active.queue = [...active.queue ?? [], message]
      active.queuePaused = false
      if (steer && active.steerable) await steerMessage(active, message.id)
      return
    }
    if (!active) {
      const promoted = drafts[draftAgent]
      forgetPreload(promoted.id)
      const created: Thread = {
        id: promoted.id, project, agent: promoted.agent, settings: promoted.settings, commands: promoted.commands, usage: promoted.usage, steerable: promoted.steerable,
        title: (text.split('\n')[0] || message.attachments?.[0].name || '').slice(0, 90), messages: promoted.notices ?? [], busy: false, closed: false, draft: '',
        participants: [promoted.agent]
      }
      ensureSessions(created)
      threads.unshift(created)
      active = threads[0]
      tick().then(() => composer?.focus())
      drafts[promoted.agent] = makeDraft(promoted.agent)
      draftAgent = startAgent()
      pickedAgent = false
    }
    await deliver(active, message)
  }

  async function deliver(thread: Thread, message: QueuedMessage, queued = false) {
    const { text, attachments } = message
    if (thread.archived) {
      thread.archived = false
      thread.archivedAt = undefined
      clearUndoFor(thread.id)
    }
    const session = activeSession(thread)
    if (session.closed) return restore()
    const usedSessionId = session.sessionId
    const usedAgent = session.agent
    const prebuiltContext = pendingHandoffContexts.get(thread.id)
    const bridgeNeeded = !prebuiltContext && needsContextBridge(thread, usedAgent)
    const attached = thread.attachedThreads ?? []
    const contextMode = nextContextMode(thread)

    function restore() {
      if (queued) {
        thread.queue = [message, ...thread.queue ?? []]
      } else if (!hasContent(thread)) {
        thread.draft = text
        thread.attachments = attachments
      }
    }

    thread.busy = true
    thread.stopping = false
    thread.attention = undefined
    thread.outcome = undefined
    session.busy = true
    session.stopping = false
    session.outcome = undefined
    void api.dismissNotification(thread.id).catch(() => {})

    let context: PromptContextPayload | undefined
    if (prebuiltContext) {
      pendingHandoffContexts.delete(thread.id)
      context = attached.length
        ? {
            ...prebuiltContext,
            attachedThreads: attached.map(a => ({ title: a.title, agents: a.agents, summary: a.summary, touchedFiles: a.touchedFiles }))
          }
        : prebuiltContext
    } else if (bridgeNeeded || attached.length) {
      const attachedPayload = attached.length
        ? attached.map(a => ({ title: a.title, agents: a.agents, summary: a.summary, touchedFiles: a.touchedFiles }))
        : undefined
      if (bridgeNeeded) {
        let capsule: HandoffCapsule | undefined
        try {
          capsule = await api.prepareHandoff({
            threadId: thread.id,
            project: thread.project.path,
            sourceSessionIds: threadSessionIds(thread).filter(sid => sid !== usedSessionId),
            sourceTitle: thread.title,
            sourceAgents: threadParticipants(thread).filter(a => a !== usedAgent),
            targetAgent: usedAgent,
            fallbackMessages: fallbackMessagesFor(thread)
          })
        } catch {
          // Proceed with client-side context if prepareHandoff fails.
        }
        const decisions = contextMode === 'cold-read' ? undefined : capsule?.decisions.map(d => d.summary)
        const negativeSpace = capsule?.negativeSpace.map(n => n.summary)
        const transcript = contextMode === 'full'
          ? thread.messages
              .filter(m => m.type === 'user' || m.type === 'text')
              .slice(-24)
              .map(m => ({ role: (m.type === 'user' ? 'user' : 'assistant') as 'user' | 'assistant', agent: m.agent, text: m.text }))
          : undefined
        context = {
          mode: contextMode,
          summary: capsule ? formatCapsuleMarkdown(capsule, contextMode === 'cold-read' ? [] : capsule.decisions.map(d => d.id), capsule.negativeSpace.map(n => n.id), capsule.git.isRepo) : undefined,
          git: capsule?.git.isRepo ? capsule.git : undefined,
          decisions,
          negativeSpace,
          transcript,
          attachedThreads: attachedPayload,
          readOnly: contextMode === 'cold-read' ? true : undefined
        }
        const detailParts: string[] = []
        if (capsule?.git.isRepo) detailParts.push(`Git: ${capsule.git.branch || 'detached'} (${capsule.git.changedFiles.length} changed)`)
        if (decisions?.length) detailParts.push(`Plan: ${decisions.join('; ')}`)
        if (negativeSpace?.length) detailParts.push(`What went wrong: ${negativeSpace.join('; ')}`)
        if (attached.length) detailParts.push(`Attached: ${attached.map(a => a.title).join(', ')}`)
        session.role = contextMode === 'cold-read' ? 'cold-read' : 'driver'
        append(thread, {
          type: 'divider',
          text: `${agents[usedAgent].name} joined · ${contextModes[contextMode].label}`,
          agent: usedAgent,
          contextMode,
          contextDetail: detailParts.join('\n') || undefined
        }, { agent: usedAgent, sessionId: usedSessionId })
      } else {
        context = { mode: contextMode, attachedThreads: attachedPayload }
        append(thread, {
          type: 'divider',
          text: `Attached ${attached.map(a => a.title).join(', ')}`,
          agent: usedAgent,
          contextDetail: attached.map(a => `${a.title}: ${a.summary}`).join('\n')
        }, { agent: usedAgent, sessionId: usedSessionId })
      }
    }

    thread.pendingContextMode = undefined
    thread.attachedThreads = undefined
    append(thread, { type: 'user', text, attachments }, { agent: usedAgent, sessionId: usedSessionId })
    try {
      const request = (context || usedSessionId !== thread.id || session.role === 'cold-read')
        ? {
            id: usedSessionId, project: thread.project.path, agent: usedAgent, text, attachments,
            threadId: thread.id, readOnly: session.role === 'cold-read' ? true : undefined, context
          }
        : { id: usedSessionId, project: thread.project.path, agent: usedAgent, text, attachments }
      const raw = await api.prompt($state.snapshot(request))
      const outcome: PromptOutcome = raw ?? (session.stopping ? 'stopped' : 'completed')
      session.outcome = outcome
      if (thread.agent === usedAgent) thread.outcome = outcome
      if (outcome === 'unsent') {
        restore()
        if (prebuiltContext) pendingHandoffContexts.set(thread.id, prebuiltContext)
        else if (bridgeNeeded) thread.pendingContextMode = contextMode
      } else {
        session.lastSeenTurnIndex = turnCount(thread)
      }
      const viewing = active === thread && windowFocused
      if (outcome !== 'completed' && outcome !== 'stopped' && thread.queue?.length) thread.queuePaused = true
      if (outcome === 'stopped') {
        void api.dismissNotification(thread.id).catch(() => {})
      } else if (outcome === 'completed') {
        // The thread isn't finished while queued messages are still going out.
        if (!thread.queue?.length || thread.queuePaused) {
          if (!viewing) thread.attention = 'ready'
          notify(thread, 'is finished', 'completion', usedAgent)
        }
      } else if (outcome === 'incomplete') {
        if (!viewing) thread.attention = 'problem'
        notify(thread, 'stopped early', 'attention', usedAgent)
      } else {
        if (!viewing) thread.attention = 'problem'
        notify(thread, outcome === 'unsent' ? 'couldn’t start' : 'ran into a problem', 'attention', usedAgent)
      }
    } catch (e) {
      append(thread, { type: 'error', text: errorText(e) }, { agent: usedAgent, sessionId: usedSessionId })
      session.outcome = 'failed'
      if (thread.agent === usedAgent) thread.outcome = 'failed'
      if (active !== thread || !windowFocused) thread.attention = 'problem'
      notify(thread, 'ran into a problem', 'attention', usedAgent)
      restore()
      if (thread.queue?.length) thread.queuePaused = true
      if (prebuiltContext) pendingHandoffContexts.set(thread.id, prebuiltContext)
      else if (bridgeNeeded) thread.pendingContextMode = contextMode
    } finally {
      session.busy = false
      session.stopping = false
      if (thread.agent === usedAgent) {
        thread.busy = false
        thread.stopping = false
      }
    }
    runQueue(thread)
  }

  async function closeSession(thread: Thread) {
    const { id } = thread
    pendingHandoffContexts.delete(id)
    await Promise.allSettled(threadSessionIds(thread).map(sid => api.closeSession(sid)))
    if (thread.handoff?.worktree) {
      void api.discardWorktree(thread.handoff.worktree.path).catch(() => {})
    }
    clearUndoFor(id)
    threads = threads.filter(t => t.id !== id)
    if (active?.id === id) newSession()
    if (panel === 'Close session') panel = undefined
    closing = undefined
  }

  function step(mode: ThreadNavigation['mode'], direction: number) {
    if (!rail.length) {
      if (mode === 'peek') navigation = { mode }
      return
    }
    const from = navigation?.thread ?? active
    const index = from ? rail.indexOf(from) : direction > 0 ? -1 : 0
    navigation = { mode, thread: rail[(index + direction + rail.length) % rail.length] }
  }

  // Capture before the composer handles Enter or Esc reaches the active agent.
  function threadKey(event: KeyboardEvent) {
    if (!workspace || panel || event.isComposing || event.altKey) return
    if (event.target instanceof Element && event.target.closest('.xterm')) return
    const { key, ctrlKey, shiftKey } = event
    if (navigation && key === 'Escape') {
      navigation = undefined
    } else if (navigation && key === 'Enter') {
      if (navigation.thread) select(navigation.thread)
    } else if (navigation?.mode === 'peek' && (key === 'ArrowUp' || key === 'ArrowDown')) {
      step('peek', key === 'ArrowUp' ? -1 : 1)
    } else if (ctrlKey && key === ' ' && !shiftKey) {
      if (!event.repeat) step('peek', 1)
    } else if (ctrlKey && key === 'Tab') {
      step('cycle', shiftKey ? -1 : 1)
    } else if ((ctrlKey || (mac && event.metaKey)) && !shiftKey && /^[1-9]$/.test(key)) {
      const thread = rail[Number(key) - 1]
      if (thread) select(thread)
    } else {
      return
    }
    event.preventDefault()
    event.stopPropagation()
  }

  function releaseThreadKey(event: KeyboardEvent) {
    if (!navigation) return
    if (navigation.mode === 'peek') {
      if (event.key === ' ' || event.key === 'Control') navigation = undefined
    } else if (event.key === 'Control') {
      select(navigation.thread)
    }
  }

  function keyboard(event: KeyboardEvent) {
    if (!workspace || event.isComposing) return
    if (event.target instanceof Element && event.target.closest('.xterm')) return
    if (panel) return
    // Esc closes an open menu or panel first. It shouldn't also stop the agent.
    if (event.key === 'Escape' && !event.repeat && active?.busy && !usageOpen && !blackboardOpen && !menuOpen) cancelThread(active)
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return
    if (event.shiftKey) {
      const lower = event.key.toLowerCase()
      if (lower === 'a' && active && canArchive(active)) {
        archiveThreads([active])
        event.preventDefault()
      } else if (lower === 'h' && active && !active.busy) {
        void openHandoff()
        event.preventDefault()
      }
      return
    }
    switch (event.key.toLowerCase()) {
      case 'n': newSession(); break
      case 'k': show('Threads'); break
      case 'o': void openProject(); break
      case 'b': toggleSidebar(); break
      case ',': show('Settings'); break
      default: return
    }
    event.preventDefault()
  }
</script>

<svelte:window onkeydowncapture={threadKey} onkeydown={keyboard} onkeyup={releaseThreadKey}
  onfocus={handleFocus} onblur={handleBlur} />

<div class={['shell', { mac }]} style:--scale={workspace?.scale}>
  <header>
    <button class="brand" aria-label={sidebar ? 'Hide sidebar' : 'Show sidebar'}
      title={`Toggle sidebar (${modifier}+B)` + (hiddenAttention === 'waiting' ? ' · Needs your attention'
        : hiddenAttention === 'problem' ? ' · Thread ran into a problem'
        : hiddenAttention === 'ready' ? ' · Finished thread ready' : '')}
      aria-expanded={sidebar} onclick={toggleSidebar}>
      <Wordmark width={66} />
      <span class={['toggle-icon', hiddenAttention]}><PanelLeft size={17} /></span>
    </button>
    {#if workspace}
      <ProjectPicker {project} projects={workspace.projects} inThread={!!active} onproject={openProject} />
      {#if workspace.update?.state === 'ready'}
        <UpdateButton bind:this={updateButton} version={workspace.update.version}
          ask={threads.length > 0 || agentIds.some(agent => hasContent(drafts[agent]))}
          onrestart={() => api.installUpdate().catch(e => error = errorText(e))} onopen={open => menuOpen = open} />
      {/if}
    {/if}
  </header>

  <div class="workspace">
    {#if workspace && (sidebar || navigation)}
      <Sidebar {modifier} {running} {waiting} {active} {navigation} {models} threads={rail} floating={!sidebar}
        onselect={select} onnew={() => newSession()} ondialog={show} />
    {/if}
    <main>
      {#if active}
        <div class="session-bar">
          <span class="truncate title" title={active.title}>{active.title}</span>
          {#if active.archived}
            <span class="badge">Archived</span>
          {/if}
          {#if contextUsed >= 75}
            <span class="usage" title="Latest context use reported by the agent">{contextUsed}% context used</span>
          {/if}
          <SessionMenu thread={active} {modifier} {revealLabel} onopen={open => menuOpen = open}
            onhandoff={() => openHandoff()}
            onoverview={() => document.getElementById('blackboard')?.showPopover()}
            onarchive={() => active && archiveThreads([active])}
            onunarchive={() => active && unarchiveSession(active, false)}
            onreveal={() => active && reveal(active.project.path)} />
          <button class="icon" title={active.archived ? 'Delete session' : 'Close session'} aria-label="Close session"
            onclick={() => active && confirmClose(active)}><X size={17} /></button>
        </div>
        {#if active.handoff?.worktree}
          {@const wt = active.handoff.worktree}
          <div class="worktree-bar" role="region" aria-label="Isolated worktree">
            <GitBranch size={13} />
            <span class="wt-branch truncate" title={wt.path}>{wt.branch}</span>
            {#if worktreeMessage}
              <span class={['wt-msg', worktreeMessage.tone]} role="status">{worktreeMessage.text}</span>
            {/if}
            <button class="wt-action apply" disabled={worktreeBusy} onclick={applyActiveWorktree}>
              Apply to project
            </button>
            <button class="wt-action discard" disabled={worktreeBusy} onclick={discardActiveWorktree}>
              Discard worktree
            </button>
          </div>
        {/if}
      {/if}

      {#if error}
        <div class="error" role="alert">{error}<button class="icon" aria-label="Dismiss" onclick={() => error = ''}><X size={16} /></button></div>
      {/if}

      {#if undoArchive && !panel}
        <div class="undo" role="status"
          onpointerenter={() => { undoPaused = true; clearTimeout(undoTimer) }}
          onpointerleave={() => { undoPaused = false; scheduleUndoHide() }}
          onfocusin={() => { undoPaused = true; clearTimeout(undoTimer) }}
          onfocusout={() => { undoPaused = false; scheduleUndoHide() }}>
          <span>{undoArchive.message}</span>
          <button class="undo-action" onclick={undoLastArchive}>Undo</button>
          <button class="icon" aria-label="Dismiss" onclick={clearUndo}><X size={15} /></button>
        </div>
      {/if}

      {#if workspace}
        <div class="stage">
          {#if active?.terminal && active.terminalBanner}
            <div class="terminal-banner" role="status">
              <Copy size={13} />
              <span>{active.terminalBanner}</span>
              <button class="icon" aria-label="Dismiss" onclick={() => { if (active) active.terminalBanner = undefined }}>
                <X size={14} />
              </button>
            </div>
          {/if}
          {#each threads.filter(t => t.terminal) as thread (thread.id)}
            <ClaudeTerminal bind:this={terminalViews[thread.id]} id={thread.id} project={thread.project.path} visible={thread === active}
              onattention={() => terminalAttention(thread)}
              onexit={() => terminalExit(thread)} onnew={() => newSession()} />
          {/each}
          {#if !active?.terminal}
            {#if active}
              {#key active.id}
                <Conversation thread={active} onbranch={id => openHandoff(id)} onpromote={promoteMessage} />
              {/key}
              {#if active.reviews?.length}
                {#key active.reviews[0].id}
                  <ReviewCard thread={active} request={active.reviews[0]} otherAgents={reviewOtherAgents} />
                {/key}
              {/if}
            {:else if draft.notices?.length}
              <div class="notices" role="status">
                {#each draft.notices as notice (notice.id)}<p>{notice.text}</p>{/each}
              </div>
            {/if}
            <Composer bind:this={composer} id={current.id} thread={active} {project}
              {notice} settings={current.settings} commands={current.commands} configuring={!!current.configuring} preloading={!!current.preloading}
              {configure} onagent={active ? (agent => switchThreadAgent(agent)) : switchAgent}
              launchers={workspace.launchers} agent={current.agent} bind:value={current.draft} bind:attachments={current.attachments}
              {history} {listOutputs} onprompts={() => { show('Settings'); showPrompts = true }}
              onsteer={id => active && steerMessage(active, id)}
              onedit={id => active && editQueued(active, id)}
              onremove={id => active && removeQueued(active, id)}
              onresume={() => active && resumeQueue(active)}
              {contextMode}
              oncontextmode={active ? (mode => {
                if (!active) return
                active.pendingContextMode = mode
                const session = activeSession(active)
                if (session.lastSeenTurnIndex === 0) {
                  session.role = mode === 'cold-read' ? 'cold-read' : 'driver'
                }
              }) : undefined}
              attachedThreads={active?.attachedThreads}
              onattach={attachThread}
              ondetach={detachThread}
              attachableThreads={active ? attachableThreads : []}
              onhandoff={active && !active.busy ? () => openHandoff() : undefined}
              oncontinuewith={active ? (agent => switchThreadAgent(agent, 'relay')) : undefined}
              otherAvailableAgents={active ? otherAvailableAgents : undefined}
              onterminal={workspace.claudeTerminal ? openTerminal : undefined}
              onsetup={() => show('Settings', current.agent)}
              modifiedEnter={preferences.modifiedEnter} onproject={openProject} onsend={send} onnew={() => newSession()}
              oncancel={() => active && cancelThread(active)} />
          {/if}
        </div>
      {/if}
    </main>
  </div>
</div>

{#if workspace}
  <UsagePanel {workspace} {models} {active} floating={!sidebar} onopen={open => usageOpen = open}
    onsetup={agent => show('Settings', agent)} onsettings={() => show('Settings')} onterminal={showTerminal} />
{/if}

{#if active && !active.terminal && activeParticipants.length > 1}
  <BlackboardPanel thread={active} onswitch={agent => switchThreadAgent(agent)} onopen={open => blackboardOpen = open} />
{/if}

{#snippet sessionRow(thread: Thread)}
  {const state = $derived(threadState(thread))}
  {const status = $derived(threadStatusLabel(thread))}
  <div class="row">
    <button class={['item', { archived: thread.archived }]} title={thread.title + (status ? ' · ' + status : '')}
      onclick={() => select(thread)} aria-current={active === thread}>
      {#if thread.busy && !thread.reviews?.length}<LoaderCircle class="spin" size={17} />{:else}<AgentIcon agent={thread.agent} />{/if}
      <span class="truncate">{thread.title}</span>
      {#if thread.archived}
        <span class="tag">Archived</span>
      {:else if status && status !== 'Running'}
        <span class={['tag', state]}>{status}</span>
      {/if}
      <small class="truncate">{thread.project.name}</small>
    </button>
    {#if !thread.terminal}
      {#if thread.archived}
        <button class="icon" title="Unarchive session" aria-label="Unarchive session"
          onclick={() => unarchiveSession(thread, false)}><ArchiveRestore size={16} /></button>
      {:else if canArchive(thread)}
        <button class="icon" title="Archive session" aria-label="Archive session"
          onclick={() => archiveThreads([thread])}><Archive size={16} /></button>
      {:else}
        <span class="slot"></span>
      {/if}
    {:else}
      <span class="slot"></span>
    {/if}
    <button class="icon" title={thread.archived ? 'Delete session' : 'Close session'} aria-label="Close session"
      onclick={() => confirmClose(thread)}><X size={16} /></button>
  </div>
{/snippet}

{#if panel && workspace}
  <Dialog title={panel} onclose={() => { if (panel === 'Hand off') clearHandoff(); panel = undefined }}
    --dialog-width={panel === 'Settings' ? '800px' : panel === 'Hand off' ? '640px' : undefined}>
    {#if panel === 'Threads'}
      <input type="search" aria-label="Search threads" placeholder="Search threads and messages…" bind:value={query} />
      <div class="results">
        {#if query.trim()}
          {#each matchingThreads as thread (thread.id)}
            {@render sessionRow(thread)}
          {:else}
            {#if !matchingStarters.length}<p>{threads.length ? 'No matching threads.' : 'Your threads will appear here after you send a message.'}</p>{/if}
          {/each}
        {:else}
          {#each activeThreads as thread (thread.id)}
            {@render sessionRow(thread)}
          {:else}
            <p>{archivedThreads.length ? 'No active threads.' : 'Your threads will appear here after you send a message.'}</p>
          {/each}
          {#if settled.length}
            <button class="text-action" onclick={() => archiveThreads(settled)}>Archive settled ({settled.length})</button>
          {/if}
          {#if archivedThreads.length}
            <details class="archived-group" open={!activeThreads.length}>
              <summary>Archived ({archivedThreads.length})</summary>
              {#each archivedThreads as thread (thread.id)}
                {@render sessionRow(thread)}
              {/each}
            </details>
          {/if}
        {/if}
      </div>
      {#if matchingStarters.length}
        <div class="starters">
          <small>Prompt shortcuts</small>
          {#each matchingStarters as starter (starter.name)}
            <button class="item" onclick={() => {
              draft.draft = starter.prompt
              panel = undefined
              tick().then(() => composer?.focus())
            }}>
              <starter.icon size={16} />{starter.name}
            </button>
          {/each}
        </div>
      {/if}
    {:else if panel === 'Settings'}
      <Settings {workspace} {checkingClis} {modifier} {setupAgent} {showPrompts} ondefaultagent={changeDefaultAgent}
        onchecked={setup => {
          if (!workspace) return
          Object.assign(workspace, setup)
          pruneUnavailableDrafts()
          preloadAvailable()
        }}
        onaccount={(agent, state) => {
          if (state === 'signed-in' || state === 'subscription' || state === 'api-key' || state === 'cloud') {
            void preloadAgent(agent, path, true)
          }
        }}
        onterminal={workspace.claudeTerminal ? openTerminal : undefined}
        onrestart={() => {
          panel = undefined
          tick().then(() => updateButton?.restart())
        }} />
    {:else if panel === 'Hand off' && handoffSource}
      <HandoffDialog {workspace} thread={handoffSource} capsule={handoffCapsule}
        loading={handoffLoading} error={handoffError}
        recommendedAgent={handoffRecommendedAgent}
        canArchiveSource={canArchive(handoffSource)}
        onconfirm={executeHandoff}
        oncancel={() => { clearHandoff(); panel = undefined }} />
    {:else if panel === 'Close session'}
      <p>{closing?.terminal
        ? 'This will close the terminal and stop any work still running in it.'
        : 'This will stop the agent and remove the conversation from Nimbus.'}</p>
      <div class="actions">
        <button onclick={() => panel = undefined}>Cancel</button>
        <button onclick={() => closing && closeSession(closing)}>Close session</button>
      </div>
    {/if}
  </Dialog>
{/if}

<style>
  .shell { display: flex; flex-direction: column; height: 100dvh; overflow: hidden; }
  header {
    display: flex;
    align-items: center;
    gap: 14px;
    height: 50px;
    flex: none;
    padding-left: 21px;
    border-bottom: 1px solid #26282d;
    -webkit-app-region: drag;
  }
  /* The window buttons keep their size when the interface scales. */
  .mac header { padding-left: calc(92px * 100 / var(--scale, 100)); }
  .brand {
    gap: 10px;
    height: 23px;
    border-radius: 5px;
  }
  .brand:hover { color: white; }
  .toggle-icon { position: relative; display: flex; align-items: center; margin-left: 18px; color: var(--muted); }
  .toggle-icon.waiting::after, .toggle-icon.problem::after, .toggle-icon.ready::after {
    content: '';
    position: absolute;
    top: -3px;
    right: -4px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    border: 1.5px solid #111216;
  }
  .toggle-icon.waiting::after { background: #f6c676; }
  .toggle-icon.problem::after { background: #f08d95; }
  .toggle-icon.ready::after { background: #7fd1a5; }
  .workspace { position: relative; display: flex; flex: 1; min-height: 0; }
  main {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
    --content: min(690px, 100% - 40px);
  }
  .session-bar { display: flex; align-items: center; flex-shrink: 0; height: 62px; padding-inline: 18px; gap: 12px; }
  .worktree-bar {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 9px;
    min-height: 36px;
    padding: 5px 18px 5px 26px;
    font-size: 12px;
    color: var(--muted);
    background: #17191e;
    border-top: 1px solid var(--line);
    border-bottom: 1px solid var(--line);
  }
  .wt-branch {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #cfd6e3;
    max-width: 240px;
  }
  .wt-msg { font-size: 12px; color: #7fd1a5; }
  .wt-msg.warn { color: #f6c676; }
  .wt-action {
    flex: none;
    padding: 3px 9px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 500;
    background: var(--surface);
    border: 1px solid var(--edge);
    color: var(--text);
  }
  .wt-action.apply { margin-left: auto; color: #b7caff; border-color: #394868; }
  .wt-action.apply:hover:enabled { background: #262f42; border-color: var(--accent); }
  .wt-action.discard { color: var(--muted); }
  .wt-action.discard:hover:enabled { color: #ffacac; border-color: #5b373c; background: #2a1d20; }
  .wt-action:disabled { opacity: .45; cursor: default; }
  .terminal-banner {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 8px;
    padding: 7px 14px 7px 20px;
    font-size: 12.5px;
    color: #cfd9ed;
    background: #1d222e;
    border-bottom: 1px solid #2e3748;
  }
  .terminal-banner span { flex: 1; }
  .title { font-weight: 500; padding-left: 8px; margin-right: auto; }
  .badge {
    font-size: 12px;
    padding: 2px 8px;
    border-radius: 999px;
    color: var(--muted);
    background: var(--surface);
    border: 1px solid var(--edge);
    white-space: nowrap;
  }
  .usage { font-size: 12px; color: #f6c676; white-space: nowrap; font-variant-numeric: tabular-nums; }
  /* Below the composer, so a late notice doesn't move it. */
  .notices { order: 1; width: var(--content); margin: 0 auto 14px; max-height: 12vh; overflow: auto; flex: none; }
  .stage { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow-y: auto; }
  /* Floats over the session instead of pushing it down. */
  .error, .undo {
    position: absolute;
    z-index: 1;
    left: 50%;
    translate: -50%;
    display: flex;
    align-items: center;
    gap: 12px;
    max-width: var(--content);
    padding: 6px 8px 6px 16px;
    border-radius: 12px;
    box-shadow: 0 8px 24px #0005;
  }
  .error {
    top: 70px;
    overflow-wrap: anywhere;
    color: #ffb8b8;
    background: #2a1d20;
    border: 1px solid #5b373c;
  }
  .undo {
    top: 16px;
    font-size: 13px;
    color: var(--text);
    background: #1f222a;
    border: 1px solid var(--edge);
  }
  .undo-action, .text-action { color: var(--accent); font-size: 13px; font-weight: 500; white-space: nowrap; }
  .undo-action:hover, .text-action:hover { text-decoration: underline; }
  .results > .text-action { margin-top: 6px; padding: 6px 0; }
  .archived-group { margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--line); }
  .archived-group summary {
    cursor: pointer;
    font-size: 12px;
    color: var(--muted);
    padding: 4px 0 8px;
    list-style: none;
  }
  .archived-group summary::before { content: '▸ '; }
  .archived-group[open] summary::before { content: '▾ '; }
  .item.archived { color: var(--muted); }
  .tag {
    flex: none;
    font-size: 11px;
    line-height: 16px;
    padding: 1px 6px;
    border-radius: 999px;
    color: var(--muted);
    background: var(--surface);
    border: 1px solid var(--edge);
    white-space: nowrap;
  }
  .tag.waiting { color: #f6c676; border-color: #5b4929; background: #2a2318; }
  .tag.problem { color: #ffacac; border-color: #5b373c; background: #2a1d20; }
  .tag.ready { color: #7fd1a5; border-color: #2c5240; background: #182820; }
  small { margin-left: auto; font-size: 12px; color: var(--muted); white-space: nowrap; }
  p { color: var(--muted); font-size: 13px; line-height: 1.6; }
  input, .actions button { background: var(--surface); border: 1px solid var(--edge); border-radius: 7px; padding: 8px 10px; }
  input { width: 100%; }
  input::placeholder { color: var(--muted); }
  .results { margin-top: 14px; }
  .row { display: flex; align-items: center; gap: 3px; }
  /* Holds the archive button's place, so project names stay in one column. */
  .slot { flex: 0 0 30px; }
  /* Hover fills extend past the text so icons line up with the dialog title. */
  .item { width: calc(100% + 20px); min-width: 0; min-height: 40px; margin-inline: -10px; padding: 10px; border-radius: 8px; gap: 10px; }
  .row .item { margin-right: 0; }
  .item:hover { background: var(--hover); }
  .item[aria-current="true"] { background: var(--selected); }
  .item small { max-width: 36%; }
  .starters { border-top: 1px solid var(--line); padding-top: 10px; margin-top: 10px; }
  .starters small { display: block; padding: 6px 0; }
  .actions { display: flex; gap: 10px; justify-content: end; margin-top: 20px; }
  .actions button:last-child { color: #ffb8b8; }
  @media (max-height: 720px) {
    .session-bar { height: 50px; }
  }
</style>
