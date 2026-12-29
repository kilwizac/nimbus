<script lang="ts">
  import { onMount, tick } from 'svelte'
  import {
    BookOpen, Bug, Check, Folder, FolderOpen, FolderPlus,
    GitPullRequest, LoaderCircle, PanelLeft, Plus, X
  } from '@lucide/svelte'
  import { agentIds, chatAvailable, type AgentId, type Configuration, type MeteredAgent, type Workspace } from '../../shared/bridge'
  import { agents, append, errorText, type Draft, type Thread, type ThreadNavigation } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import ClaudeTerminal from './ClaudeTerminal.svelte'
  import Composer from './Composer.svelte'
  import Conversation from './Conversation.svelte'
  import Dialog from './Dialog.svelte'
  import ProjectPicker from './ProjectPicker.svelte'
  import { preferences, setPreference } from './preferences.svelte'
  import ReviewCard from './ReviewCard.svelte'
  import Settings from './Settings.svelte'
  import Sidebar from './Sidebar.svelte'
  import { applyLimits, limitNotice, selectedModel, watchLimits } from './usage.svelte'
  import UsagePanel from './UsagePanel.svelte'
  import Wordmark from './Wordmark.svelte'

  type Panel = 'Projects' | 'Recent sessions' | 'Search' | 'Settings' | 'Close session'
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
  // Recent sessions is newest first. Append new shortcuts at the bottom of the rail.
  let rail = $derived(threads.toReversed())
  let navigation = $state.raw<ThreadNavigation>()
  let terminalCount = 0
  let active = $state<Thread>()
  let closing = $state<Thread>()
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
  let composer = $state<Composer>()
  let current = $derived(active ?? draft)
  let project = $derived(active?.project ?? workspace?.projects.find(p => p.path === path))
  let running = $derived(threads.filter(t => t.busy).length)
  let mac = $derived(workspace?.platform === 'darwin')
  let revealLabel = $derived(mac ? 'Show in Finder' : 'Show in Explorer')
  let modifier = $derived(mac ? '⌘' : 'Ctrl')
  let usageOpen = $state(false)
  // The model each agent would use next: the open session's, or the newest one that has started.
  let models = $derived({ codex: modelFor('codex'), antigravity: modelFor('antigravity') })
  let notice = $derived(current.agent === 'claude' ? undefined
    : limitNotice(current.agent, selectedModel(current.settings), !active))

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
      const thread = threads.find(item => item.id === id)
      if (thread) {
        append(thread, update)
        if (update.type === 'review') notify(thread, 'needs your input')
        return
      }
      const slot = agentIds.find(agent => drafts[agent].id === id)
      if (!slot) return
      if (update.type === 'closed') resetDraft(slot, slot === draftAgent ? drafts[slot].draft : '')
      else append(drafts[slot], update)
    })
    return () => {
      unmounted = true
      stopAgentSetup()
      stopOpening()
      stopUpdates()
      stopLimitUpdates()
      stopLimits?.()
    }
  })

  // The main process skips notifications while the window has focus.
  function notify(thread: Thread, event: string) {
    if (!preferences.notifications) return
    api.notify({ id: thread.id, title: agents[thread.agent].name + ' ' + event, body: thread.title })
      .catch(e => error = errorText(e))
  }

  function show(name: Panel, agent?: AgentId) {
    navigation = undefined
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

  async function configure(change?: Configuration['change']) {
    if (!project || current.configuring || active?.busy) return
    const target = current
    if (change && !active) target.customized = true
    if (!active) draftProject = project.path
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
    active = thread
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
    const running = thread.busy || (thread.terminal && !thread.closed)
    if (!running && !preferences.confirmIdleClose) return closeSession(thread)
    closing = thread
    show('Close session')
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
      threads.unshift({
        id: promoted.id, project, agent: promoted.agent, settings: promoted.settings, commands: promoted.commands, usage: promoted.usage,
        title: text.split('\n')[0].slice(0, 90), messages: promoted.notices ?? [], busy: false, closed: false, draft: ''
      })
      active = threads[0]
      tick().then(() => composer?.focus())
      drafts[promoted.agent] = makeDraft(promoted.agent)
      draftAgent = preferences.defaultAgent
      pickedAgent = false
    }
    const thread = active
    thread.draft = ''
    thread.busy = true
    append(thread, { type: 'user', text })
    try {
      const result = await api.prompt({ id: thread.id, project: thread.project.path, agent: thread.agent, text })
      if (result === 'unsent' && !thread.draft) thread.draft = text
      notify(thread, result === 'unsent' ? 'couldn’t start' : 'is finished')
    } catch (e) {
      append(thread, { type: 'error', text: errorText(e) })
      notify(thread, 'ran into a problem')
      if (!thread.draft) thread.draft = text
    } finally {
      thread.busy = false
    }
  }

  async function closeSession({ id }: Thread) {
    await api.closeSession(id)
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
    // Esc closes the usage panel first. It shouldn't also stop the agent.
    if (event.key === 'Escape' && !event.repeat && active?.busy && !usageOpen) void api.cancel(active.id)
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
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
  onblur={() => navigation = undefined} />

<div class={['shell', { mac }]} style:--scale={workspace?.scale}>
  <header>
    <button class="brand" aria-label={sidebar ? 'Hide sidebar' : 'Show sidebar'}
      title="Toggle sidebar ({modifier}+B)" aria-expanded={sidebar} onclick={toggleSidebar}>
      <Wordmark width={66} />
      <PanelLeft size={17} />
    </button>
    {#if workspace}
      <ProjectPicker {project} projects={workspace.projects} inThread={!!active} onproject={openProject} />
    {/if}
  </header>

  <div class="workspace">
    {#if workspace && (sidebar || navigation)}
      <Sidebar {modifier} {running} {active} {navigation} {models} threads={rail} floating={!sidebar}
        onselect={select} onnew={() => newSession()} ondialog={show} />
    {/if}
    <main>
      {#if active}
        <div class="session-bar">
          <span class="truncate title" title={active.title}>{active.title}</span>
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
          <button class="icon" title="Close session" aria-label="Close session"
            onclick={() => active && confirmClose(active)}><X size={17} /></button>
        </div>
      {/if}

      {#if error}
        <div class="error" role="alert">{error}<button class="icon" aria-label="Dismiss" onclick={() => error = ''}><X size={16} /></button></div>
      {/if}

      {#if workspace}
        <div class="stage">
          {#each threads.filter(t => t.terminal) as thread (thread.id)}
            <ClaudeTerminal id={thread.id} project={thread.project.path} visible={thread === active}
              onexit={() => thread.closed = true} onnew={() => newSession()} />
          {/each}
          {#if !active?.terminal}
            {#if active}
              {#key active.id}<Conversation thread={active} />{/key}
              {#if active.reviews?.length}
                {#key active.reviews[0].id}
                  <ReviewCard thread={active} request={active.reviews[0]} />
                {/key}
              {/if}
            {:else if draft.notices?.length}
              <div class="notices" role="status">
                {#each draft.notices as notice (notice.id)}<p>{notice.text}</p>{/each}
              </div>
            {/if}
            <Composer bind:this={composer} id={current.id} thread={active} {project}
              {notice} settings={current.settings} commands={current.commands} configuring={!!current.configuring} preloading={!!current.preloading} {configure} onagent={switchAgent}
              launcher={workspace.launchers[current.agent]} agent={current.agent} bind:value={current.draft}
              onterminal={workspace.claudeTerminal ? openTerminal : undefined}
              onsetup={() => show('Settings', current.agent)}
              modifiedEnter={preferences.modifiedEnter} onproject={openProject} onsend={send} onnew={() => newSession()}
              oncancel={() => active && api.cancel(active.id)} />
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

{#snippet sessionRow(thread: Thread)}
  <div class="row">
    <button class="item" title={thread.title} onclick={() => select(thread)} aria-current={active === thread}>
      {#if thread.busy}<LoaderCircle class="spin" size={17} />{:else}<AgentIcon agent={thread.agent} />{/if}
      <span class="truncate">{thread.title}</span>
      {#if panel !== 'Projects'}<small class="truncate">{thread.project.name}</small>{/if}
    </button>
    <button class="icon" title="Close session" aria-label="Close session" onclick={() => confirmClose(thread)}><X size={16} /></button>
  </div>
{/snippet}

{#if panel && workspace}
  <Dialog title={panel} onclose={() => panel = undefined}
    --dialog-width={panel === 'Settings' ? '760px' : undefined}>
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
          {#each threads.filter(t => t.project.path === item.path) as thread (thread.id)}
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
        <p>{running} running</p>
      {/if}
      <div class="results">
        {#each threads.filter(t => !query || t.messages.some(m => m.text.toLowerCase().includes(query.toLowerCase()))) as thread (thread.id)}
          {@render sessionRow(thread)}
        {:else}
          <p>{threads.length ? 'No matching sessions.' : 'Your sessions will appear here after you send a message.'}</p>
        {/each}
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
          if (state === 'signed-in' || state === 'api-key' || state === 'cloud') {
            void preloadAgent(agent, path, true)
          }
        }}
        onterminal={workspace.claudeTerminal ? openTerminal : undefined} />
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
  .brand :global(svg) { margin-left: 18px; color: var(--muted); }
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
  .title { font-weight: 500; padding-left: 8px; margin-right: auto; }
  .usage { display: flex; gap: 14px; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .usage strong { font-weight: 550; color: var(--text); }
  /* Below the composer, so a late notice doesn't move it. */
  .notices { order: 1; width: var(--content); margin: 0 auto 14px; max-height: 12vh; overflow: auto; flex: none; }
  .stage { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow-y: auto; }
  /* Floats over the session instead of pushing it down. */
  .error {
    position: absolute;
    z-index: 1;
    top: 70px;
    left: 50%;
    translate: -50%;
    display: flex;
    align-items: center;
    gap: 12px;
    max-width: var(--content);
    padding: 6px 8px 6px 16px;
    overflow-wrap: anywhere;
    color: #ffb8b8;
    background: #2a1d20;
    border: 1px solid #5b373c;
    border-radius: 12px;
    box-shadow: 0 8px 24px #0005;
  }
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
