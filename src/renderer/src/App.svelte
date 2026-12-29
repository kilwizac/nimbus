<script lang="ts">
  import { onMount, tick } from 'svelte'
  import {
    Archive, ArchiveRestore, ArrowRightFromLine, BookOpen, Bug, Check, Copy, Folder, FolderOpen,
    FolderPlus, GitBranch, GitPullRequest, Layers, LoaderCircle, PanelLeft, Plus, X
  } from '@lucide/svelte'
  import {
    agentIds, chatAvailable,
    type AgentId, type Configuration, type ContextMode, type HandoffCapsule, type MeteredAgent,
    type PromptContextPayload, type PromptOutcome, type Workspace, type WorktreeInfo
  } from '../../shared/bridge'
  import {
    activeSession, agents, append, canArchive, contextModes, ensureSessions, errorText, findThreadBySession,
    formatCapsuleMarkdown, highestAttention, isRunning, isSettledForArchive, needsContextBridge, nextContextMode,
    summarizeThreadForAttachment, threadParticipants, threadSessionIds, threadState,
    threadStatusLabel, type Draft, type Thread, type ThreadNavigation
  } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import BlackboardPanel from './BlackboardPanel.svelte'
  import ClaudeTerminal from './ClaudeTerminal.svelte'
  import Composer from './Composer.svelte'
  import Conversation from './Conversation.svelte'
  import Dialog from './Dialog.svelte'
  import HandoffDialog, { type HandoffConfirmOptions } from './HandoffDialog.svelte'
  import ProjectPicker from './ProjectPicker.svelte'
  import { preferences, setPreference } from './preferences.svelte'
  import ReviewCard from './ReviewCard.svelte'
  import Settings from './Settings.svelte'
  import Sidebar from './Sidebar.svelte'
  import { applyLimits, limitNotice, selectedModel, watchLimits } from './usage.svelte'
  import UsagePanel from './UsagePanel.svelte'
  import Wordmark from './Wordmark.svelte'

  type Panel = 'Projects' | 'Recent sessions' | 'Search' | 'Settings' | 'Close session' | 'Hand off'
  const starters = [
    { name: 'Explore codebase', icon: BookOpen, prompt: 'Walk me through the project structure and explain how the main pieces fit together.' },
    { name: 'Review changes', icon: GitPullRequest, prompt: 'Review the current changes for bugs, regressions, and missing tests.' },
    { name: 'Find bugs', icon: Bug, prompt: 'Look for likely bugs in this project. Explain the most important ones with file references.' }
  ]

  const api = window.nimbus
  let sidebar = $state(true)
  let panel = $state<Panel>()
  let setupAgent = $state<AgentId>()
  let query = $state('')
  let error = $state('')
  let workspace = $state<Workspace>()
  let path = $state('')
  let threads = $state<Thread[]>([])
  let activeThreads = $derived(threads.filter(t => !t.archived))
  let archivedThreads = $derived(threads.filter(t => t.archived))
  // Recent sessions is newest first. Append new shortcuts at the bottom of the rail.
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
  let handoffSource = $state<Thread>()
  let handoffFromMessageId = $state<string>()
  let handoffCapsule = $state<HandoffCapsule>()
  let handoffLoading = $state(false)
  let handoffError = $state('')
  let worktreeBusy = $state(false)
  let worktreeMessage = $state<{ text: string; tone: 'ok' | 'warn' }>()
  // The model each agent would use next: the open session's, or the newest one that has started.
  let models = $derived({ codex: modelFor('codex'), antigravity: modelFor('antigravity') })
  let otherAvailableAgents = $derived(
    workspace ? agentIds.filter(a => a !== current.agent && chatAvailable(workspace!.launchers[a])) : []
  )
  let notice = $derived(current.agent === 'claude' ? undefined
    : limitNotice(current.agent, selectedModel(current.settings), otherAvailableAgents.length > 0))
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
    const n = limitNotice(handoffSource.agent, selectedModel(handoffSource.settings), true)
    return n?.switchTo && chatAvailable(workspace.launchers[n.switchTo]) ? n.switchTo : undefined
  })

  $effect(() => {
    if (workspace) void api.setBadge(waiting).catch(() => {})
  })

  function modelFor(agent: MeteredAgent) {
    if (current.agent === agent && current.settings) return selectedModel(current.settings)
    return selectedModel(threads.find(thread => thread.agent === agent && thread.settings)?.settings)
      ?? selectedModel(drafts[agent].settings)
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
        resetDraft(agent, agent === draftAgent ? target.draft : '')
      } else {
        forgetPreload(target.id)
      }
    }
  }

  onMount(() => {
    let stopLimits: (() => void) | undefined
    let unmounted = false
    const stopAgentSetup = api.onAgentSetup(({ setup, checking }) => {
      checkingClis = checking
      if (setup && workspace) {
        Object.assign(workspace, setup)
        pruneUnavailableDrafts()
        preloadAvailable()
      }
    })
    api.workspace().then(data => {
      if (unmounted) return
      workspace = data
      checkingClis = !!data.checkingClis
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
      if (update.type === 'closed') resetDraft(slot, slot === draftAgent ? drafts[slot].draft : '')
      else append(drafts[slot], update, { agent: slot, sessionId: id })
    })
    return () => {
      unmounted = true
      clearTimeout(undoTimer)
      stopAgentSetup()
      stopOpening()
      stopUpdates()
      stopLimitUpdates()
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
    query = ''
  }

  function toggleSidebar() {
    navigation = undefined
    sidebar = !sidebar
  }

  function resetDraft(agent: AgentId, text = '') {
    const old = drafts[agent]
    forgetPreload(old.id)
    // Opening a picker or preloading can start an ACP session before the first prompt.
    void api.closeSession(old.id)
    drafts[agent] = { ...makeDraft(agent), draft: text }
  }

  function resetAllDrafts(preserveText: boolean) {
    const text = preserveText ? draft.draft : ''
    for (const agent of agentIds) {
      resetDraft(agent, agent === draftAgent ? text : '')
    }
    draftProject = path
  }

  function changeDefaultAgent(agent: AgentId) {
    // Follow the new default only if this session is untouched. Keep an agent the user picked.
    const untouched = !draft.draft && !draft.customized && !draft.configuring && !pickedAgent && draftAgent === preferences.defaultAgent
    setPreference('defaultAgent', agent)
    if (untouched) {
      draftAgent = agent
      void preloadAgent(agent)
    }
  }

  function switchAgent(agent: AgentId) {
    if (agent === draftAgent) return
    const text = draft.draft
    draft.draft = ''
    draftAgent = agent
    pickedAgent = true
    drafts[agent].draft = text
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
    }
  }

  function newSession(nextPath?: string) {
    navigation = undefined
    worktreeMessage = undefined
    if (nextPath && nextPath !== path) {
      path = nextPath
      resetAllDrafts(false)
      draftAgent = preferences.defaultAgent
      pickedAgent = false
      preloadAvailable(path)
    } else if (!active || !draft.draft) {
      // Return to a pending first prompt with its original folder and agent.
      if (draftProject && draftProject !== path) resetAllDrafts(false)
      else if (!active && (draft.draft || draft.customized)) resetDraft(draftAgent, '')
      draftAgent = preferences.defaultAgent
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
    if (!draft.draft) path = thread.project.path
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
        error = 'Native fork unavailable — started a handoff capsule instead.' + (res.reason ? ' ' + res.reason : '')
        modeToUse = 'capsule'
      } catch (e) {
        error = 'Native fork failed — started a handoff capsule instead. ' + errorText(e)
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

  async function send() {
    const text = current.draft.trim()
    if (!text || current.configuring || active?.busy || active?.closed) return
    if (!project) return openProject()
    if (!active) {
      const promoted = drafts[draftAgent]
      forgetPreload(promoted.id)
      const created: Thread = {
        id: promoted.id, project, agent: promoted.agent, settings: promoted.settings, commands: promoted.commands, usage: promoted.usage,
        title: text.split('\n')[0].slice(0, 90), messages: promoted.notices ?? [], busy: false, closed: false, draft: '',
        participants: [promoted.agent]
      }
      ensureSessions(created)
      threads.unshift(created)
      active = threads[0]
      tick().then(() => composer?.focus())
      drafts[promoted.agent] = makeDraft(promoted.agent)
      draftAgent = preferences.defaultAgent
      pickedAgent = false
    }
    const thread = active
    if (thread.archived) {
      thread.archived = false
      thread.archivedAt = undefined
      clearUndoFor(thread.id)
    }
    const session = activeSession(thread)
    if (session.closed) return
    const usedSessionId = session.sessionId
    const usedAgent = session.agent
    const prebuiltContext = pendingHandoffContexts.get(thread.id)
    const bridgeNeeded = !prebuiltContext && needsContextBridge(thread, usedAgent)
    const attached = thread.attachedThreads ?? []
    const contextMode = nextContextMode(thread)

    thread.draft = ''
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
    append(thread, { type: 'user', text }, { agent: usedAgent, sessionId: usedSessionId })
    try {
      const request = (context || usedSessionId !== thread.id || session.role === 'cold-read')
        ? {
            id: usedSessionId, project: thread.project.path, agent: usedAgent, text,
            threadId: thread.id, readOnly: session.role === 'cold-read' ? true : undefined, context
          }
        : { id: usedSessionId, project: thread.project.path, agent: usedAgent, text }
      const raw = await api.prompt($state.snapshot(request))
      const outcome: PromptOutcome = raw ?? (session.stopping ? 'stopped' : 'completed')
      session.outcome = outcome
      if (thread.agent === usedAgent) thread.outcome = outcome
      if (outcome === 'unsent') {
        if (!thread.draft) thread.draft = text
        if (prebuiltContext) pendingHandoffContexts.set(thread.id, prebuiltContext)
        else if (bridgeNeeded) thread.pendingContextMode = contextMode
      } else {
        session.lastSeenTurnIndex = thread.messages.filter(m => m.type === 'user').length
      }
      const viewing = active === thread && windowFocused
      if (outcome === 'stopped') {
        void api.dismissNotification(thread.id).catch(() => {})
      } else if (outcome === 'completed') {
        if (!viewing) thread.attention = 'ready'
        notify(thread, 'is finished', 'completion', usedAgent)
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
      if (!thread.draft) thread.draft = text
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
    if (panel && !(panel === 'Projects' && event.key.toLowerCase() === 'o')) return
    // Esc closes the usage or blackboard panel first. It shouldn't also stop the agent.
    if (event.key === 'Escape' && !event.repeat && active?.busy && !usageOpen && !blackboardOpen) cancelThread(active)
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
      case 'k': show('Search'); break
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
          {#if active.usage}
            {const usage = $derived(active.usage)}
            <span class="usage" title="Latest context and cost reported by the agent">
              {#if usage.cost}
                <strong>{usage.cost.amount.toLocaleString(undefined, { maximumSignificantDigits: 6 })} {usage.cost.currency}</strong>
              {/if}
              {#if usage.size > 0}Context {usage.used.toLocaleString()} / {usage.size.toLocaleString()}{/if}
            </span>
          {/if}
          <button class="icon" title={revealLabel} aria-label={revealLabel}
            onclick={() => active && reveal(active.project.path)}><FolderOpen size={18} /></button>
          <button class="icon" aria-label="Hand off session"
            title={`Hand off session (${modifier}+Shift+H)`}
            disabled={active.busy}
            onclick={() => active && openHandoff()}><ArrowRightFromLine size={17} /></button>
          {#if activeParticipants.length > 1}
            <button class="icon" aria-label="Blackboard" title="Thread blackboard"
              popovertarget="blackboard"><Layers size={17} /></button>
          {/if}
          {#if !active.terminal}
            {#if active.archived}
              <button class="icon" title="Unarchive session" aria-label="Unarchive session"
                onclick={() => active && unarchiveSession(active, false)}><ArchiveRestore size={17} /></button>
            {:else}
              <button class="icon" aria-label="Archive session"
                title={canArchive(active) ? `Archive session (${modifier}+Shift+A)` : 'Stop the agent before archiving'}
                disabled={!canArchive(active)}
                onclick={() => active && archiveThreads([active])}><Archive size={17} /></button>
            {/if}
          {/if}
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
            <ClaudeTerminal id={thread.id} project={thread.project.path} visible={thread === active}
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
              launcher={workspace.launchers[current.agent]} agent={current.agent} bind:value={current.draft}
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
    onsetup={agent => show('Settings', agent)} onterminal={showTerminal} />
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
      {#if panel === 'Projects' && thread.handoff}
        <span class="lineage truncate" title="Handed off from “{thread.handoff.parentTitle}”">↩ From {thread.handoff.parentTitle}</span>
      {/if}
      {#if panel !== 'Projects'}<small class="truncate">{thread.project.name}</small>{/if}
    </button>
    {#if !thread.terminal}
      {#if thread.archived}
        <button class="icon" title="Unarchive session" aria-label="Unarchive session"
          onclick={() => unarchiveSession(thread, false)}><ArchiveRestore size={16} /></button>
      {:else if canArchive(thread)}
        <button class="icon" title="Archive session" aria-label="Archive session"
          onclick={() => archiveThreads([thread])}><Archive size={16} /></button>
      {/if}
    {/if}
    <button class="icon" title={thread.archived ? 'Delete session' : 'Close session'} aria-label="Close session"
      onclick={() => confirmClose(thread)}><X size={16} /></button>
  </div>
{/snippet}

{#if panel && workspace}
  <Dialog title={panel} onclose={() => { if (panel === 'Hand off') clearHandoff(); panel = undefined }}
    --dialog-width={panel === 'Settings' ? '760px' : panel === 'Hand off' ? '640px' : undefined}>
    {#if panel === 'Projects'}
      <button class="item" aria-label="Open project" onclick={() => openProject()}><FolderPlus size={17} />Open project<kbd>{modifier} O</kbd></button>
      {#each workspace.projects as item (item.path)}
        <div class="row project">
          <button class="item" title={item.path} onclick={() => openProject(item.path)}>
            <Folder size={17} /><span class="truncate">{item.name}</span>
            {#if project?.path === item.path}<Check size={15} />{/if}
          </button>
          <button class="icon" title={revealLabel} aria-label="{revealLabel} · {item.name}"
            onclick={() => reveal(item.path)}><FolderOpen size={17} /></button>
          <button class="icon" aria-label="New session in {item.name}" title="New session in {item.name}"
            onclick={() => newSession(item.path)}><Plus size={17} /></button>
        </div>
        <div class="threads">
          {#each [...activeThreads.filter(t => t.project.path === item.path), ...archivedThreads.filter(t => t.project.path === item.path)] as thread (thread.id)}
            {@render sessionRow(thread)}
          {:else}
            <small>No sessions yet</small>
          {/each}
        </div>
      {/each}
    {:else if panel === 'Search' || panel === 'Recent sessions'}
      {#if panel === 'Search'}
        <input type="search" aria-label="Search sessions" placeholder="Search sessions and messages…" bind:value={query} />
      {:else}
        <div class="summary-bar">
          <p>{running} running{#if waiting} · {waiting} waiting{/if}</p>
          {#if settled.length}
            <button class="text-action" onclick={() => archiveThreads(settled)}>Archive settled ({settled.length})</button>
          {/if}
        </div>
      {/if}
      <div class="results">
        {#if panel === 'Recent sessions'}
          {#each activeThreads as thread (thread.id)}
            {@render sessionRow(thread)}
          {:else}
            <p>{archivedThreads.length ? 'No active sessions.' : 'Your sessions will appear here after you send a message.'}</p>
          {/each}
          {#if archivedThreads.length}
            <details class="archived-group" open={!activeThreads.length}>
              <summary>Archived ({archivedThreads.length})</summary>
              {#each archivedThreads as thread (thread.id)}
                {@render sessionRow(thread)}
              {/each}
            </details>
          {/if}
        {:else}
          {#each [...activeThreads, ...archivedThreads].filter(t => matchesSearch(t, query)) as thread (thread.id)}
            {@render sessionRow(thread)}
          {:else}
            <p>{threads.length ? 'No matching sessions.' : 'Your sessions will appear here after you send a message.'}</p>
          {/each}
        {/if}
      </div>
      {#if panel === 'Search' && !active}
        <div class="starters">
          <small>Prompt shortcuts</small>
          {#each starters.filter(s => s.name.toLowerCase().includes(query.toLowerCase())) as starter (starter.name)}
            <button class="item" onclick={() => {
              draft.draft = starter.prompt
              panel = undefined
              tick().then(() => composer?.focus())
            }}>
              <starter.icon size={16} />{starter.name}
            </button>
          {:else}
            <p>No matching shortcuts.</p>
          {/each}
        </div>
      {/if}
    {:else if panel === 'Settings'}
      <Settings {workspace} {checkingClis} {modifier} {setupAgent} ondefaultagent={changeDefaultAgent}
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
        onterminal={workspace.claudeTerminal ? openTerminal : undefined} />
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
  .session-bar .icon:disabled { opacity: .4; cursor: default; }
  .session-bar .icon:disabled:hover { background: none; color: var(--muted); }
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
  .lineage {
    flex: none;
    max-width: 34%;
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
  }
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
  .usage { display: flex; gap: 14px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .usage strong { font-weight: 550; color: var(--text); }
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
  .summary-bar { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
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
  .threads:last-child { margin-bottom: 0; }
  small { margin-left: auto; font-size: 12px; color: var(--muted); white-space: nowrap; }
  p { color: var(--muted); font-size: 13px; line-height: 1.6; }
  kbd, input, .actions button { background: var(--surface); border: 1px solid var(--edge); border-radius: 7px; padding: 7px 10px; }
  kbd { font-size: 12px; padding: 2px 7px; margin-left: auto; color: var(--muted); }
  input { width: 100%; }
  input::placeholder { color: var(--muted); }
  .results { margin-top: 14px; }
  .row { display: flex; align-items: center; gap: 3px; }
  /* Hover fills extend past the text so icons line up with the dialog title. */
  .item { width: calc(100% + 20px); min-width: 0; margin-inline: -10px; padding: 10px; border-radius: 8px; gap: 10px; }
  .row .item { margin-right: 0; }
  .item:hover { background: var(--hover); }
  .item[aria-current="true"] { background: var(--selected); }
  .item small { max-width: 36%; }
  .starters, .project { border-top: 1px solid var(--line); padding-top: 10px; margin-top: 10px; }
  .threads { margin: 0 0 8px 8px; border-left: 1px solid var(--line); padding-left: 18px; }
  .threads > small, .starters small { display: block; padding: 6px 0; }
  .actions { display: flex; gap: 10px; justify-content: end; margin-top: 20px; }
  .actions button:last-child { color: #ffb8b8; }
  @media (max-height: 720px) {
    .session-bar { height: 50px; }
  }
</style>
