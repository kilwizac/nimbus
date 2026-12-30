<script lang="ts">
  import {
    ArrowUpRight, BookOpen, Bot, Bug, ChevronsUpDown, CircleDot, History, Info, Keyboard, Search, ShieldCheck, SlidersHorizontal, TextQuote, X
  } from '@lucide/svelte'
  import type { Snippet } from 'svelte'
  import { agentIds, scales, type AccountState, type AgentId, type AgentSetup, type Link, type Scale, type Workspace } from '../../shared/bridge'
  import { agents, errorText } from './workspace'
  import { preferences, setPreference, terminalSizes, threadSizes, threadWidths, type NotificationMode } from './preferences.svelte'
  import { setClaudeLimits } from './usage.svelte'
  import AgentIcon from './AgentIcon.svelte'
  import AgentPanel from './AgentPanel.svelte'
  import IssueSettings from './IssueSettings.svelte'
  import PromptList from './PromptList.svelte'
  import Wordmark from './Wordmark.svelte'

  let { workspace, checkingClis = false, modifier, setupAgent, section, ondefaultagent, onchecked, onaccount, onterminal, onrestart, onforget }: {
    workspace: Workspace
    checkingClis?: boolean
    modifier: string
    setupAgent?: AgentId
    // The tab to open first.
    section?: 'prompts' | 'connections'
    ondefaultagent: (agent: AgentId) => void
    onchecked?: (setup: AgentSetup) => void
    onaccount?: (agent: AgentId, state: AccountState) => void
    onterminal?: () => void
    onrestart: () => void
    onforget: (path: string) => Promise<void>
  } = $props()

  const tabs = [
    { id: 'general', name: 'General', icon: SlidersHorizontal },
    { id: 'agents', name: 'Agents', icon: Bot },
    { id: 'connections', name: 'Issues', icon: CircleDot },
    { id: 'prompts', name: 'Saved prompts', icon: TextQuote },
    { id: 'shortcuts', name: 'Keyboard shortcuts', icon: Keyboard },
    { id: 'about', name: 'About', icon: Info }
  ] as const

  const resources = [
    { link: 'guide', name: 'User guide', icon: BookOpen },
    { link: 'releases', name: 'Release notes', icon: History },
    { link: 'security', name: 'Security and privacy', icon: ShieldCheck },
    { link: 'issues', name: 'Report a bug', icon: Bug }
  ] as const

  // Everything else in a shortcut is a key.
  const connectors = new Set(['Hold', 'Release', 'or', 'while', 'peeking', 'cycling', '/'])

  let tab = $derived<(typeof tabs)[number]['id']>(setupAgent ? 'agents' : section ?? 'general')
  let error = $state('')
  let shortcuts = $derived([
    { name: 'Sessions', keys: [
      ['New session', modifier + ' N'],
      ['Hand off thread', modifier + ' Shift H'],
      ['Archive session', modifier + ' Shift A'],
      ['Rename session', 'F2'],
      ['Find in conversation', modifier + ' F'],
      ['Show changes', modifier + ' Shift D'],
      ['Git panel', modifier + ' Shift G'],
      ['Search threads', modifier + ' K'],
      ['Open project', modifier + ' O'],
      ['Toggle sidebar', modifier + ' B'],
      ['Settings', modifier + ' ,']
    ] },
    { name: 'Messages', keys: [
      ['Send message', preferences.modifiedEnter ? modifier + ' Enter' : 'Enter'],
      ['New line', preferences.modifiedEnter ? 'Enter or Shift Enter' : 'Shift Enter'],
      ['Send into the running turn', modifier + ' Shift Enter'],
      ['Previous / next prompt', '↑ / ↓'],
      ['Reference a file or folder', '@'],
      ['Commands and saved prompts', '/'],
      ['Stop agent', 'Esc']
    ] },
    { name: 'Switching threads', keys: [
      ['Go to thread', modifier + ' 1–9'],
      ['Peek at threads', 'Hold Ctrl Space'],
      ['Preview previous / next', '↑ / ↓ while peeking'],
      ['Cycle threads', 'Ctrl Tab'],
      ['Cycle backward', 'Ctrl Shift Tab'],
      ['Open highlighted thread', 'Release Ctrl while cycling'],
      ['Cancel switching', 'Esc']
    ] }
  ])

  let search = $state<HTMLInputElement>()
  let query = $state('')
  let filter = $derived(query.trim().toLowerCase())
  let chord = $derived(filter.replaceAll('⌘', ' cmd ').replace(/\bcommand\b/g, 'cmd')
    .replace(/\bcontrol\b/g, 'ctrl').replace(/\bescape\b/g, 'esc')
    .replace(/\b(arrow ?)?up\b/g, '↑').replace(/\b(arrow ?)?down\b/g, '↓')
    .replace(/[\s+]+/g, ' ').trim().replace(/(?<=^| )([1-9]|1-9)$/, '1–9'))
  let matches = $derived(shortcuts.map(group => ({
    name: group.name,
    keys: group.keys.filter(([action, keys]) => {
      if (!filter || (filter.length > 1 && action.toLowerCase().includes(filter))) return true
      const sequence = keys.toLowerCase().replace('⌘', 'cmd').replace(' / ', ' ')
      if (!chord) return false
      return ` ${sequence} `.includes(` ${chord} `) || (chord.length > 1 && sequence.split(' ').some(key => key.startsWith(chord)))
    })
  })).filter(group => group.keys.length))
  let count = $derived(matches.reduce((sum, group) => sum + group.keys.length, 0))

  function clearSearch() {
    query = ''
    search?.focus()
    search?.closest('.panel')?.scrollTo(0, 0)
  }

  let update = $derived(workspace.update ?? { state: 'unsupported' as const })
  let updateText = $derived(
    update.state === 'ready' ? `Nimbus ${update.version} is ready`
      : update.state === 'downloading' ? `Downloading Nimbus ${update.version}…`
      : update.state === 'checking' ? 'Checking for updates…'
      : update.state === 'failed' ? 'Couldn’t check for updates'
      : update.state === 'misplaced' ? 'To get updates, quit Nimbus and use Finder to move it to Applications.'
      : 'Nimbus is up to date')

  function checkForUpdate() {
    error = ''
    window.nimbus.checkForUpdate().catch(() => error = 'Couldn’t check for updates.')
  }

  function choose(id: typeof tab) {
    tab = id
    error = ''
  }

  function tabKey(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    const index = tabs.findIndex(item => item.id === tab)
    const next = {
      ArrowDown: (index + 1) % tabs.length,
      ArrowUp: (index + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    choose(tabs[next].id)
    event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next].focus()
  }

  async function resize(select: HTMLSelectElement) {
    const scale = Number(select.value) as Scale
    error = ''
    try {
      await window.nimbus.setScale(scale)
      workspace.scale = scale
    } catch (e) {
      select.value = String(workspace.scale)
      error = 'Couldn’t change the interface size. ' + errorText(e)
    }
  }

  function toggleClaudeLimits(on: boolean) {
    error = ''
    setClaudeLimits(on, workspace).catch(() => error = 'Couldn’t change the Claude limits setting.')
  }

  async function forget(path: string) {
    error = ''
    try { await onforget(path) }
    catch (e) { error = errorText(e) }
  }

  function open(link: Link) {
    error = ''
    window.nimbus.openLink(link).catch(() => error = 'Couldn’t open the browser.')
  }
</script>

{#snippet setting(id: string, label: string, help: string | undefined, control: Snippet)}
  <div class="setting">
    <div class="text">
      <label for={id}>{label}</label>
      {#if help}<p id="{id}-help">{help}</p>{/if}
    </div>
    {@render control()}
  </div>
{/snippet}

{#snippet arrows()}<ChevronsUpDown size={14} />{/snippet}

<div class="settings">
  <div class="tabs" role="tablist" tabindex="-1" aria-label="Settings" aria-orientation="vertical" onkeydown={tabKey}>
    {#each tabs as item (item.id)}
      <button role="tab" id="tab-{item.id}" aria-controls="panel-{item.id}" aria-selected={tab === item.id}
        tabindex={tab === item.id ? 0 : -1} onclick={() => choose(item.id)}>
        <item.icon size={16} />{item.name}
      </button>
    {/each}
  </div>

  <!-- Every panel stays mounted, so changing tabs doesn't cancel a sign-in or CLI check. -->
  {#each tabs as { id, name } (id)}
    <div class="panel" role="tabpanel" id="panel-{id}" aria-labelledby="tab-{id}" hidden={tab !== id}>
      {#if id !== 'agents'}<h3>{name}</h3>{/if}
      {#if error && tab === id}<p class="error" role="alert">{error}</p>{/if}
      {#if id === 'general'}
        <h4>Chat</h4>
        <div class="group">
          {#snippet defaultAgent()}
            <span class="select agent">
              <AgentIcon agent={preferences.defaultAgent} size={16} />
              <select id="default-agent" aria-describedby="default-agent-help" value={preferences.defaultAgent}
                onchange={e => ondefaultagent(e.currentTarget.value as AgentId)}>
                {#each agentIds as agent (agent)}<option value={agent}>{agents[agent].name}</option>{/each}
              </select>
              {@render arrows()}
            </span>
          {/snippet}
          {@render setting('default-agent', 'Default agent', 'Used for new sessions.', defaultAgent)}
          {#snippet sendKey()}
            <span class="select">
              <select id="send-key" aria-describedby="send-key-help" value={String(preferences.modifiedEnter)}
                onchange={e => setPreference('modifiedEnter', e.currentTarget.value === 'true')}>
                <option value="false">Enter</option>
                <option value="true">{modifier} + Enter</option>
              </select>
              {@render arrows()}
            </span>
          {/snippet}
          {@render setting('send-key', 'Send message with', preferences.modifiedEnter
            ? 'Enter adds a new line.' : 'Shift + Enter adds a new line.', sendKey)}
        </div>
        <h4>Usage</h4>
        <div class="group">
          {#snippet claudeLimits()}
            <input type="checkbox" role="switch" id="claude-limits" aria-describedby="claude-limits-help"
              checked={preferences.claudeLimits} onchange={e => toggleClaudeLimits(e.currentTarget.checked)} />
          {/snippet}
          {@render setting('claude-limits', 'Show Claude plan limits',
            'Checks in the background through Claude Code without sending a prompt. Anthropic restricts showing these limits in other apps.',
            claudeLimits)}
        </div>
        <h4>Alerts</h4>
        <div class="group">
          {#snippet notifications()}
            <span class="select">
              <select id="notifications" aria-describedby="notifications-help" value={preferences.notifications}
                onchange={e => setPreference('notifications', e.currentTarget.value as NotificationMode)}>
                <option value="off">Off</option>
                <option value="attention">Needs attention</option>
                <option value="all">All updates</option>
              </select>
              {@render arrows()}
            </span>
          {/snippet}
          {@render setting('notifications', 'Desktop notifications',
            preferences.notifications === 'off'
              ? 'Nimbus stays quiet in the background.'
              : preferences.notifications === 'attention'
                ? 'When an agent needs you or hits a problem while you’re in another app. Shows the session title.'
                : 'When an agent needs you, hits a problem or finishes while you’re in another app. Shows the session title.',
            notifications)}
          {#snippet confirmClose()}
            <input type="checkbox" role="switch" id="confirm-close" aria-describedby="confirm-close-help"
              checked={preferences.confirmIdleClose} onchange={e => setPreference('confirmIdleClose', e.currentTarget.checked)} />
          {/snippet}
          {@render setting('confirm-close', 'Confirm before closing idle sessions',
            'Closing removes the conversation. Archiving is instant, and Nimbus always asks if work is still running.', confirmClose)}
        </div>
        <h4>Display</h4>
        <div class="group">
          {#snippet interfaceSize()}
            <span class="select">
              <select id="scale" value={String(workspace.scale)}
                onchange={e => resize(e.currentTarget)}>
                {#each scales as scale (scale)}<option value={String(scale)}>{scale}%{scale === 100 ? ' (default)' : ''}</option>{/each}
              </select>
              {@render arrows()}
            </span>
          {/snippet}
          {@render setting('scale', 'Interface size', undefined, interfaceSize)}
          {#snippet threadWidth()}
            <span class="select">
              <select id="thread-width" aria-describedby="thread-width-help" value={preferences.threadWidth}
                onchange={e => setPreference('threadWidth', threadWidths[e.currentTarget.selectedIndex])}>
                {#each threadWidths as width (width)}<option value={width}>{width}</option>{/each}
              </select>
              {@render arrows()}
            </span>
          {/snippet}
          {@render setting('thread-width', 'Thread width', 'Adaptive fits the conversation to the available space.', threadWidth)}
          {#snippet threadSize()}
            <span class="select">
              <select id="thread-size" aria-describedby="thread-size-help" value={String(preferences.threadSize)}
                onchange={e => setPreference('threadSize', Number(e.currentTarget.value))}>
                <option value="0">Automatic</option>
                {#each threadSizes as size (size)}<option value={String(size)}>{size} px</option>{/each}
              </select>
              {@render arrows()}
            </span>
          {/snippet}
          {@render setting('thread-size', 'Thread text size', 'Automatic enlarges text in wider threads.', threadSize)}
          {#snippet terminalSize()}
            <span class="select">
              <select id="terminal-size" aria-describedby="terminal-size-help" value={String(preferences.terminalSize)}
                onchange={e => setPreference('terminalSize', Number(e.currentTarget.value))}>
                {#each terminalSizes as size (size)}<option value={String(size)}>{size} px{size === 14 ? ' (default)' : ''}</option>{/each}
              </select>
              {@render arrows()}
            </span>
          {/snippet}
          {@render setting('terminal-size', 'Terminal text size', 'For the Claude Code terminal.', terminalSize)}
        </div>
        {#if workspace.projects.length}
          <h4>Trusted folders</h4>
          <ul class="group" aria-label="Trusted folders">
            {#each workspace.projects as project (project.path)}
              <li>
                <div class="text"><span class="truncate">{project.name}</span><p class="truncate" title={project.path}>{project.path}</p></div>
                <button aria-label={'Remove ' + project.name} onclick={() => forget(project.path)}>Remove</button>
              </li>
            {/each}
          </ul>
          <p class="footnote">Agents can start in these folders without asking. Removing one keeps its files and threads, but you’ll need to open it again to continue them.</p>
        {/if}
      {:else if id === 'agents'}
        <AgentPanel launchers={workspace.launchers} {checkingClis} initialAgent={setupAgent}
          onchecked={setup => {
            if (onchecked) onchecked(setup)
            else Object.assign(workspace, setup)
          }} {onaccount} {onterminal} />
      {:else if id === 'connections'}
        <IssueSettings />
      {:else if id === 'prompts'}
        <PromptList />
      {:else if id === 'shortcuts'}
        <div class="filter">
          <Search size={16} />
          <input type="search" aria-label="Search keyboard shortcuts" placeholder="Search by action or key" spellcheck="false"
            bind:this={search} bind:value={query} oninput={event => event.currentTarget.closest('.panel')?.scrollTo(0, 0)}
            onkeydown={event => {
              if (event.key === 'Escape' && query && !event.isComposing) {
                event.preventDefault()
                clearSearch()
              }
            }} />
          <span role="status">{count} {count === 1 ? 'shortcut' : 'shortcuts'}</span>
          {#if query}<button class="icon" aria-label="Clear search" onclick={clearSearch}><X size={15} /></button>{/if}
        </div>
        {#each matches as group (group.name)}
          <h4>{group.name}</h4>
          <dl class="group">
            {#each group.keys as [action, keys] (action)}
              <div>
                <dt>{action}</dt>
                <dd>
                  {#each keys.split(' ') as key, i (i)}
                    {' '}{#if connectors.has(key) && keys !== '/'}<span>{key}</span>{:else}<kbd class="keycap">{key}</kbd>{/if}
                  {/each}
                </dd>
              </div>
            {/each}
          </dl>
        {:else}
          <div class="ui-empty">
            <strong>No shortcuts found</strong>
            <p>Try an action like “New session” or a key like “{modifier} + K”.</p>
            <button class="ui-button" onclick={clearSearch}>Show all shortcuts</button>
          </div>
        {/each}
      {:else}
        <div class="app">
          <Wordmark width={124} />
          <p>Version {workspace.version}</p>
        </div>
        {#if update.state !== 'unsupported'}
          <div class="group update">
            <div class="setting">
              <span role="status">{updateText}</span>
              {#if update.state === 'ready'}
                <button class="ui-button primary" onclick={onrestart}>Restart to update</button>
              {:else if update.state === 'current' || update.state === 'failed'}
                <button class="ui-button" onclick={checkForUpdate}>{update.state === 'failed' ? 'Try again' : 'Check now'}</button>
              {/if}
            </div>
          </div>
        {/if}
        <div class="group">
          {#each resources as item (item.link)}
            <button class="resource" onclick={() => open(item.link)}>
              <item.icon size={16} />{item.name}<ArrowUpRight size={15} />
            </button>
          {/each}
        </div>
        <p class="footnote">Your threads are saved on this computer until you close them in Nimbus. Agents keep their own history, and changes to your files stay.</p>
      {/if}
    </div>
  {/each}
</div>

<style>
  .settings {
    display: grid;
    grid-template-columns: 180px minmax(0, 1fr);
    /* One height for every tab. The rest of the dialog takes 92px, so only the panel scrolls. */
    height: min(560px, 95vh - var(--top) - 92px);
  }
  .tabs { display: flex; flex-direction: column; gap: var(--space-1); margin-left: -10px; }
  .tabs button { gap: 10px; padding: 10px 12px; border-radius: var(--radius-md); color: var(--muted); white-space: nowrap; }
  .tabs button:hover { color: var(--text); background: var(--hover); }
  .tabs [aria-selected="true"], .tabs [aria-selected="true"]:hover {
    color: var(--text);
    font-weight: 570;
    background: var(--selected);
    box-shadow: inset 3px 0 var(--accent);
  }
  .tabs [aria-selected="true"] > :global(svg) { color: var(--accent); }
  .panel { overflow-y: auto; scrollbar-gutter: stable; padding: 0 10px 5px var(--space-6); }
  /* Shared with the Agents panel. */
  .panel :global(h3) {
    margin: 0 0 14px;
    font: 400 26px/34px var(--font-display);
    letter-spacing: -.032em;
    color: var(--display);
  }
  .panel :global(.group) { margin: 0; background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius-lg); overflow: clip; }
  .panel :global(.group > * + *) { border-top: 1px solid var(--line); }
  h4 { margin: var(--space-5) 0 var(--space-2); font-size: var(--text-sm); font-weight: 620; color: var(--accent); }
  h3 + h4, .filter + h4 { margin-top: 0; }
  p { color: var(--muted); font-size: var(--text-sm); line-height: 1.5; }
  .error { margin-bottom: var(--space-3); color: var(--danger); overflow-wrap: anywhere; }
  ul { padding: 0; list-style: none; }
  li { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 8px 14px; }
  li .text { display: flex; flex-direction: column; }
  li button { flex: none; font-size: var(--text-sm); font-weight: 500; color: var(--accent); }
  li button:hover { text-decoration: underline; }
  .setting { display: flex; align-items: center; justify-content: space-between; gap: var(--space-4); min-height: 60px; padding: 11px var(--space-4); }
  .text { min-width: 0; }
  .text label, .text span { font-weight: 540; }
  .text label { cursor: pointer; }
  .text p { margin-top: 3px; }
  .select { position: relative; display: flex; align-items: center; flex: none; width: 168px; }
  .select > :global(svg) { position: absolute; right: 9px; color: var(--muted); pointer-events: none; }
  .agent > :global(span) { position: absolute; left: 10px; pointer-events: none; }
  select {
    appearance: none;
    width: 100%;
    padding: 7px 28px 7px 11px;
    background: var(--raised);
    border: 1px solid var(--edge);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-card);
    text-overflow: ellipsis;
    transition: border-color var(--fast);
  }
  .agent select { padding-left: 34px; }
  select:hover { border-color: var(--edge-strong); }
  input[role="switch"] {
    appearance: none;
    position: relative;
    flex: none;
    width: 40px;
    height: 22px;
    margin: 0;
    border-radius: 11px;
    background: var(--edge);
    box-shadow: inset 0 0 0 1px var(--edge-strong);
    cursor: pointer;
    transition: background-color var(--fast), box-shadow var(--fast);
  }
  input[role="switch"]::before {
    content: '';
    position: absolute;
    top: 3px;
    left: 3px;
    width: 16px;
    height: 16px;
    border-radius: 50%;
    background: var(--text);
    transition: translate var(--fast) var(--ease-out), background-color var(--fast);
  }
  input[role="switch"]:checked { background: var(--accent); box-shadow: none; }
  input[role="switch"]:checked::before { translate: 18px; background: var(--on-accent); }
  input[role="switch"]:focus-visible { outline-offset: 2px; }
  .filter {
    position: sticky;
    top: 0;
    display: flex;
    align-items: center;
    padding-bottom: var(--space-4);
    background: var(--panel);
    color: var(--muted);
  }
  .filter > :global(svg) { position: absolute; left: var(--space-3); pointer-events: none; }
  .filter input {
    width: 100%;
    padding: 9px 132px 9px 36px;
    border-radius: var(--radius-md);
    border: 1px solid var(--edge);
    color: var(--text);
    background: var(--surface);
  }
  .filter input::-webkit-search-cancel-button { display: none; }
  .filter input::placeholder { color: var(--muted); }
  .filter span { position: absolute; right: 12px; font-size: var(--text-sm); font-variant-numeric: tabular-nums; pointer-events: none; }
  .filter span:has(+ button) { right: 38px; }
  .filter button { position: absolute; right: 4px; }
  .ui-empty strong { color: var(--text); font-size: var(--text-body); }
  .ui-empty p { margin: var(--space-1) 0 var(--space-4); }
  .ui-empty button { margin: auto; }
  dl div { display: flex; align-items: center; justify-content: space-between; gap: var(--space-4); min-height: 42px; padding: 7px 14px; }
  dl div:hover { background: var(--hover); }
  dd { display: flex; align-items: center; gap: var(--space-1); margin: 0; font-size: var(--text-sm); color: var(--muted); }
  dd span { padding: 0 2px; }
  .app {
    display: flex;
    flex-direction: column;
    justify-content: center;
    height: 148px;
    margin-bottom: 16px;
    padding: 0 24px;
    background: var(--canvas) url('./blue-hour.png') 132px 62% / 500px no-repeat;
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
  }
  .app p { margin-top: 8px; user-select: text; }
  .panel .update { margin-bottom: 12px; }
  .update button { flex: none; }
  .resource { width: 100%; gap: 12px; min-height: 44px; padding: 0 14px; }
  .resource:hover { background: var(--hover); }
  .resource > :global(svg) { color: var(--muted); }
  .resource > :global(svg:last-child) { margin-left: auto; }
  .footnote { margin-top: 14px; }
</style>
