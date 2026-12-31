<script lang="ts">
  import { onMount, tick } from 'svelte'
  import {
    Archive, ArrowUpRight, BookOpen, Bug, Check, CircleAlert, Copy, FileDiff, Gauge, GitBranch,
    GitPullRequest, LoaderCircle, PanelLeft, Tag, TriangleAlert, X
  } from '@lucide/svelte'
  import {
    agentIds, agentInstalled, chatAvailable, maxAttachments,
    type AgentId, type AgentSetupUpdate, type ApplyResult, type Attachment, type CleanUpResult, type Configuration, type ContextMode,
    type HandoffCapsule, type HandoffDistillResult, type HandoffMode, type HandoffReturnPayload, type HandoffSuggestion,
    type IssueDetails, type PastSession, type PromptContextPayload, type PromptOutcome, type Resolution, type Setting, type Settings as AgentSettings,
    type SubagentMode, type UnsavedWork, type Workspace, type WorktreeInfo
  } from '../../shared/bridge'
  import {
    activeSession, agents, anyRunning, append, appendSubagentUpdate, canArchive, childThreadsOf, collectTouchedFiles, contextModes,
    editPoint, ensureSessions, errorText, findSubagent, findThreadBySession, formatCapsuleMarkdown, formatReturnMarkdown, hasContent,
    highestAttention, isRunning, isSubagentActive, messageText, moveThread, needsContextBridge, nextContextMode, parentThreadOf, plainOutput,
    recordRejectedReview, restoreThread, startsOver, summarizeThreadForAttachment, threadParticipants, threadSessionIds, threadState,
    titleFrom, turnCount, type Draft, type QueuedMessage, type Thread, type ThreadNavigation
  } from './workspace'
  import { savedThread, stored, unsaved } from './history'
  import { transcript } from './transcript'
  import { commentsAttachment } from './changes'
  import { stopReview } from './review'
  import BlackboardPanel from './BlackboardPanel.svelte'
  import ChangesView from './ChangesView.svelte'
  import ClaudeTerminal from './ClaudeTerminal.svelte'
  import Composer, { type OutputSource } from './Composer.svelte'
  import ConflictsPanel from './ConflictsPanel.svelte'
  import Conversation from './Conversation.svelte'
  import Dialog from './Dialog.svelte'
  import GitButton from './GitButton.svelte'
  import GitPanel from './GitPanel.svelte'
  import HandoffDialog, { type HandoffConfirmOptions } from './HandoffDialog.svelte'
  import HandoffSuggestionBar from './HandoffSuggestionBar.svelte'
  import ImportPanel from './ImportPanel.svelte'
  import IssueDialog from './IssueDialog.svelte'
  import LineageBar from './LineageBar.svelte'
  import ProjectPicker from './ProjectPicker.svelte'
  import { preferences, setPreference } from './preferences.svelte'
  import { repositoryAt } from './repository.svelte'
  import ReturnHandoffDialog, { type ReturnHandoffOptions } from './ReturnHandoffDialog.svelte'
  import ReviewCard from './ReviewCard.svelte'
  import SaveThread from './SaveThread.svelte'
  import SessionMenu from './SessionMenu.svelte'
  import Settings from './Settings.svelte'
  import Sidebar from './Sidebar.svelte'
  import TagsPanel from './TagsPanel.svelte'
  import ThreadsPanel from './ThreadsPanel.svelte'
  import ThreadTitle from './ThreadTitle.svelte'
  import { applyLimits, limitNotice, selectedModel, watchLimits } from './usage.svelte'
  import UpdateButton from './UpdateButton.svelte'
  import UsagePanel from './UsagePanel.svelte'
  import Wordmark from './Wordmark.svelte'

  type Panel = 'Threads' | 'Settings' | 'Close session' | 'Hand off' | 'Tags' | 'Past sessions' | 'Resolve conflicts' | 'Discard worktree' | 'Start from an issue'
  type HandoffPreset = {
    intent?: 'thread' | 'subagent'
    goal?: string
    brief?: string
    target?: AgentId | 'claude-terminal'
    mode?: HandoffMode
    isolateWorktree?: boolean
    seedDirtyChanges?: boolean
    suggestionId?: string
  }
  type WorktreeTarget = { worktree: WorktreeInfo; thread: Thread; subagentId?: string }

  const starters = [
    { name: 'Explore codebase', icon: BookOpen, prompt: 'Walk me through the project structure and explain how the main pieces fit together.' },
    { name: 'Review changes', icon: GitPullRequest, prompt: 'Review the current changes for bugs, regressions, and missing tests.' },
    { name: 'Find bugs', icon: Bug, prompt: 'Look for likely bugs in this project. Explain the most important ones with file references.' }
  ]

  const api = window.nimbus
  let sidebar = $state(true)
  let panel = $state<Panel>()
  let setupAgent = $state<AgentId>()
  let settingsSection = $state<'prompts' | 'connections'>()
  let query = $state('')
  let error = $state('')
  let pathFeedback = $state.raw<{ folder: string; text: string; failed?: boolean }>()
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined
  let workspace = $state<Workspace>()
  let path = $state('')
  let threads = $state<Thread[]>([])
  let activeThreads = $derived(threads.filter(t => !t.archived))
  // The Threads dialog is newest first. Append new shortcuts at the bottom of the rail, below pinned threads.
  let rail = $derived.by(() => {
    const ordered = activeThreads.toReversed()
    return [...ordered.filter(t => t.pinned), ...ordered.filter(t => !t.pinned)]
  })
  let knownTags = $derived([...new Set(threads.flatMap(t => t.tags ?? []))].sort((a, b) => a.localeCompare(b)))
  let navigation = $state.raw<ThreadNavigation>()
  let terminalCount = 0
  let active = $state<Thread>()
  let closing = $state<Thread>()
  // What closing a thread or discarding its worktree would delete for good.
  let losing = $state.raw<UnsavedWork>()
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
  // Threads from an earlier run whose agent hasn't been reached yet.
  const dormant = new Set<string>()
  let loaded = $state(false)
  let handoffToken = 0
  let returnToken = 0
  let activeDistillId: string | undefined
  let composer = $state<Composer>()
  const terminalViews = $state<Record<string, ClaudeTerminal | undefined>>({})
  // Sent messages, oldest first. Kept only until the window closes.
  let history = $state.raw<string[]>([])
  let updateButton = $state<UpdateButton>()
  let conversation = $state<Conversation>()
  let threadTitle = $state<ThreadTitle>()
  let current = $derived(active ?? draft)
  let project = $derived(active?.project ?? workspace?.projects.find(p => p.path === path))
  let repository = $derived(project && repositoryAt(project.path))
  let gitPanel = $state<GitPanel>()
  let gitOpener: Element | null = null
  let openingGit: typeof repository
  let working = $derived(!!project && threads.some(t => t.project.path === project.path && isRunning(t) && !t.terminal))
  let writer = $derived.by(() => {
    if (!workspace) return
    const { launchers } = workspace
    return [current.agent, ...agentIds].find(agent => chatAvailable(launchers[agent]))
  })
  let running = $derived(activeThreads.filter(t => anyRunning(t)).length)
  let waiting = $derived(activeThreads.filter(t => threadState(t) === 'waiting').length)
  let hiddenAttention = $derived(!sidebar ? highestAttention(activeThreads) : undefined)
  let mac = $derived(workspace?.platform === 'darwin')
  let revealLabel = $derived(mac ? 'Show in Finder' : 'Show in Explorer')
  let modifier = $derived(mac ? '⌘' : 'Ctrl')
  let usageOpen = $state(false)
  let blackboardOpen = $state(false)
  let menuOpen = $state(false)
  let lineageOpen = $state(false)
  let handoffSource = $state<Thread>()
  let handoffFromMessageId = $state<string>()
  let handoffCapsule = $state<HandoffCapsule>()
  let handoffPreset = $state<HandoffPreset>()
  let handoffLoading = $state(false)
  let handoffError = $state('')
  let returnOpen = $state(false)
  let returnChild = $state<Thread>()
  let returnParent = $state<Thread>()
  let returnCapsule = $state<HandoffCapsule>()
  let returnHasUnappliedWorktree = $state(false)
  let pendingReturnAfterConflict = $state<{ child: Thread; parent: Thread; options: ReturnHandoffOptions; capsule?: HandoffCapsule }>()
  let cleanUpMessage = $state('')
  let worktreeBusy = $state(false)
  let worktreeMessage = $state<{ text: string; tone: 'ok' | 'warn' }>()
  let conflicts = $state.raw<ApplyResult>()
  let conflictTarget = $state<WorktreeTarget>()
  let discardTarget = $state<WorktreeTarget>()
  // Shows the open thread's changes instead of its conversation, and only one turn's when there's a turn.
  let reviewing = $state(false)
  let reviewedTurn = $state<string>()
  // The model each agent would use next: the open session's, or the newest one that has started.
  let models = $derived({ codex: modelFor('codex'), claude: modelFor('claude'), antigravity: modelFor('antigravity') })
  let otherAvailableAgents = $derived(
    workspace ? agentIds.filter(a => a !== current.agent && chatAvailable(workspace!.launchers[a])) : []
  )
  let notice = $derived(active?.settings || (workspace && agentInstalled(workspace.launchers[current.agent]))
    ? limitNotice(current.agent, selectedModel(current.settings), otherAvailableAgents) : undefined)
  // Worth showing only once there's little room left. The session menu always has the numbers.
  let contextUsed = $derived(active?.usage && active.usage.size > 0 ? Math.round(active.usage.used / active.usage.size * 100) : 0)
  let matchingStarters = $derived(!active && !hasContent(draft) && (query.trim() || !threads.length)
    ? starters.filter(s => s.name.toLowerCase().includes(query.trim().toLowerCase())) : [])
  let activeParticipants = $derived(active && !active.terminal ? threadParticipants(active) : [])
  let activeParent = $derived(active ? parentThreadOf(threads, active) : undefined)
  let activeChildren = $derived(active ? childThreadsOf(threads, active) : [])
  let showOverview = $derived(
    !!active && !active.terminal && (
      activeParticipants.length > 1 || !!activeParent || !!active.handoff ||
      activeChildren.length > 0 || (active.subagents?.length ?? 0) > 0 || !!active.worktree
    )
  )
  // Only while there's still a choice to make. Once the message is sent, the thread shows what was used.
  let contextMode = $derived(active && !active.busy && needsContextBridge(active, active.agent) ? nextContextMode(active) : undefined)
  let attachableThreads = $derived(
    threads
      .filter(t => !t.terminal && t !== active && !active?.attachedThreads?.some(a => a.threadId === t.id))
      .map(t => ({ id: t.id, title: t.title, agents: threadParticipants(t), project: t.project.name }))
  )
  // ReviewCard filters out the active request's own agent so multi-worker switching stays accurate.
  let reviewOtherAgents = $derived(
    workspace ? agentIds.filter(a => chatAvailable(workspace!.launchers[a])) : []
  )
  // Whoever made the changes comes last. A fresh session can still catch something.
  let changeReviewers = $derived.by(() => {
    if (!workspace || !active) return []
    const { launchers } = workspace
    const authors = threadParticipants(active)
    return agentIds.filter(a => chatAvailable(launchers[a])).sort((a, b) => Number(authors.includes(a)) - Number(authors.includes(b)))
  })
  let handoffRecommendedAgent = $derived.by(() => {
    if (!workspace || !handoffSource || handoffSource.terminal) return undefined
    if (handoffSource.agent === 'claude' && !preferences.claudeLimits) return undefined
    const { launchers } = workspace
    return limitNotice(handoffSource.agent, selectedModel(handoffSource.settings), agentIds.filter(a => chatAvailable(launchers[a])))?.switchTo
  })

  $effect(() => {
    if (workspace) void api.setBadge(waiting).catch(() => {})
  })

  const homeDraft = () => ({ text: draft.draft.slice(0, 100_000), attachments: $state.snapshot(draft.attachments), agent: draftAgent, project: path || undefined })
  $effect(() => {
    if (!loaded) return
    const next = homeDraft()
    const timer = setTimeout(() => void api.saveDraft(next).catch(() => {}), 500)
    return () => clearTimeout(timer)
  })

  let saveFailed = false
  function reportSave(e: unknown) {
    // Once is enough. A full disk would otherwise bring this back every second.
    if (!saveFailed) error = 'Couldn’t save your conversations. ' + errorText(e)
    saveFailed = true
  }

  function saveBeforeClosing() {
    if (!loaded) return
    const changed = threads.filter(t => !t.terminal && (unsaved.has(t.id) || !stored.has(t.id)))
    api.flushHistory(changed.map(savedThread), homeDraft())
  }

  function addThread(thread: Thread) {
    thread.createdAt ??= Date.now()
    threads.unshift(thread)
    return threads[0]
  }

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
    const loading = api.loadHistory().catch(e => {
      error = 'Couldn’t open your saved conversations. ' + errorText(e)
      return undefined
    })
    Promise.all([api.workspace(), loading]).then(([data, saved]) => {
      if (unmounted) return
      if (saved) {
        const resumable = new Set(saved.resumable)
        threads = saved.threads.map(item => restoreThread(item, resumable)).sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
        for (const { id } of threads) {
          stored.set(id, '')
          dormant.add(id)
        }
        if (saved.unreadable) {
          error = saved.unreadable === 1 ? 'One saved conversation couldn’t be read.' : `${saved.unreadable} saved conversations couldn’t be read.`
        }
      }
      workspace = { ...data, ...early?.setup }
      checkingClis = early?.checking ?? !!data.checkingClis
      draftAgent = startAgent()
      path = data.projects[0]?.path ?? ''
      const unsent = saved?.draft
      if (unsent && (unsent.text || unsent.attachments?.length)) {
        if (agentInstalled(workspace.launchers[unsent.agent])) {
          draftAgent = unsent.agent
          pickedAgent = true
        }
        drafts[draftAgent].draft = unsent.text
        drafts[draftAgent].attachments = unsent.attachments
        if (data.projects.some(p => p.path === unsent.project)) path = unsent.project!
      }
      // Nothing is written until what was there has been read.
      loaded = !!saved
      draftProject = path
      // Pass the reactive copy, which follows later CLI checks.
      stopLimits = watchLimits(workspace)
      preloadAvailable(path)
      tick().then(() => {
        if (document.activeElement === document.body) composer?.focus()
      })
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
          if (!update.refreshed && !hadReviews) notify(thread, 'needs your input', 'attention', update.source?.agent ?? agent)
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
    const stopSubagentUpdates = api.onSubagentUpdate(update => {
      const parentThreadId = update.type === 'created' ? update.run.parentThreadId : update.parentThreadId
      const parentThread = threads.find(t => t.id === parentThreadId)
      if (!parentThread) return
      const prev = update.type !== 'created' ? findSubagent(parentThread, update.id)?.status : undefined
      const hadReviews = (parentThread.reviews?.length ?? 0) > 0
      appendSubagentUpdate(parentThread, update)
      if (update.type === 'session') {
        if (update.update.type === 'review') {
          if (!update.update.refreshed && !hadReviews) {
            const sub = findSubagent(parentThread, update.id)
            notify(parentThread, 'needs your input', 'attention', update.update.source?.agent ?? sub?.agent ?? parentThread.agent)
          }
        } else if (update.update.type === 'dismiss') {
          if (!parentThread.reviews?.length) void api.dismissNotification(parentThread.id).catch(() => {})
        }
      } else if (update.type === 'patch') {
        const next = update.patch.status
        const sub = findSubagent(parentThread, update.id)
        const speaker = sub?.agent ?? parentThread.agent
        const viewing = active === parentThread && windowFocused
        if (next === 'waiting' && prev !== 'waiting' && !hadReviews) {
          notify(parentThread, 'needs your input', 'attention', speaker)
        } else if (next === 'completed' && prev && prev !== 'completed') {
          if (!viewing && !parentThread.archived && !anyRunning(parentThread)) parentThread.attention = 'ready'
          notify(parentThread, 'finished a subagent task', 'completion', speaker)
        } else if (next === 'failed' && prev && prev !== 'failed') {
          if (!viewing && !parentThread.archived) parentThread.attention = 'problem'
          notify(parentThread, 'ran into a problem', 'attention', speaker)
        }
      }
    })
    const stopHandoffSuggestions = api.onHandoffSuggestion(suggestion => {
      const thread = threads.find(t => t.id === suggestion.threadId)
      if (!thread || thread.handoffSuggestions?.some(s => s.id === suggestion.id)) return
      thread.handoffSuggestions = [...thread.handoffSuggestions ?? [], suggestion]
    })
    return () => {
      unmounted = true
      clearTimeout(undoTimer)
      clearTimeout(feedbackTimer)
      cancelActiveDistill()
      stopAgentSetup()
      stopOpening()
      stopUpdates()
      stopSubagentUpdates()
      stopHandoffSuggestions()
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

  function cancelActiveDistill() {
    if (!activeDistillId) return
    const id = activeDistillId
    activeDistillId = undefined
    void api.cancelDistill(id).catch(() => {})
  }

  function clearHandoff() {
    handoffToken++
    cancelActiveDistill()
    handoffSource = undefined
    handoffFromMessageId = undefined
    handoffCapsule = undefined
    handoffPreset = undefined
    handoffLoading = false
    handoffError = ''
  }

  function closeReturnDialog() {
    returnToken++
    cancelActiveDistill()
    returnOpen = false
    returnChild = undefined
    returnParent = undefined
    returnCapsule = undefined
    returnHasUnappliedWorktree = false
  }

  function show(name: Panel, agent?: AgentId) {
    navigation = undefined
    if (name !== 'Hand off') clearHandoff()
    if (name !== 'Resolve conflicts') {
      conflictTarget = undefined
      pendingReturnAfterConflict = undefined
    }
    if (name !== 'Discard worktree') discardTarget = undefined
    panel = name
    setupAgent = agent
    settingsSection = undefined
    query = ''
  }

  function fillPrompt(prompt: string) {
    draft.draft = prompt
    panel = undefined
    tick().then(() => composer?.focus())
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
    connect(active)
    tick().then(() => composer?.focus())
  }

  // Starts a thread's agent, so its settings and commands are there before the next message.
  function connect(thread: Thread) {
    const session = activeSession(thread)
    const { agent } = session
    if (session.settings || session.configuring || session.preloading || session.closed) return
    if (!workspace || !chatAvailable(workspace.launchers[agent])) return
    session.preloading = true
    thread.preloading = true
    void api.preload({
      id: session.sessionId, agent, project: thread.project.path,
      threadId: thread.id, readOnly: session.role === 'cold-read'
    }).then(settings => {
      if (settings) {
        session.settings = settings
        if (thread.agent === agent) thread.settings = settings
      }
    }).catch(() => {}).finally(() => {
      session.preloading = false
      if (thread.agent === agent) thread.preloading = false
    })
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
    showConversation()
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

  function showConversation() {
    reviewing = false
    reviewedTurn = undefined
  }

  function showChanges(turn?: string) {
    reviewedTurn = turn
    reviewing = true
  }

  function toggleChanges() {
    if (reviewing) showConversation()
    else showChanges()
  }

  async function findInConversation() {
    showConversation()
    await tick()
    conversation?.find()
  }

  async function toggleTurn(thread: Thread, id: string) {
    const turn = await api.toggleTurn(thread.id, id)
    const message = thread.messages.find(m => m.turn?.id === id)
    if (message) message.turn = turn
  }

  function select(thread: Thread) {
    navigation = undefined
    if (thread !== active) showConversation()
    panel = undefined
    worktreeMessage = undefined
    active = thread
    settleAttention(thread)
    // A worktree isn't a project to start other sessions in.
    const home = thread.worktree?.parentProject ?? thread.project.path
    if (!hasContent(draft) && workspace?.projects.some(p => p.path === home)) path = home
    if (dormant.delete(thread.id) && !thread.terminal && !thread.archived) connect(thread)
    tick().then(() => composer?.focus())
  }

  function rename(thread: Thread, title: string) {
    thread.title = title
    thread.titled = 'user'
    const owner = thread.sessions?.[threadParticipants(thread)[0]]
    // The agent's own list is a convenience. The name in Nimbus is already saved.
    if (owner && !thread.terminal) void api.renameSession(owner.sessionId, title).catch(() => {})
  }

  async function copyTranscript(thread: Thread) {
    try { await api.copyText(transcript(thread)) }
    catch (e) { error = 'Couldn’t copy the transcript. ' + errorText(e) }
  }

  async function copyPath(button: HTMLButtonElement, folder: string, kind: string) {
    pathFeedback = undefined
    let failed = false
    try {
      await api.copyText(folder)
    } catch {
      failed = true
    }
    if (document.activeElement !== button) return
    const text = failed ? `Couldn’t copy ${kind.toLowerCase()} path` : `${kind} path copied`
    pathFeedback = { folder, text, failed }
    clearTimeout(feedbackTimer)
    feedbackTimer = setTimeout(() => pathFeedback = undefined, failed ? 4000 : 1800)
  }

  async function exportTranscript(thread: Thread) {
    try { await api.exportTranscript(thread.title, transcript(thread)) }
    catch (e) { error = 'Couldn’t export the transcript. ' + errorText(e) }
  }

  async function importSession(agent: AgentId, past: PastSession) {
    if (!workspace) return
    const id = crypto.randomUUID()
    const imported = await api.importSession({ id, agent, past: past.id })
    if (!imported) return
    const { project, settings, updates } = imported
    const thread: Thread = {
      id, project, agent, settings, title: imported.title, messages: [], busy: false, closed: false, draft: '',
      participants: [agent], titled: 'agent'
    }
    const session = ensureSessions(thread)[agent]!
    for (const update of updates) append(thread, update, { agent, sessionId: id })
    session.lastSeenTurnIndex = turnCount(thread)
    if (!workspace.projects.some(p => p.path === project.path)) workspace.projects.push(project)
    select(addThread(thread))
  }

  function openImported(sessionId: string) {
    const match = findThreadBySession(threads, sessionId)
    if (match) select(match.thread)
  }

  async function openProject(nextPath = '') {
    if (!workspace) return
    try {
      if (!nextPath) {
        const selected = await api.openProject()
        if (!selected) return
        nextPath = selected.path
        if (!workspace.projects.some(p => p.path === selected.path)) workspace.projects.push(selected)
      } else {
        void api.useProject(nextPath).catch(() => {})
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

  async function forgetProject(projectPath: string) {
    if (!workspace) return
    for (const id of await api.forgetProject(projectPath)) {
      const match = findThreadBySession(threads, id)
      if (!match) continue
      const { thread, agent } = match
      const session = ensureSessions(thread)[agent]
      if (session) session.lastSeenTurnIndex = 0
      if (thread.agent === agent && startsOver(thread)) thread.pendingContextMode ??= 'full'
    }
    workspace.projects = workspace.projects.filter(p => p.path !== projectPath)
    if (path !== projectPath) return
    path = workspace.projects[0]?.path ?? ''
    resetAllDrafts(true)
    preloadAvailable(path)
  }

  async function reveal(projectPath: string) {
    panel = undefined
    try { await api.revealProject(projectPath) }
    catch (e) { error = errorText(e) }
  }

  // Another thread can carry on in the same worktree, and keeps it.
  function heirOf(thread: Thread) {
    return thread.worktree && threads.find(t => t !== thread && t.project.path === thread.worktree?.path)
  }

  // Undefined when nothing would be lost.
  async function unsavedWork(worktree: WorktreeInfo): Promise<UnsavedWork | undefined> {
    const work = await api.worktreeWork(worktree.path)
    return work.files || work.commits ? work : undefined
  }

  function unsharedSubagentWorktrees(thread: Thread) {
    const seen = new Set<string>()
    const result: WorktreeInfo[] = []
    for (const sub of thread.subagents ?? []) {
      const wt = sub.worktree
      if (!wt || sub.promotedThreadId || seen.has(wt.path)) continue
      if (threads.some(other => other !== thread && other.project.path === wt.path)) continue
      seen.add(wt.path)
      result.push(wt)
    }
    return result
  }

  async function confirmClose(thread: Thread) {
    losing = undefined
    const checkWorktrees: WorktreeInfo[] = []
    if (thread.worktree && !heirOf(thread)) checkWorktrees.push(thread.worktree)
    for (const wt of unsharedSubagentWorktrees(thread)) {
      if (!checkWorktrees.some(existing => existing.path === wt.path)) checkWorktrees.push(wt)
    }
    if (checkWorktrees.length) {
      try {
        let files = 0
        let commits = 0
        for (const wt of checkWorktrees) {
          const work = await unsavedWork(wt)
          if (work) {
            files += work.files
            commits += work.commits
          }
        }
        if (files || commits) losing = { files, commits }
      } catch (e) {
        return void (error = 'Couldn’t check this thread’s worktree, so it’s still open. ' + errorText(e))
      }
    }
    if (!isRunning(thread) && !preferences.confirmIdleClose && !losing) return closeSession(thread)
    closing = thread
    show('Close session')
  }

  function describeWork({ files, commits }: UnsavedWork) {
    return [
      files ? files + (files === 1 ? ' file that isn’t committed' : ' files that aren’t committed') : '',
      commits ? commits + (commits === 1 ? ' commit that isn’t' : ' commits that aren’t') + ' pushed or on another branch' : ''
    ].filter(Boolean).join(' and ')
  }

  function isSessionOwnedByOther(thread: Thread, sessionId: string) {
    return threads.some(other => other !== thread && Object.values(other.sessions ?? {}).some(s => s?.sessionId === sessionId))
  }

  function archiveThreads(batch: Thread[]) {
    const targets = batch.filter(canArchive)
    if (!targets.length) return
    for (const thread of targets) {
      thread.archived = true
      thread.archivedAt = Date.now()
      thread.attention = undefined
      for (const sid of threadSessionIds(thread)) {
        if (!isSessionOwnedByOther(thread, sid)) void api.parkSession(sid).catch(() => {})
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

  function selectThreadById(threadId: string) {
    const target = threads.find(t => t.id === threadId)
    if (target) select(target)
  }

  function fallbackMessagesFor(thread: Thread) {
    if (thread.terminal) return []
    let turn = 0
    const stamped: { message: Thread['messages'][number]; turnIndex: number }[] = []
    for (const m of thread.messages) {
      if (m.type === 'user' && !m.steered) turn++
      if (m.type === 'thought' || m.type === 'divider' || m.type === 'changes' || m.type === 'subagent') continue
      stamped.push({ message: m, turnIndex: turn })
    }
    // The first message says what the thread is for. After that, the latest ones matter most.
    const chosen = stamped.length > 300 ? [stamped[0], ...stamped.slice(-299)] : stamped
    return chosen.map(({ message: m, turnIndex }) => ({
      id: m.id,
      type: m.type as 'user' | 'text' | 'error' | 'status' | 'tool' | 'plan',
      agent: m.agent ?? thread.agent,
      text: messageText(m).slice(0, 20_000),
      toolStatus: m.tool?.status,
      locations: m.tool?.locations?.map(l => l.path).filter(Boolean).slice(0, 100),
      turnIndex
    }))
  }

  function syncRejectedReviews(thread: Thread, capsule: HandoffCapsule) {
    for (const item of capsule.negativeSpace) {
      if (item.kind === 'rejected-review') {
        recordRejectedReview(thread, { id: item.id, agent: thread.agent, summary: item.summary })
      }
    }
  }

  function resolveCursorForMessage(thread: Thread, messageId?: string) {
    if (!messageId) return undefined
    const msg = thread.messages.find(m => m.id === messageId)
    return msg?.cursorAfter ?? msg?.cursor
  }

  function recentTranscriptFor(thread: Thread, capsule?: HandoffCapsule) {
    if (capsule?.recentTurns?.length) return capsule.recentTurns
    return thread.messages
      .filter(m => m.type === 'user' || m.type === 'text')
      .slice(-24)
      .map(m => ({
        role: (m.type === 'user' ? 'user' : 'assistant') as 'user' | 'assistant',
        agent: m.agent,
        text: messageText(m).slice(0, 20_000)
      }))
  }

  async function distillFor(source: Thread, capsule: HandoffCapsule, goal: string, agent: AgentId): Promise<HandoffDistillResult> {
    cancelActiveDistill()
    const id = crypto.randomUUID()
    activeDistillId = id
    try {
      return await api.distillHandoff($state.snapshot({
        id,
        threadId: source.id,
        project: source.project.path,
        agent,
        sourceTitle: source.title,
        goal: goal.trim() || undefined,
        capsule,
        transcript: recentTranscriptFor(source, capsule)
      }))
    } finally {
      if (activeDistillId === id) activeDistillId = undefined
    }
  }

  async function loadTargetSettings(agent: AgentId): Promise<AgentSettings | undefined> {
    const targetPath = handoffSource?.project.path ?? project?.path
    const fromSource = handoffSource?.sessions?.[agent]?.settings ?? (handoffSource?.agent === agent ? handoffSource.settings : undefined)
    if (fromSource) return fromSource
    if (drafts[agent].settings && (!targetPath || draftProject === targetPath)) return drafts[agent].settings
    const fromThread = threads.find(t =>
      !t.terminal && (!targetPath || t.project.path === targetPath) && (t.sessions?.[agent]?.settings || (t.agent === agent && t.settings))
    )
    const cached = fromThread?.sessions?.[agent]?.settings ?? (fromThread?.agent === agent ? fromThread.settings : undefined)
    if (cached) return cached
    if (targetPath && draftProject === targetPath && workspace && chatAvailable(workspace.launchers[agent])) {
      await preloadAgent(agent, targetPath, true)
      return drafts[agent].settings
    }
    return drafts[agent].settings
  }

  async function applyTargetChoices(thread: Thread, choices?: Partial<Record<Setting, string>>) {
    if (!choices) return
    const entries = (['model', 'thought_level', 'mode'] as const).flatMap(setting =>
      choices[setting] ? [[setting, choices[setting]!] as const] : []
    )
    if (!entries.length) return
    const session = activeSession(thread)
    for (const [setting, value] of entries) {
      try {
        const next = await api.configure({
          id: session.sessionId,
          agent: session.agent,
          project: thread.project.path,
          threadId: thread.id,
          readOnly: session.role === 'cold-read',
          change: { setting, value }
        })
        append(thread, { type: 'settings', settings: next }, { agent: session.agent, sessionId: session.sessionId })
      } catch {
        // Leave the agent's default if a choice is unavailable for this target.
      }
    }
  }

  async function openHandoff(fromMessageId?: string, preset?: HandoffPreset) {
    if (!active || !workspace) return
    const source = active
    const token = ++handoffToken
    navigation = undefined
    handoffSource = source
    handoffFromMessageId = fromMessageId
    handoffCapsule = undefined
    handoffPreset = preset
    handoffError = ''
    handoffLoading = true
    panel = 'Hand off'
    try {
      const fromCursor = resolveCursorForMessage(source, fromMessageId)
      const capsule = await api.prepareHandoff($state.snapshot({
        threadId: source.id,
        project: source.project.path,
        sourceSessionIds: source.terminal ? [] : threadSessionIds(source),
        activeSessionId: source.terminal ? undefined : activeSession(source).sessionId,
        sourceTitle: source.title,
        sourceAgents: source.terminal ? ['claude'] : threadParticipants(source),
        fromMessageId,
        fromCursor,
        rejectedReviews: source.rejectedReviews?.map(r => ({
          id: r.id, agent: r.agent, summary: r.summary, turnIndex: r.turnIndex
        })),
        fallbackMessages: fallbackMessagesFor(source)
      }))
      if (token !== handoffToken) return
      syncRejectedReviews(source, capsule)
      handoffCapsule = capsule
    } catch (e) {
      if (token !== handoffToken) return
      handoffError = errorText(e)
    } finally {
      if (token === handoffToken) handoffLoading = false
    }
  }

  function buildHandoffPayload(
    source: Thread,
    capsule: HandoffCapsule,
    options: HandoffConfirmOptions,
    modeToUse: HandoffMode
  ): { contextMode: ContextMode; context: PromptContextPayload; detailParts: string[] } {
    const contextMode: ContextMode = modeToUse === 'cold-read' ? 'cold-read' : modeToUse === 'full' ? 'full' : 'relay'
    const selectedDecisions = contextMode === 'cold-read' ? [] : options.selectedDecisions
    const decisionTexts = contextMode === 'cold-read'
      ? undefined
      : capsule.decisions.filter(d => selectedDecisions.includes(d.id)).map(d => d.summary)
    const negativeTexts = capsule.negativeSpace
      .filter(n => options.selectedNegativeSpace.includes(n.id))
      .map(n => n.summary)
    const undoneFiles = capsule.checkpoint?.undoneFiles?.length ? capsule.checkpoint.undoneFiles : undefined
    const touchedFiles = capsule.touchedFiles.length ? capsule.touchedFiles : undefined
    const git = options.includeGit && capsule.git.isRepo ? $state.snapshot(capsule.git) : undefined
    const customBrief = options.customBrief?.trim()

    let context: PromptContextPayload
    if (customBrief && contextMode === 'relay') {
      context = { mode: 'relay', brief: customBrief, undoneFiles }
    } else if (contextMode === 'full') {
      context = {
        mode: 'full',
        transcript: recentTranscriptFor(source, capsule),
        git,
        negativeSpace: negativeTexts,
        touchedFiles,
        undoneFiles
      }
    } else {
      context = {
        mode: contextMode,
        git,
        decisions: decisionTexts,
        negativeSpace: negativeTexts,
        touchedFiles,
        undoneFiles,
        recentReplies: contextMode === 'relay' && capsule.recentReplies?.length
          ? capsule.recentReplies.map(r => ({ agent: r.agent, text: r.text }))
          : undefined,
        readOnly: contextMode === 'cold-read' ? true : undefined
      }
    }

    const detailParts: string[] = []
    if (options.includeGit && capsule.git.isRepo) {
      detailParts.push(`Git: ${capsule.git.branch || 'detached'} (${capsule.git.changedFiles.length} changed)`)
    }
    if (decisionTexts?.length) detailParts.push(`Plan: ${decisionTexts.join('; ')}`)
    if (negativeTexts.length) detailParts.push(`What went wrong: ${negativeTexts.join('; ')}`)
    return { contextMode, context, detailParts }
  }

  async function runHandoff(
    source: Thread,
    capsule: HandoffCapsule,
    options: HandoffConfirmOptions,
    fromMessageId?: string,
    suggestionId?: string
  ) {
    if (!workspace) return
    if (suggestionId && source.handoffSuggestions?.length) {
      source.handoffSuggestions = source.handoffSuggestions.filter(s => s.id !== suggestionId)
    }
    const parentAgents = source.terminal ? (['claude'] as AgentId[]) : threadParticipants(source)
    const goalText = options.goal.trim()
    const effectiveCapsule: HandoffCapsule = { ...capsule, objective: goalText || capsule.objective }

    if (options.intent === 'subagent') {
      const targets: AgentId[] = options.targets?.length
        ? options.targets
        : options.target !== 'claude-terminal'
          ? [options.target]
          : []
      if (!targets.length) return
      const subagentMode: SubagentMode = options.subagentMode ?? (options.mode === 'cold-read' ? 'read-only' : 'edit')
      const modeForContext: HandoffMode = options.mode
      const { context } = buildHandoffPayload(source, effectiveCapsule, options, modeForContext)
      const parentSessionId = source.terminal ? source.id : activeSession(source).sessionId
      const isolateWorktree = subagentMode === 'edit' && options.isolateWorktree && capsule.git.isRepo && capsule.git.hasHead !== false
      const spawned = await Promise.allSettled(targets.map(agent =>
        api.spawnSubagent($state.snapshot({
          parentThreadId: source.id,
          parentSessionId,
          origin: 'user',
          agent,
          title: titleFrom(goalText || source.title),
          task: goalText || capsule.objective || source.title,
          mode: subagentMode,
          project: source.project.path,
          isolateWorktree,
          seedDirtyChanges: isolateWorktree ? options.seedDirtyChanges : undefined,
          context,
          choices: options.targetChoices
        }))
      ))
      const failed = spawned.find((item): item is PromiseRejectedResult => item.status === 'rejected')
      if (failed) error = 'Couldn’t start subagent. ' + errorText(failed.reason)
      if (active === source && reviewing) showConversation()
      return
    }

    if (options.target === 'claude-terminal' && !options.targets?.length) {
      const markdown = options.customBrief?.trim() || formatCapsuleMarkdown(
        effectiveCapsule, options.selectedDecisions, options.selectedNegativeSpace, options.includeGit
      )
      try {
        await api.copyText(markdown)
      } catch (e) {
        error = 'Couldn’t copy handoff brief. ' + errorText(e)
        return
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
          fromMessageId,
          fromMessageExcerpt: capsule.fromMessageLabel,
          origin: 'handoff'
        }
      }
      select(addThread(term))
      return
    }

    const targets: AgentId[] = options.targets?.length
      ? options.targets
      : [options.target as AgentId]
    const isFanout = targets.length > 1
    const createdThreads: Thread[] = []

    for (const targetAgent of targets) {
      let targetProject = source.project
      let worktree: WorktreeInfo | undefined
      if (options.isolateWorktree && capsule.git.isRepo && capsule.git.hasHead !== false) {
        try {
          const wtLabel = isFanout ? `${agents[targetAgent].name}-${goalText || source.title}` : (goalText || source.title)
          worktree = await api.createWorktree(source.project.path, wtLabel, { seedDirtyChanges: options.seedDirtyChanges })
          targetProject = { name: source.project.name, path: worktree.path }
        } catch (e) {
          error = 'Couldn’t create Git worktree. ' + errorText(e)
          continue
        }
      }

      const newThreadId = crypto.randomUUID()
      let modeToUse: HandoffMode = isFanout && options.mode === 'fork' ? 'capsule' : options.mode
      const canForkTarget = capsule.canNativeForkByAgent?.[targetAgent] ?? (targetAgent === source.agent && capsule.canNativeFork)
      const branchedMessage = fromMessageId ? source.messages.find(m => m.id === fromMessageId) : undefined
      const branchAgentMatches = !fromMessageId || (branchedMessage ? (branchedMessage.agent ?? source.agent) === targetAgent : false)
      const canForkAtPoint = !fromMessageId || (!!capsule.fromCursor && branchAgentMatches)

      if (!isFanout && modeToUse === 'fork' && canForkTarget && canForkAtPoint && !source.terminal) {
        try {
          const sourceSessionId = source.sessions?.[targetAgent]?.sessionId ?? activeSession(source).sessionId
          const res = await api.forkSession($state.snapshot({
            sourceSessionId,
            newSessionId: newThreadId,
            agent: targetAgent,
            project: targetProject.path,
            threadId: newThreadId,
            cursor: fromMessageId ? capsule.fromCursor : undefined
          }))
          if (res.forked) {
            const forked: Thread = {
              id: newThreadId,
              project: targetProject,
              agent: targetAgent,
              settings: res.settings,
              title: goalText ? titleFrom(goalText) : source.title,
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
                fromMessageExcerpt: capsule.fromMessageLabel,
                origin: 'handoff'
              },
              worktree
            }
            ensureSessions(forked)
            append(forked, {
              type: 'divider',
              text: `Forked from “${source.title}”`,
              agent: targetAgent,
              linkedThreadId: source.id
            }, { agent: targetAgent, sessionId: newThreadId })
            const created = addThread(forked)
            await applyTargetChoices(created, options.targetChoices)
            createdThreads.push(created)
            continue
          }
          error = 'Couldn’t copy the full history, so this was handed off with a summary. ' + (res.reason ?? '')
          modeToUse = 'capsule'
        } catch (e) {
          error = 'Couldn’t copy the full history, so this was handed off with a summary. ' + errorText(e)
          modeToUse = 'capsule'
        }
      } else if (!isFanout && modeToUse === 'fork' && fromMessageId && !canForkAtPoint) {
        modeToUse = 'capsule'
      }

      const { contextMode, context, detailParts } = buildHandoffPayload(source, effectiveCapsule, options, modeToUse)
      const handedOff: Thread = {
        id: newThreadId,
        project: targetProject,
        agent: targetAgent,
        title: goalText ? titleFrom(goalText) : source.title,
        messages: [],
        busy: false,
        closed: false,
        draft: goalText,
        participants: [targetAgent],
        pendingContextMode: contextMode,
        pendingContext: context,
        handoff: {
          parentThreadId: source.id,
          parentTitle: source.title,
          parentAgents,
          mode: modeToUse,
          fromMessageId,
          fromMessageExcerpt: capsule.fromMessageLabel,
          origin: isFanout ? 'fanout' : 'handoff'
        },
        worktree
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
        contextDetail: detailParts.join('\n') || undefined,
        linkedThreadId: source.id
      }, { agent: targetAgent, sessionId: newThreadId })

      const created = addThread(handedOff)
      await applyTargetChoices(created, options.targetChoices)
      createdThreads.push(created)
    }

    if (!createdThreads.length) return
    if (options.archiveSource && canArchive(source)) archiveThreads([source])
    select(createdThreads[0])
    if (options.sendNow && goalText) {
      const first = createdThreads[0]
      first.draft = ''
      const launches = [deliver(first, { id: crypto.randomUUID(), text: goalText })]
      for (const extra of createdThreads.slice(1)) {
        extra.draft = ''
        launches.push(deliver(extra, { id: crypto.randomUUID(), text: goalText }))
      }
      await Promise.allSettled(launches)
    }
  }

  async function executeHandoff(options: HandoffConfirmOptions) {
    if (!handoffSource || !handoffCapsule || !workspace) return
    const source = handoffSource
    const capsule = handoffCapsule
    const fromMessageId = handoffFromMessageId
    const suggestionId = handoffPreset?.suggestionId
    clearHandoff()
    panel = undefined
    await runHandoff(source, capsule, options, fromMessageId, suggestionId)
  }

  function dismissHandoffSuggestion(id: string) {
    if (!active?.handoffSuggestions?.length) return
    active.handoffSuggestions = active.handoffSuggestions.filter(s => s.id !== id)
  }

  function reviewHandoffSuggestion(suggestion: HandoffSuggestion) {
    void openHandoff(undefined, {
      intent: 'thread',
      goal: suggestion.goal,
      brief: suggestion.brief,
      target: suggestion.targetAgent,
      mode: suggestion.mode,
      isolateWorktree: suggestion.isolateWorktree,
      seedDirtyChanges: suggestion.seedDirtyChanges,
      suggestionId: suggestion.id
    })
  }

  async function acceptHandoffSuggestion(suggestion: HandoffSuggestion, sendNow: boolean) {
    if (!active || !workspace) return
    const source = active
    const ws = workspace
    const isAvailableTarget = (target?: AgentId | 'claude-terminal'): boolean =>
      target === 'claude-terminal' ? !!ws.claudeTerminal : !!target && chatAvailable(ws.launchers[target])
    if (suggestion.targetAgent && !isAvailableTarget(suggestion.targetAgent)) {
      const label = suggestion.targetAgent === 'claude-terminal' ? 'Claude Code terminal' : agents[suggestion.targetAgent].name
      error = `${label} isn’t available. Choose another agent in Hand off.`
      reviewHandoffSuggestion(suggestion)
      return
    }
    const target = suggestion.targetAgent
      ?? agentIds.find(a => a !== source.agent && chatAvailable(ws.launchers[a]))
      ?? (chatAvailable(ws.launchers[source.agent]) ? source.agent : undefined)
    if (!target) {
      error = 'No agent is available to hand off to.'
      return
    }
    try {
      const capsule = await api.prepareHandoff($state.snapshot({
        threadId: source.id,
        project: source.project.path,
        sourceSessionIds: source.terminal ? [] : threadSessionIds(source),
        activeSessionId: source.terminal ? undefined : activeSession(source).sessionId,
        sourceTitle: source.title,
        sourceAgents: source.terminal ? ['claude'] : threadParticipants(source),
        rejectedReviews: source.rejectedReviews?.map(r => ({
          id: r.id, agent: r.agent, summary: r.summary, turnIndex: r.turnIndex
        })),
        fallbackMessages: fallbackMessagesFor(source)
      }))
      syncRejectedReviews(source, capsule)
      const mode: HandoffMode = suggestion.mode ?? 'capsule'
      await runHandoff(source, capsule, {
        target,
        mode,
        goal: suggestion.goal,
        selectedDecisions: mode === 'cold-read' ? [] : capsule.decisions.map(d => d.id),
        selectedNegativeSpace: capsule.negativeSpace.map(n => n.id),
        includeGit: capsule.git.isRepo,
        isolateWorktree: !!suggestion.isolateWorktree && capsule.git.isRepo && capsule.git.hasHead !== false,
        seedDirtyChanges: suggestion.seedDirtyChanges ?? true,
        archiveSource: false,
        sendNow,
        intent: 'thread',
        customBrief: suggestion.brief
      }, undefined, suggestion.id)
    } catch (e) {
      error = 'Couldn’t hand off session. ' + errorText(e)
    }
  }

  async function openReturn(child?: Thread) {
    const targetChild = child ?? active
    const targetParent = targetChild ? parentThreadOf(threads, targetChild) : undefined
    if (!targetChild || !targetParent || targetParent.terminal || !workspace) return
    const token = ++returnToken
    returnChild = targetChild
    returnParent = targetParent
    returnCapsule = undefined
    returnHasUnappliedWorktree = false
    returnOpen = true
    const [capsuleRes, workRes] = await Promise.allSettled([
      api.prepareHandoff($state.snapshot({
        threadId: targetChild.id,
        project: targetChild.project.path,
        sourceSessionIds: targetChild.terminal ? [] : threadSessionIds(targetChild),
        activeSessionId: targetChild.terminal ? undefined : activeSession(targetChild).sessionId,
        sourceTitle: targetChild.title,
        sourceAgents: targetChild.terminal ? ['claude'] : threadParticipants(targetChild),
        rejectedReviews: targetChild.rejectedReviews?.map(r => ({
          id: r.id, agent: r.agent, summary: r.summary, turnIndex: r.turnIndex
        })),
        fallbackMessages: fallbackMessagesFor(targetChild)
      })),
      targetChild.worktree ? api.worktreeWork(targetChild.worktree.path) : Promise.resolve(undefined)
    ])
    if (token !== returnToken) return
    if (capsuleRes.status === 'fulfilled') {
      syncRejectedReviews(targetChild, capsuleRes.value)
      returnCapsule = capsuleRes.value
    }
    if (workRes.status === 'fulfilled' && workRes.value) {
      returnHasUnappliedWorktree = workRes.value.files > 0 || workRes.value.commits > 0
    }
  }

  async function finishReturn(
    child: Thread,
    parent: Thread,
    options: ReturnHandoffOptions,
    capsule?: HandoffCapsule,
    appliedToProject = false
  ) {
    const summary = options.summary.trim()
    if (child.handoff) {
      child.handoff.returnedAt = Date.now()
      child.handoff.returnSummary = summary
    }
    const payload: HandoffReturnPayload = {
      childThreadId: child.id,
      childTitle: child.title,
      childAgents: child.terminal ? ['claude'] : threadParticipants(child),
      summary,
      outcome: child.outcome,
      worktreeBranch: child.worktree?.branch,
      appliedToProject,
      touchedFiles: capsule?.touchedFiles?.length ? capsule.touchedFiles : collectTouchedFiles(child),
      git: capsule?.git.isRepo ? $state.snapshot(capsule.git) : undefined
    }
    const parentSession = activeSession(parent)
    append(parent, {
      type: 'divider',
      text: `Returned from “${child.title}”`,
      agent: child.agent,
      contextDetail: formatReturnMarkdown(payload),
      linkedThreadId: child.id
    }, { agent: parent.agent, sessionId: parentSession.sessionId })

    if (options.archiveChild && canArchive(child)) archiveThreads([child])
    select(parent)

    const promptText = `Review the returned work from “${child.title}” and continue.`
    if (options.sendNow) {
      const returnMessage: QueuedMessage = { id: crypto.randomUUID(), text: promptText, handoffReturn: payload }
      if (parent.busy) {
        queueMessage(parent, returnMessage)
      } else {
        await deliver(parent, returnMessage)
      }
    } else {
      parent.pendingReturn = payload
      if (!parent.draft.trim()) parent.draft = promptText
      tick().then(() => composer?.focus())
    }
  }

  async function executeReturn(options: ReturnHandoffOptions) {
    const child = returnChild
    const parent = returnParent
    const capsule = returnCapsule
    closeReturnDialog()
    if (!child || !parent) return
    let appliedToProject = false
    if (options.applyWorktree && child.worktree) {
      const target: WorktreeTarget = { worktree: child.worktree, thread: child }
      const applied = await applyWorktreeTarget(target, undefined, { child, parent, options, capsule })
      if (!applied) return
      appliedToProject = true
    }
    await finishReturn(child, parent, options, capsule, appliedToProject)
  }

  function stopSubagent(subId: string) {
    void api.cancelSubagent(subId).catch(e => error = errorText(e))
  }

  function messageSubagent(subId: string, text: string) {
    void api.messageSubagent({ id: subId, text }).catch(e => error = errorText(e))
  }

  async function applySubagentWorktree(subId: string) {
    const thread = active
    const sub = thread && findSubagent(thread, subId)
    if (!thread || !sub?.worktree) return
    await applyWorktreeTarget({ worktree: sub.worktree, thread, subagentId: sub.id })
  }

  async function discardSubagentWorktree(subId: string) {
    const thread = active
    const sub = thread && findSubagent(thread, subId)
    if (!thread || !sub?.worktree) return
    await discardWorktreeTarget({ worktree: sub.worktree, thread, subagentId: sub.id })
  }

  async function openSubagentAsThread(subId: string) {
    const source = active
    const sub = source && findSubagent(source, subId)
    if (!source || !sub || !workspace) return
    if (sub.promotedThreadId) {
      selectThreadById(sub.promotedThreadId)
      return
    }
    if (isSubagentActive(sub)) {
      error = 'Wait for this subagent to finish before opening it as a thread.'
      return
    }
    const newThreadId = crypto.randomUUID()
    try {
      const res = await api.promoteSubagent(sub.id, newThreadId)
      const isActiveRun = false
      const targetProject = sub.worktree
        ? { name: source.project.name, path: sub.worktree.path }
        : source.project
      const transferredReviews = (source.reviews ?? [])
        .filter(r => r.subagentId === sub.id)
        .map(({ subagentId: _sid, subagentTitle: _st, ...r }) => ({ ...r, sessionId: sub.id }))
      if (transferredReviews.length) {
        source.reviews = source.reviews?.filter(r => r.subagentId !== sub.id)
      }
      const promoted: Thread = {
        id: newThreadId,
        project: targetProject,
        agent: sub.agent,
        settings: res.settings,
        usage: sub.usage,
        steerable: sub.steerable,
        title: sub.title || titleFrom(sub.task),
        messages: [
          {
            id: crypto.randomUUID(),
            type: 'divider',
            text: `Opened from subagent in “${source.title}”`,
            agent: sub.agent,
            linkedThreadId: source.id
          },
          ...$state.snapshot(sub.messages)
        ],
        reviews: transferredReviews.length ? transferredReviews : undefined,
        busy: isActiveRun,
        closed: false,
        draft: '',
        participants: [sub.agent],
        worktree: sub.worktree ? $state.snapshot(sub.worktree) : undefined,
        handoff: {
          parentThreadId: source.id,
          parentTitle: source.title,
          parentAgents: source.terminal ? ['claude'] : threadParticipants(source),
          mode: sub.mode === 'read-only' ? 'cold-read' : 'capsule',
          origin: 'promoted-subagent'
        }
      }
      // SubagentManager adopts the live Session under sub.id, so bind the promoted thread's sessionId to sub.id.
      promoted.sessions = {
        [sub.agent]: {
          sessionId: sub.id,
          agent: sub.agent,
          role: sub.mode === 'read-only' ? 'cold-read' : 'driver',
          settings: res.settings,
          usage: sub.usage,
          steerable: sub.steerable,
          busy: isActiveRun,
          closed: false,
          lastSeenTurnIndex: Math.max(1, turnCount(promoted))
        }
      }
      sub.promotedThreadId = newThreadId
      const created = addThread(promoted)
      select(created)
    } catch (e) {
      error = 'Couldn’t open subagent as thread. ' + errorText(e)
    }
  }

  async function applyWorktreeTarget(
    target: WorktreeTarget,
    resolution?: Resolution,
    returnPending?: { child: Thread; parent: Thread; options: ReturnHandoffOptions; capsule?: HandoffCapsule }
  ): Promise<boolean> {
    if (worktreeBusy) return false
    worktreeBusy = true
    if (!target.subagentId) worktreeMessage = undefined
    try {
      const res = await api.applyWorktree(target.worktree.path, resolution)
      if (target.subagentId) {
        if (res.applied) {
          const sub = findSubagent(target.thread, target.subagentId)
          if (sub) sub.worktreeApplied = true
          cleanUpMessage = res.message
        } else if (!res.conflicts) {
          error = res.message
        }
      } else if (active === target.thread) {
        worktreeMessage = { text: res.message, tone: res.applied ? 'ok' : 'warn' }
      }
      conflicts = res.conflicts && res
      if (conflicts) {
        conflictTarget = target
        pendingReturnAfterConflict = returnPending ?? pendingReturnAfterConflict
        show('Resolve conflicts')
        return false
      }
      if (panel === 'Resolve conflicts') panel = undefined
      conflictTarget = undefined
      const followReturn = returnPending ?? pendingReturnAfterConflict
      pendingReturnAfterConflict = undefined
      if (res.applied && followReturn && !returnPending) {
        await finishReturn(followReturn.child, followReturn.parent, followReturn.options, followReturn.capsule, true)
      }
      return res.applied
    } catch (e) {
      if (panel === 'Resolve conflicts') panel = undefined
      conflictTarget = undefined
      pendingReturnAfterConflict = undefined
      const msg = errorText(e)
      if (target.subagentId) error = msg
      else worktreeMessage = { text: msg, tone: 'warn' }
      return false
    } finally {
      worktreeBusy = false
    }
  }

  async function applyActiveWorktree(resolution?: Resolution) {
    const target = conflictTarget ?? (active?.worktree ? { worktree: active.worktree, thread: active } : undefined)
    if (!target) return
    await applyWorktreeTarget(target, resolution)
  }

  // Every thread that was in it carries on in the project.
  function leaveWorktree({ path: folder, parentProject }: WorktreeInfo) {
    for (const thread of threads) {
      for (const sub of thread.subagents ?? []) {
        if (sub.worktree?.path === folder) {
          sub.worktree = undefined
          sub.worktreeApplied = undefined
        }
      }
      if (thread.worktree?.path === folder) thread.worktree = undefined
      if (thread.worktree?.parentProject === folder) thread.worktree.parentProject = parentProject
      if (thread.project.path !== folder) continue
      moveThread(thread, workspace?.projects.find(p => p.path === parentProject) ?? { name: thread.project.name, path: parentProject })
    }
  }

  async function discardWorktreeTarget(target: WorktreeTarget, confirmed = false) {
    if (worktreeBusy) return
    worktreeBusy = true
    if (!target.subagentId) worktreeMessage = undefined
    try {
      losing = confirmed ? undefined : await unsavedWork(target.worktree)
      if (losing) {
        discardTarget = target
        return show('Discard worktree')
      }
      await api.discardWorktree(target.worktree.path)
      leaveWorktree(target.worktree)
      discardTarget = undefined
    } catch (e) {
      const msg = errorText(e)
      if (target.subagentId) error = msg
      else worktreeMessage = { text: msg, tone: 'warn' }
    } finally {
      worktreeBusy = false
    }
  }

  async function discardActiveWorktree(confirmed = false) {
    const target = discardTarget ?? (active?.worktree ? { worktree: active.worktree, thread: active } : undefined)
    if (!target) return
    await discardWorktreeTarget(target, confirmed)
  }

  // Why the changes were made, for an agent that only sees the changes.
  function aboutThread(thread: Thread) {
    const first = thread.messages.find(m => m.type === 'user')
    return [thread.title, first && messageText(first).slice(0, 4_000)].filter(Boolean).join('\n\n')
  }

  function cleanedUp({ message, removed }: CleanUpResult) {
    if (removed) leaveWorktree(removed)
    cleanUpMessage = message
  }

  $effect(() => {
    if (!gitPanel) return
    if (openingGit === repository && gitOpener === document.activeElement) gitPanel.focus()
    openingGit = undefined
  })

  function toggleGit() {
    setPreference('gitPanel', !preferences.gitPanel)
    if (preferences.gitPanel) {
      gitOpener = document.activeElement
      openingGit = repository
    } else {
      openingGit = undefined
      if (gitOpener instanceof HTMLElement && gitOpener.isConnected) gitOpener.focus()
      else composer?.focus()
      gitOpener = null
    }
  }

  // Sends something from the Git panel. Whatever is in the message box stays there.
  function sendToAgent(text: string, attachments?: Attachment[]) {
    const message: QueuedMessage = { id: crypto.randomUUID(), text, attachments }
    if (active && !active.terminal && !active.closed) {
      showConversation()
      if (active.busy) queueMessage(active, message)
      else void deliver(active, message)
      return
    }
    // There's nobody to send it to yet, so it waits for the person to pick an agent.
    if (active) newSession()
    draft.draft = [draft.draft.trim(), text].filter(Boolean).join('\n\n')
    draft.attachments = [...draft.attachments ?? [], ...attachments ?? []].slice(0, maxAttachments)
    tick().then(() => composer?.focus())
  }

  async function startFromIssue(details: IssueDetails, branch?: string) {
    if (!project || active) return
    const { text: body, branch: _branch, ...issue } = details
    const title = issue.key + ' ' + issue.title
    const message: QueuedMessage = {
      id: crypto.randomUUID(),
      // Anything already written says more about the task.
      text: draft.draft.trim() || 'Work on this issue.',
      attachments: [
        { id: crypto.randomUUID(), kind: 'issue' as const, name: title.slice(0, 300), text: body, url: issue.url }, ...draft.attachments ?? []
      ].slice(0, maxAttachments)
    }
    if (!branch) {
      draft.draft = message.text
      draft.attachments = message.attachments
      panel = undefined
      const sent = send()
      const started = active as Thread | undefined
      if (started) Object.assign(started, { title, titled: 'user', issue })
      return void sent
    }
    const { agent, settings, customized } = draft
    const worktree = await api.createWorktree(project.path, title.slice(0, 100), { branch, latest: true })
    draft.draft = ''
    draft.attachments = undefined
    const thread = addThread({
      id: crypto.randomUUID(), project: { name: project.name, path: worktree.path }, agent, title, titled: 'user', issue, worktree,
      messages: [], busy: false, closed: false, draft: '', participants: [agent]
    })
    select(thread)
    try {
      if (customized && settings) await copySettings(thread, settings)
    } catch (e) {
      thread.draft = message.text
      thread.attachments = message.attachments
      error = 'Couldn’t use your settings in the worktree, so nothing was sent yet. ' + errorText(e)
      return
    }
    void deliver(thread, message)
  }

  // A worktree gets a new session, which would start with the agent's own defaults.
  async function copySettings(thread: Thread, settings: AgentSettings) {
    const session = activeSession(thread)
    const request = { id: session.sessionId, agent: thread.agent, project: thread.project.path, threadId: thread.id }
    session.configuring = thread.configuring = true
    try {
      let current = await api.configure(request)
      for (const setting of ['model', 'thought_level', 'mode'] as const) {
        const value = settings[setting]?.current
        if (value && value !== current[setting]?.current) current = await api.configure({ ...request, change: { setting, value } })
      }
      session.settings = thread.settings = current
    } finally {
      session.configuring = thread.configuring = false
    }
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
    select(addThread({
      id: crypto.randomUUID(), project, agent: 'claude', terminal: true,
      title: 'Claude Code terminal' + (terminalCount > 1 ? ' ' + terminalCount : ''),
      messages: [], busy: false, closed: false, draft: ''
    }))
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
    const { text, attachments, handoffReturn } = item
    const steerAttachments: Attachment[] | undefined = handoffReturn
      ? [
          {
            id: crypto.randomUUID(),
            kind: 'text',
            name: 'Returned from ' + handoffReturn.childTitle,
            text: formatReturnMarkdown(handoffReturn)
          },
          ...attachments ?? []
        ]
      : attachments
    item.steering = true
    try {
      if (await api.steer($state.snapshot({ id: sessionId, text, attachments: steerAttachments }))) {
        thread.queue = thread.queue?.filter(message => message.id !== id)
        append(thread, { type: 'user', text, attachments: steerAttachments, steered: true }, { agent, sessionId })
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
    if (item.handoffReturn) thread.pendingReturn = item.handoffReturn
    composer?.focus()
  }

  function resumeQueue(thread: Thread) {
    thread.queuePaused = false
    runQueue(thread)
  }

  function queueMessage(thread: Thread, message: QueuedMessage) {
    thread.queue = [...thread.queue ?? [], message]
    thread.queuePaused = false
  }

  async function send(steer = false) {
    if (!hasContent(current) || current.configuring || active?.closed) return
    if (!project) return openProject()
    const text = current.draft.trim()
    const comments = active?.comments?.length ? active.comments : undefined
    if (comments && (current.attachments?.length ?? 0) >= maxAttachments) {
      error = 'Remove an attachment to make room for your comments.'
      return
    }
    const attachments = comments ? [commentsAttachment(comments), ...current.attachments ?? []] : current.attachments
    const handoffReturn = active?.pendingReturn
    if (active && handoffReturn) active.pendingReturn = undefined
    const message: QueuedMessage = { id: crypto.randomUUID(), text, attachments, ...(handoffReturn && { handoffReturn }) }
    if (text) history = [...history.filter(item => item !== text), text].slice(-100)
    if (active) {
      active.draft = ''
      active.attachments = undefined
      active.comments = undefined
      // The reply is in the conversation.
      showConversation()
      if (!active.busy) conversation?.followReply()
    }
    if (active?.busy) {
      queueMessage(active, message)
      if (steer && active.steerable) await steerMessage(active, message.id)
      return
    }
    if (!active) {
      const promoted = drafts[draftAgent]
      forgetPreload(promoted.id)
      const created: Thread = {
        id: promoted.id, project, agent: promoted.agent, settings: promoted.settings, commands: promoted.commands, usage: promoted.usage, steerable: promoted.steerable,
        title: titleFrom(text || message.attachments?.[0].name || ''), messages: promoted.notices ?? [], busy: false, closed: false, draft: '',
        participants: [promoted.agent]
      }
      ensureSessions(created)
      active = addThread(created)
      tick().then(() => composer?.focus())
      drafts[promoted.agent] = makeDraft(promoted.agent)
      draftAgent = startAgent()
      pickedAgent = false
    }
    await deliver(active, message)
  }

  // Goes back to a message and sends something else instead.
  async function resend(thread: Thread, messageId: string, text: string) {
    const point = editPoint(thread, messageId)
    if (!point || !workspace || thread.busy) return
    const { index, agent, first, cursor } = point
    const { attachments } = thread.messages[index]
    if (!chatAvailable(workspace.launchers[agent])) {
      error = agents[agent].name + ' is unavailable, so this message can’t be sent again.'
      return
    }
    const old = ensureSessions(thread)[agent]
    const sessionId = crypto.randomUUID()
    const role = old?.role ?? 'driver'
    thread.busy = true
    let result: Awaited<ReturnType<typeof api.rewindSession>>
    try {
      result = await api.rewindSession({
        id: old?.sessionId ?? thread.id, newSessionId: sessionId, agent, project: thread.project.path, threadId: thread.id,
        readOnly: role === 'cold-read' ? true : undefined, cursor: first ? undefined : $state.snapshot(cursor)
      })
    } catch (e) {
      error = 'Couldn’t edit this message. ' + errorText(e)
      thread.queuePaused = !!thread.queue?.length
      return
    } finally {
      thread.busy = false
      if (old) old.busy = false
    }
    // Stopped or closed while the agent was going back. Nothing has changed yet.
    if (thread.stopping || !threads.includes(thread)) {
      thread.stopping = false
      if (old) old.stopping = false
      void api.closeSession(sessionId).catch(() => {})
      return
    }
    // What this agent was told when it joined is part of what's being sent again.
    let start = index
    while (thread.messages[start - 1]?.type === 'divider' && thread.messages[start - 1].agent === agent) start--
    const joined = thread.messages.slice(start, index).findLast(m => m.contextMode)?.contextMode
    const removed = thread.messages.slice(start)
    thread.messages = thread.messages.slice(0, start)
    // Agents that also spoke after this point know things that are no longer in the thread.
    for (const [id, session] of Object.entries(thread.sessions ?? {}) as [AgentId, typeof old][]) {
      if (!session || (id !== agent && !removed.some(m => m.type !== 'divider' && m.agent === id))) continue
      void api.closeSession(session.sessionId).catch(() => {})
      delete thread.sessions![id]
    }
    const users = thread.messages.filter(m => m.type === 'user' && !m.steered)
    thread.sessions![agent] = {
      sessionId, agent, role, settings: result.settings, busy: false, closed: false,
      lastSeenTurnIndex: result.forked ? users.findLastIndex(m => (m.agent ?? agent) === agent) + 1 : 0
    }
    const left = new Set(thread.messages.map(m => m.agent))
    thread.participants = thread.participants?.filter(id => id === agent || left.has(id))
    thread.agent = agent
    thread.closed = false
    thread.settings = result.settings
    thread.commands = undefined
    thread.usage = undefined
    thread.steerable = undefined
    thread.reviews = []
    thread.pendingContextMode = startsOver(thread) ? 'full' : joined
    await deliver(thread, { id: crypto.randomUUID(), text, attachments })
  }

  async function deliver(thread: Thread, message: QueuedMessage, queued = false) {
    const { text, attachments } = message
    if (thread.archived) {
      thread.archived = false
      thread.archivedAt = undefined
      clearUndoFor(thread.id)
    }
    dormant.delete(thread.id)
    const session = activeSession(thread)
    if (session.closed) return restore()
    const usedSessionId = session.sessionId
    const usedAgent = session.agent
    const prebuiltContext = thread.pendingContext
    const handoffReturn = message.handoffReturn ?? thread.pendingReturn
    const consumedPendingReturn = !message.handoffReturn && !!thread.pendingReturn
    if (consumedPendingReturn) thread.pendingReturn = undefined
    const restarted = startsOver(thread)
    const bridgeNeeded = !prebuiltContext && needsContextBridge(thread, usedAgent)
    const attached = thread.attachedThreads ?? []
    const contextMode = nextContextMode(thread)

    function restore() {
      if (queued) {
        thread.queue = [message, ...thread.queue ?? []]
      } else {
        if (!hasContent(thread)) {
          thread.draft = text
          thread.attachments = attachments
        }
        if (handoffReturn) thread.pendingReturn = handoffReturn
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
      thread.pendingContext = undefined
      context = (attached.length || handoffReturn)
        ? {
            ...prebuiltContext,
            ...(attached.length && {
              attachedThreads: attached.map(a => ({ title: a.title, agents: a.agents, summary: a.summary, touchedFiles: a.touchedFiles }))
            }),
            ...(handoffReturn && { handoffReturn })
          }
        : prebuiltContext
    } else if (bridgeNeeded || attached.length || handoffReturn) {
      const attachedPayload = attached.length
        ? attached.map(a => ({ title: a.title, agents: a.agents, summary: a.summary, touchedFiles: a.touchedFiles }))
        : undefined
      if (bridgeNeeded) {
        let capsule: HandoffCapsule | undefined
        try {
          capsule = await api.prepareHandoff($state.snapshot({
            threadId: thread.id,
            project: thread.project.path,
            sourceSessionIds: threadSessionIds(thread).filter(sid => sid !== usedSessionId),
            activeSessionId: usedSessionId,
            sourceTitle: thread.title,
            sourceAgents: threadParticipants(thread).filter(a => a !== usedAgent),
            targetAgent: usedAgent,
            rejectedReviews: thread.rejectedReviews?.map(r => ({
              id: r.id, agent: r.agent, summary: r.summary, turnIndex: r.turnIndex
            })),
            fallbackMessages: fallbackMessagesFor(thread)
          }))
          syncRejectedReviews(thread, capsule)
        } catch {
          // Proceed with client-side context if prepareHandoff fails.
        }
        const decisions = contextMode === 'cold-read' ? undefined : capsule?.decisions.map(d => d.summary)
        const negativeSpace = capsule?.negativeSpace.map(n => n.summary)
        const transcript = contextMode === 'full' ? recentTranscriptFor(thread, capsule) : undefined
        context = {
          mode: contextMode,
          git: capsule?.git.isRepo ? capsule.git : undefined,
          decisions,
          negativeSpace,
          touchedFiles: capsule?.touchedFiles?.length ? capsule.touchedFiles : undefined,
          undoneFiles: capsule?.checkpoint?.undoneFiles?.length ? capsule.checkpoint.undoneFiles : undefined,
          recentReplies: contextMode === 'relay' && capsule?.recentReplies?.length
            ? capsule.recentReplies.map(r => ({ agent: r.agent, text: r.text }))
            : undefined,
          transcript,
          attachedThreads: attachedPayload,
          ...(handoffReturn && { handoffReturn }),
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
          text: `${agents[usedAgent].name} ${restarted ? 'started a new session' : 'joined'} · ${contextModes[contextMode].label}`,
          agent: usedAgent,
          contextMode,
          contextDetail: detailParts.join('\n') || undefined
        }, { agent: usedAgent, sessionId: usedSessionId })
      } else {
        context = {
          mode: contextMode,
          ...(attachedPayload && { attachedThreads: attachedPayload }),
          ...(handoffReturn && { handoffReturn })
        }
        if (attached.length) {
          append(thread, {
            type: 'divider',
            text: `Attached ${attached.map(a => a.title).join(', ')}`,
            agent: usedAgent,
            contextDetail: attached.map(a => `${a.title}: ${a.summary}`).join('\n')
          }, { agent: usedAgent, sessionId: usedSessionId })
        }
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
        if (prebuiltContext) thread.pendingContext = prebuiltContext
        else if (bridgeNeeded) thread.pendingContextMode = contextMode
        if (consumedPendingReturn && handoffReturn) thread.pendingReturn = handoffReturn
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
      if (prebuiltContext) thread.pendingContext = prebuiltContext
      else if (bridgeNeeded) thread.pendingContextMode = contextMode
      if (consumedPendingReturn && handoffReturn) thread.pendingReturn = handoffReturn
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
    const { id, worktree } = thread
    const heir = heirOf(thread)
    const subWorktrees = unsharedSubagentWorktrees(thread)
    stopReview(thread)
    const ownedSessionIds = threadSessionIds(thread).filter(sid => !isSessionOwnedByOther(thread, sid))
    await Promise.allSettled(ownedSessionIds.map(sid => api.closeSession(sid)))
    if (heir) {
      heir.worktree ??= worktree
    } else if (worktree) {
      void api.discardWorktree(worktree.path)
        .then(() => leaveWorktree(worktree))
        .catch(e => error = `Couldn’t delete the worktree in ${worktree.path}. ` + errorText(e))
    }
    for (const other of threads) {
      if (other === thread) continue
      for (const sub of other.subagents ?? []) {
        if (sub.promotedThreadId === id) {
          sub.promotedThreadId = undefined
          if (!heir && worktree && sub.worktree?.path === worktree.path) {
            sub.worktree = undefined
            sub.worktreeApplied = undefined
          }
        }
      }
    }
    for (const subWt of subWorktrees) {
      if (worktree && subWt.path === worktree.path) continue
      void api.discardWorktree(subWt.path)
        .then(() => leaveWorktree(subWt))
        .catch(e => error = `Couldn’t delete the worktree in ${subWt.path}. ` + errorText(e))
    }
    clearUndoFor(id)
    threads = threads.filter(t => t.id !== id)
    stored.delete(id)
    unsaved.delete(id)
    if (!thread.terminal) void api.deleteThread(id).catch(e => error = 'Couldn’t delete the saved conversation. ' + errorText(e))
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
    if (!workspace || panel || returnOpen || event.isComposing || event.altKey) return
    if (event.target instanceof Element && event.target.closest('.xterm, dialog')) return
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
    if (panel || returnOpen) return
    if (openingGit) {
      if (event.key === 'Escape' && openingGit === repository && !repository.status) return toggleGit()
      openingGit = undefined
    }
    // Esc closes an open menu or panel first. It shouldn't also stop the agent.
    if (event.key === 'Escape' && !event.repeat && active?.busy && !usageOpen && !blackboardOpen && !menuOpen && !lineageOpen) cancelThread(active)
    if (event.key === 'F2' && active) {
      event.preventDefault()
      void threadTitle?.edit()
      return
    }
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return
    if (event.shiftKey) {
      const lower = event.key.toLowerCase()
      if (lower === 'a' && active && canArchive(active)) {
        archiveThreads([active])
        event.preventDefault()
      } else if (lower === 'h' && active) {
        void openHandoff()
        event.preventDefault()
      } else if (lower === 'd' && active && !active.terminal) {
        toggleChanges()
        event.preventDefault()
      } else if (lower === 'g' && repository && repository.status?.state !== 'none') {
        // Git may not have answered yet. The panel opens once it has.
        toggleGit()
        event.preventDefault()
      }
      return
    }
    switch (event.key.toLowerCase()) {
      case 'n': newSession(); break
      case 'k': show('Threads'); break
      case 'f':
        if (!active || active.terminal) return
        void findInConversation()
        break
      case 'o': void openProject(); break
      case 'b': toggleSidebar(); break
      case ',': show('Settings'); break
      default: return
    }
    event.preventDefault()
  }
</script>

<svelte:window onkeydowncapture={threadKey} onkeydown={keyboard} onkeyup={releaseThreadKey}
  onfocus={handleFocus} onblur={handleBlur} onbeforeunload={saveBeforeClosing} />

{#snippet pathButton(folder: string, kind: 'Project' | 'Worktree')}
  {const feedback = $derived(pathFeedback?.folder === folder ? pathFeedback : undefined)}
  <div class="path-copy">
    <button class="icon" aria-label={'Copy ' + kind.toLowerCase() + ' path'} title={`Copy ${kind.toLowerCase()} path\n${folder}`}
      onclick={event => copyPath(event.currentTarget, folder, kind)} onblur={() => pathFeedback = undefined}>
      {#if feedback?.failed}<CircleAlert size={16} color="var(--danger)" />
      {:else if feedback}<Check size={16} color="var(--success)" />
      {:else}<Copy size={15} />{/if}
    </button>
    {#if feedback}
      <span class="ui-popover" role={feedback.failed ? 'alert' : 'status'}>{feedback.text}</span>
    {/if}
  </div>
{/snippet}

{#snippet shortcuts(items = starters)}
  {#each items as starter (starter.name)}
    <button class="shortcut" title={starter.prompt} onclick={() => fillPrompt(starter.prompt)}>
      <starter.icon size={16} />{starter.name}
      {#if panel === 'Threads'}<ArrowUpRight size={15} />{/if}
    </button>
  {/each}
{/snippet}

{#if loaded}
  {#each threads.filter(t => !t.terminal) as thread (thread.id)}<SaveThread {thread} onerror={reportSave} />{/each}
{/if}

<div class={['shell', { mac }]} style:--scale={workspace?.scale}>
  <header>
    <button class="brand" aria-label={sidebar ? 'Hide sidebar' : 'Show sidebar'}
      title={`Toggle sidebar (${modifier}+B)` + (hiddenAttention === 'waiting' ? ' · Needs your attention'
        : hiddenAttention === 'problem' ? ' · Thread ran into a problem'
        : hiddenAttention === 'ready' ? ' · Finished thread ready' : '')}
      aria-expanded={sidebar} onclick={toggleSidebar}>
      <Wordmark width={70} />
      <span class={['toggle-icon', hiddenAttention]}><PanelLeft size={18} /></span>
    </button>
    {#if workspace}
      <ProjectPicker {project} projects={workspace.projects} inThread={!!active} onproject={openProject} />
      {#if project}{@render pathButton(active?.worktree?.parentProject ?? project.path, 'Project')}{/if}
      {#if repository}<GitButton {repository} busy={working} open={preferences.gitPanel} {modifier} onclick={toggleGit} />{/if}
      {#if workspace.update?.state === 'ready'}
        <UpdateButton bind:this={updateButton} version={workspace.update.version}
          ask={threads.length > 0 || agentIds.some(agent => hasContent(drafts[agent]))}
          onrestart={() => api.installUpdate().catch(e => error = errorText(e))} onopen={open => menuOpen = open} />
      {/if}
    {/if}
  </header>

  <div class="workspace">
    {#if workspace && (sidebar || navigation)}
      <Sidebar {modifier} {running} {waiting} {active} {navigation} {models} threads={rail} allThreads={threads} floating={!sidebar}
        onselect={select} onnew={() => newSession()} ondialog={show} />
    {/if}
    <main>
      {#if active}
        <div class="session-bar">
          <div class="identity">
            <div class="session-name">
              {#key active.id}
                {const thread = $derived(active)}
                <ThreadTitle bind:this={threadTitle} title={thread.title} onrename={title => rename(thread, title)} />
              {/key}
            </div>
            {#if active.issue || active.tags?.length || active.archived}
              <div class="metadata">
                {#if active.issue}
                  {const { key, title, url } = $derived(active.issue)}
                  <button class="ui-badge issue" data-tone="accent" {title} aria-label={'Open issue ' + key}
                    onclick={() => api.openPage(url).catch(e => error = errorText(e))}>
                    <span class="truncate">{key}</span><ArrowUpRight size={13} />
                  </button>
                {/if}
                {#if active.tags?.length}
                  {const tags = $derived(active.tags)}
                  <button class="tags" title={tags.join(', ')} aria-label={'Edit session tags: ' + tags.join(', ')} onclick={() => show('Tags')}>
                    {#each tags.slice(0, 2) as tag (tag)}
                      <span class="ui-badge tag"><span class="truncate">{tag}</span></span>
                    {/each}
                    {#if tags.length > 2}<span class="extra">+{tags.length - 2}</span>{/if}
                    <span class="ui-badge count"><Tag size={13} />{tags.length}</span>
                  </button>
                {/if}
                {#if active.archived}<span class="ui-badge">Archived</span>{/if}
              </div>
            {/if}
          </div>
          {#if contextUsed >= 75}
            <span class="usage" title="{contextUsed}% context used · Latest context use reported by the agent">
              <Gauge size={15} />{contextUsed}%<span> context used</span>
            </span>
          {/if}
          {#if !active.terminal}
            <button class={['changes', { on: reviewing }]} aria-pressed={reviewing} title={`${reviewing ? 'Back to the conversation' : 'See what changed'} (${modifier}+Shift+D)`}
              onclick={toggleChanges}><FileDiff size={15} />Changes</button>
          {/if}
          <SessionMenu thread={active} {modifier} {revealLabel} onopen={open => menuOpen = open}
            onrename={() => threadTitle?.edit()}
            ontags={() => show('Tags')}
            onfind={findInConversation}
            oncopy={() => active && copyTranscript(active)}
            onexport={() => active && exportTranscript(active)}
            onhandoff={() => openHandoff()}
            onspawnsubagent={!active.terminal ? () => openHandoff(undefined, { intent: 'subagent' }) : undefined}
            onreturn={activeParent && !activeParent.terminal ? () => openReturn() : undefined}
            hasParent={!!activeParent && !activeParent.terminal}
            {showOverview}
            onoverview={() => document.getElementById('blackboard')?.showPopover()}
            onarchive={() => active && archiveThreads([active])}
            onunarchive={() => active && unarchiveSession(active, false)}
            onreveal={() => active && reveal(active.project.path)} />
          <button class="icon" title={active.archived ? 'Delete session' : 'Close session'} aria-label="Close session"
            onclick={() => active && confirmClose(active)}><X size={17} /></button>
        </div>
        <LineageBar
          thread={active}
          parent={activeParent}
          children={activeChildren}
          onselectthread={selectThreadById}
          onreturn={activeParent && !activeParent.terminal ? () => openReturn() : undefined}
          onopenoverview={showOverview ? () => document.getElementById('blackboard')?.showPopover() : undefined}
          onopen={open => lineageOpen = open}
        />
        {#if active.worktree}
          {const wt = $derived(active.worktree)}
          <div class="worktree-bar" role="region" aria-label="Isolated worktree">
            <div class="worktree-name">
              {#if worktreeBusy}<LoaderCircle class="spin" size={16} />{:else}<GitBranch size={16} />{/if}
              <code class="truncate" title={wt.branch + '\n' + wt.path}>{wt.branch}</code>
              {@render pathButton(wt.path, 'Worktree')}
            </div>
            <button class="ui-button apply" disabled={worktreeBusy} onclick={() => applyActiveWorktree()}>
              Apply to project
            </button>
            <button class="ui-button discard" disabled={worktreeBusy} onclick={() => discardActiveWorktree()}>
              Discard worktree
            </button>
            {#if worktreeMessage}
              <span class={['wt-msg', worktreeMessage.tone]} role="status">
                {#if worktreeMessage.tone === 'ok'}<Check size={16} />{:else}<TriangleAlert size={16} />{/if}
                {worktreeMessage.text}
              </span>
            {/if}
          </div>
        {/if}
      {/if}

      <div class="feedback">
        {#if error}
          <div class="error ui-popover" role="alert">
            <CircleAlert size={17} /><span>{error}</span>
            <button class="icon" aria-label="Dismiss" onclick={() => error = ''}><X size={16} /></button>
          </div>
        {/if}
        {#if cleanUpMessage}
          <div class="undo ui-popover" role="status">
            <Check size={17} /><span>{cleanUpMessage}</span>
            <button class="icon" aria-label="Dismiss" onclick={() => cleanUpMessage = ''}><X size={15} /></button>
          </div>
        {:else if undoArchive && !panel}
          <div class="undo ui-popover" role="status"
            onpointerenter={() => { undoPaused = true; clearTimeout(undoTimer) }}
            onpointerleave={() => { undoPaused = false; scheduleUndoHide() }}
            onfocusin={() => { undoPaused = true; clearTimeout(undoTimer) }}
            onfocusout={() => { undoPaused = false; scheduleUndoHide() }}>
            <Archive size={16} /><span>{undoArchive.message}</span>
            <button class="undo-action" onclick={undoLastArchive}>Undo</button>
            <button class="icon" aria-label="Dismiss" onclick={clearUndo}><X size={15} /></button>
          </div>
        {/if}
      </div>

      {#if workspace}
        <div class="stage" data-width={active && !active.terminal ? preferences.threadWidth : undefined}
          style:--thread-size={active && preferences.threadSize ? `${preferences.threadSize}px` : undefined}>
          {#if active?.terminal && active.terminalBanner}
            <div class="terminal-banner" role="status">
              <Copy size={16} />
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
                {const thread = $derived(active)}
                <Conversation bind:this={conversation} {thread} hidden={reviewing} onbranch={id => openHandoff(id)} onpromote={promoteMessage}
                  onedit={(id, text) => resend(thread, id, text)} onreview={showChanges}
                  ontoggle={turn => toggleTurn(thread, turn).catch(e => { error = errorText(e) })}
                  onselectthread={selectThreadById}
                  onstopsubagent={stopSubagent}
                  onmessagesubagent={messageSubagent}
                  onapplysubagent={applySubagentWorktree}
                  ondiscardsubagent={discardSubagentWorktree}
                  onopensubagentthread={openSubagentAsThread} />
                {#if reviewing}
                  <ChangesView {thread} reviewers={changeReviewers} bind:turn={reviewedTurn} ontoggle={turn => toggleTurn(thread, turn)}
                    onreviewed={agent => notify(thread, 'finished its review', 'completion', agent)} />
                {/if}
              {/key}
              {#if active.reviews?.length}
                {#key active.id}
                  <ReviewCard thread={active} reviews={active.reviews} otherAgents={reviewOtherAgents} />
                {/key}
              {/if}
              {#if active.handoffSuggestions?.length}
                <HandoffSuggestionBar
                  suggestions={active.handoffSuggestions}
                  onaccept={acceptHandoffSuggestion}
                  onreview={reviewHandoffSuggestion}
                  ondismiss={dismissHandoffSuggestion}
                />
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
              {history} {listOutputs} onprompts={() => { show('Settings'); settingsSection = 'prompts' }}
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
              comments={active?.comments?.length} oncomments={() => showChanges()}
              onclearcomments={() => { if (active) active.comments = undefined }}
              onhandoff={active ? () => openHandoff() : undefined}
              onsubagent={active && !active.terminal ? () => openHandoff(undefined, { intent: 'subagent' }) : undefined}
              oncontinuewith={active ? (agent => switchThreadAgent(agent, 'relay')) : undefined}
              otherAvailableAgents={active ? otherAvailableAgents : undefined}
              {modifier} shortcuts={panel ? undefined : shortcuts}
              onissue={!active && project ? () => show('Start from an issue') : undefined}
              onterminal={workspace.claudeTerminal ? openTerminal : undefined}
              onsetup={() => show('Settings', current.agent)}
              modifiedEnter={preferences.modifiedEnter} onproject={openProject} onsend={send} onnew={() => newSession()}
              oncancel={() => active && cancelThread(active)} />
          {/if}
        </div>
      {/if}
    </main>
    {#if repository?.status?.state === 'ready' && preferences.gitPanel}
      {#key repository}
        <GitPanel bind:this={gitPanel} {repository} busy={working} {writer} issue={active?.issue} isolated={!!project && active?.worktree?.path === project.path}
          about={active && !active.terminal ? aboutThread(active) : undefined}
          onsend={sendToAgent} oncleaned={cleanedUp} onclose={toggleGit} />
      {/key}
    {/if}
  </div>
</div>

{#if workspace}
  <UsagePanel {workspace} {models} {active} floating={!sidebar} onopen={open => usageOpen = open}
    onsetup={agent => show('Settings', agent)} onsettings={() => show('Settings')} onterminal={showTerminal} />
{/if}

{#if active && showOverview}
  <BlackboardPanel
    thread={active}
    parent={activeParent}
    children={activeChildren}
    onswitch={agent => switchThreadAgent(agent)}
    onopen={open => blackboardOpen = open}
    onselectthread={selectThreadById}
    onreturn={activeParent && !activeParent.terminal ? () => openReturn() : undefined}
    onstopsubagent={stopSubagent}
    onopensubagentthread={openSubagentAsThread}
  />
{/if}

{#if panel && workspace}
  <Dialog title={panel} onclose={() => {
    if (panel === 'Hand off') clearHandoff()
    if (panel === 'Resolve conflicts') { conflictTarget = undefined; pendingReturnAfterConflict = undefined }
    if (panel === 'Discard worktree') discardTarget = undefined
    panel = undefined
  }}
    --dialog-width={panel === 'Settings' ? '800px' : panel === 'Hand off' ? '640px' : panel === 'Resolve conflicts' ? '860px' : panel === 'Start from an issue' ? '660px' : panel === 'Threads' || panel === 'Past sessions' ? '580px' : undefined}>
    {#if panel === 'Threads'}
      <ThreadsPanel {threads} {active} bind:query hasOther={matchingStarters.length > 0}
        onselect={select} onclose={confirmClose} onarchive={archiveThreads}
        onunarchive={thread => unarchiveSession(thread, false)} onimport={() => show('Past sessions')} />
      {#if matchingStarters.length}
        <div class="starters">
          <small>Prompt shortcuts</small>
          {@render shortcuts(matchingStarters)}
        </div>
      {/if}
    {:else if panel === 'Settings'}
      <Settings {workspace} {checkingClis} {modifier} {setupAgent} section={settingsSection} ondefaultagent={changeDefaultAgent} onforget={forgetProject}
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
        initialIntent={handoffPreset?.intent}
        initialGoal={handoffPreset?.goal}
        initialBrief={handoffPreset?.brief}
        initialTarget={handoffPreset?.target}
        initialMode={handoffPreset?.mode}
        initialIsolateWorktree={handoffPreset?.isolateWorktree}
        initialSeedDirtyChanges={handoffPreset?.seedDirtyChanges}
        ondistill={handoffCapsule ? ((goal, agent) => distillFor(handoffSource!, handoffCapsule!, goal, agent)) : undefined}
        oncanceldistill={cancelActiveDistill}
        onloadtargetsettings={loadTargetSettings}
        onconfirm={executeHandoff}
        oncancel={() => { clearHandoff(); panel = undefined }} />
    {:else if panel === 'Past sessions'}
      <ImportPanel available={agentIds.filter(agent => workspace && chatAvailable(workspace.launchers[agent]))} project={project?.path}
        onopen={openImported} onimport={importSession} onsetup={agent => show('Settings', agent)} />
    {:else if panel === 'Resolve conflicts' && conflicts}
      <ConflictsPanel result={conflicts} busy={worktreeBusy} onapply={applyActiveWorktree}
        oncancel={() => { conflictTarget = undefined; pendingReturnAfterConflict = undefined; panel = undefined }} />
    {:else if panel === 'Tags' && active}
      <TagsPanel thread={active} known={knownTags} />
    {:else if panel === 'Start from an issue' && project && workspace}
      <IssueDialog project={project.path} agent={draftAgent} available={chatAvailable(workspace.launchers[draftAgent])}
        canIsolate={repository?.status?.state === 'ready' && !!repository.status.head} onstart={startFromIssue}
        onsettings={() => { show('Settings'); settingsSection = 'connections' }} />
    {:else if panel === 'Discard worktree' && losing}
      <p class="losing"><TriangleAlert size={17} />This deletes {describeWork(losing)}. You can’t get this work back.</p>
      <div class="actions">
        <button class="ui-button" onclick={() => { discardTarget = undefined; panel = undefined }}>Cancel</button>
        <button class="ui-button danger" onclick={() => { panel = undefined; void discardActiveWorktree(true) }}>Discard worktree</button>
      </div>
    {:else if panel === 'Close session'}
      <p>{closing?.terminal
        ? 'This will close the terminal and stop any work still running in it.'
        : 'This will stop the agent and remove the conversation from Nimbus.'}</p>
      {#if losing}<p class="losing"><TriangleAlert size={17} />Its worktree goes too, with {describeWork(losing)}. You can’t get this work back.</p>{/if}
      <div class="actions">
        <button class="ui-button" onclick={() => panel = undefined}>Cancel</button>
        <button class="ui-button danger" onclick={() => closing && closeSession(closing)}>{losing ? 'Close and delete work' : 'Close session'}</button>
      </div>
    {/if}
  </Dialog>
{/if}

{#if returnOpen && returnChild && returnParent}
  <ReturnHandoffDialog
    open={returnOpen}
    thread={returnChild}
    parent={returnParent}
    capsule={returnCapsule}
    hasUnappliedWorktree={returnHasUnappliedWorktree}
    canArchiveSource={canArchive(returnChild)}
    ondistill={returnCapsule ? ((goal, agent) => distillFor(returnChild!, returnCapsule!, goal, agent)) : undefined}
    oncanceldistill={cancelActiveDistill}
    onconfirm={executeReturn}
    onclose={closeReturnDialog}
  />
{/if}

<style>
  .shell { display: flex; flex-direction: column; height: 100dvh; overflow: hidden; }
  header {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    height: 50px;
    flex: none;
    padding-left: var(--space-5);
    padding-right: calc(188px * 100 / var(--scale, 100));
    border-bottom: 1px solid var(--line);
    -webkit-app-region: drag;
  }
  /* The window buttons keep their size when the interface scales. They're wider from macOS 26. */
  .mac header { padding-left: calc(108px * 100 / var(--scale, 100)); padding-right: var(--space-5); }
  .brand {
    gap: var(--space-4);
    flex: none;
    height: 32px;
    border-radius: var(--radius-sm);
    color: var(--display);
  }
  .toggle-icon {
    position: relative;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: var(--radius-md);
    color: var(--muted);
  }
  .brand:hover .toggle-icon { background: var(--hover); color: var(--text); }
  .toggle-icon.waiting::after, .toggle-icon.problem::after, .toggle-icon.ready::after {
    content: '';
    position: absolute;
    top: 2px;
    right: 2px;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    border: 1.5px solid var(--canvas);
  }
  .toggle-icon.waiting::after { background: var(--warning); }
  .toggle-icon.problem::after { background: var(--danger); }
  .toggle-icon.ready::after { background: var(--success); }
  .path-copy { position: relative; flex: none; }
  header .path-copy { margin-inline: -8px -5px; }
  .path-copy button { opacity: 0; transition: opacity var(--fast); }
  .path-copy:is(:hover, :focus-within) button,
  header:has(:global(select:hover)) .path-copy button,
  .worktree-name:hover .path-copy button { opacity: 1; }
  .path-copy span {
    position: absolute;
    z-index: 3;
    top: calc(100% + 6px);
    left: 50%;
    translate: -50%;
    padding: 6px 10px;
    font-size: var(--text-sm);
    white-space: nowrap;
    pointer-events: none;
  }
  .path-copy [role="alert"] { color: var(--danger); }
  .workspace { position: relative; display: flex; flex: 1; min-height: 0; }
  main {
    position: relative;
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
    --content: min(690px, 100% - 40px);
  }
  .session-bar {
    container: session / inline-size;
    display: flex;
    align-items: center;
    flex: none;
    min-height: 62px;
    padding: var(--space-1) 18px;
    gap: var(--space-2);
  }
  .identity, .session-name, .metadata, .worktree-name {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .identity, .session-name, .worktree-name { flex: 1; }
  .identity { gap: var(--space-3); }
  .metadata { max-width: 50%; }
  .issue { min-width: 0; max-width: 150px; }
  .issue:hover { text-decoration: underline; }
  .tags { min-width: 0; gap: var(--space-1); border-radius: var(--radius-md); font-size: var(--text-sm); color: var(--muted); }
  .tags:focus-visible { outline-offset: 2px; }
  .tags:hover .ui-badge { color: var(--text); }
  .tag { min-width: 0; max-width: 148px; background: var(--surface); padding: 1px 9px; border-radius: 12px; }
  .count { display: none; }
  .usage {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    font-size: var(--text-sm);
    color: var(--warning);
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  @container session (max-width: 960px) {
    .usage span, .tags .tag, .extra { display: none; }
    .count { display: inline-flex; }
  }
  @container session (max-width: 680px) {
    .identity { flex-direction: column; align-items: stretch; gap: 0; }
    .metadata { max-width: 100%; }
    .session-name { flex: auto; }
  }
  .changes {
    flex: none;
    gap: 6px;
    height: 30px;
    padding: 0 10px;
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--muted);
  }
  .changes:hover { color: var(--text); background: var(--hover); }
  .changes.on { color: var(--text); background: var(--selected); }
  .worktree-bar, .terminal-banner {
    display: flex;
    align-items: center;
    flex: none;
    gap: var(--space-2);
    padding: 7px var(--space-4) 7px var(--space-6);
    font-size: var(--text-sm);
    color: var(--accent);
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  .worktree-bar { flex-wrap: wrap; }
  .worktree-name { min-width: 118px; }
  .worktree-name code, .terminal-banner span { color: var(--text); }
  .terminal-banner span { flex: 1; }
  .wt-msg {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    flex: 0 0 100%;
    max-height: 12vh;
    overflow: auto;
    overflow-wrap: anywhere;
    color: var(--success);
  }
  .wt-msg.warn { color: var(--warning); }
  .apply { color: var(--accent); }
  .discard { color: var(--muted); }
  .discard:hover:enabled, .danger:hover:enabled { color: var(--danger); }
  /* Below the composer, so a late notice doesn't move it. */
  .notices { order: 1; width: var(--content); margin: 0 auto 14px; max-height: 12vh; overflow: auto; flex: none; }
  .stage { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow-y: auto; }
  .stage[data-width] {
    container-type: inline-size;
    --content: min(100cqw - 56px, var(--thread-width));
    --thread-width: clamp(690px, 72cqw, 1200px);
    --thread-size: clamp(15px, 12px + 0.35cqw, 19px);
    --activity-size: calc(var(--thread-size) - 2px);
  }
  .stage[data-width="Compact"] { --thread-width: 690px; }
  .stage[data-width="Full width"] { --thread-width: 100cqw; }
  /* Floats over the session instead of pushing it down. */
  .feedback {
    position: relative;
    top: var(--space-2);
    z-index: 1;
    height: 0;
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
  }
  .error, .undo {
    flex: none;
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: max-content;
    max-width: var(--content);
    padding: 6px 8px 6px 16px;
    font-size: var(--text-sm);
    line-height: 1.5;
  }
  .error span, .undo span { max-height: 24vh; overflow: auto; overflow-wrap: anywhere; user-select: text; }
  .error {
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 8%, var(--panel));
    border-color: color-mix(in srgb, var(--danger) 32%, var(--panel));
  }
  .undo-action { color: var(--accent); padding: 5px 8px; border-radius: var(--radius-sm); font-weight: 550; }
  .undo-action:hover { background: var(--hover); }
  p { color: var(--muted); font-size: var(--text-body); line-height: 1.6; }
  .losing {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    color: var(--warning);
    padding: var(--space-3);
    background: color-mix(in srgb, var(--warning) 7%, transparent);
    border-radius: var(--radius-md);
  }
  p + .losing { margin-top: var(--space-3); }
  .actions { display: flex; gap: var(--space-2); justify-content: end; margin-top: var(--space-5); }
  .danger {
    color: var(--danger);
    border-color: color-mix(in srgb, var(--danger) 32%, transparent);
    background: color-mix(in srgb, var(--danger) 9%, transparent);
  }
  .shortcut {
    gap: 7px;
    padding: 7px 10px;
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--muted);
  }
  .shortcut:hover { color: var(--text); background: var(--hover); }
  .starters { border-top: 1px solid var(--line); padding-top: var(--space-3); margin-top: var(--space-3); }
  .starters small { display: block; padding-bottom: var(--space-1); font-size: var(--text-sm); color: var(--muted); }
  .starters .shortcut { width: calc(100% + 20px); min-height: 38px; margin-inline: -10px; gap: 10px; color: var(--text); }
  .starters .shortcut :global(svg:last-child) { margin-left: auto; color: var(--muted); }
  @media (max-height: 720px) {
    .session-bar { min-height: 50px; }
  }
</style>
