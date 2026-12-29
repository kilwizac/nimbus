<script lang="ts">
  import { ArrowUpRight, Bot, Info, Keyboard, Palette, SlidersHorizontal } from '@lucide/svelte'
  import { agentIds, scales, type AccountState, type AgentId, type AgentSetup, type Link, type Scale, type Workspace } from '../../shared/bridge'
  import { agents, errorText } from './workspace'
  import { preferences, setPreference, terminalSizes, type NotificationMode } from './preferences.svelte'
  import AgentPanel from './AgentPanel.svelte'
  import Wordmark from './Wordmark.svelte'
  import mark from '../../../brand/mark/nimbus-simplified.svg'

  let { workspace, checkingClis = false, modifier, setupAgent, ondefaultagent, onchecked, onaccount, onterminal }: {
    workspace: Workspace
    checkingClis?: boolean
    modifier: string
    setupAgent?: AgentId
    ondefaultagent: (agent: AgentId) => void
    onchecked?: (setup: AgentSetup) => void
    onaccount?: (agent: AgentId, state: AccountState) => void
    onterminal?: () => void
  } = $props()

  const tabs = [
    { id: 'general', name: 'General', icon: SlidersHorizontal },
    { id: 'appearance', name: 'Appearance', icon: Palette },
    { id: 'agents', name: 'Agents', icon: Bot },
    { id: 'shortcuts', name: 'Keyboard shortcuts', icon: Keyboard },
    { id: 'about', name: 'About', icon: Info }
  ] as const

  let tab = $derived<(typeof tabs)[number]['id']>(setupAgent ? 'agents' : 'general')
  let error = $state('')
  let shortcuts = $derived([
    { name: 'Sessions', keys: [
      ['New session', modifier + ' N'],
      ['Hand off thread', modifier + ' Shift H'],
      ['Archive session', modifier + ' Shift A'],
      ['Search sessions', modifier + ' K'],
      ['Open project', modifier + ' O'],
      ['Toggle sidebar', modifier + ' B'],
      ['Settings', modifier + ' ,']
    ] },
    { name: 'Messages', keys: [
      ['Send message', preferences.modifiedEnter ? modifier + ' Enter' : 'Enter'],
      ['New line', preferences.modifiedEnter ? 'Enter or Shift Enter' : 'Shift Enter'],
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

  function open(link: Link) {
    error = ''
    window.nimbus.openLink(link).catch(() => error = 'Couldn’t open the browser.')
  }
</script>

{#snippet about(id: string, label: string, help: string)}
  <div class="text">
    <label for={id}>{label}</label>
    <p id="{id}-help">{help}</p>
  </div>
{/snippet}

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
        <div class="setting">
          {@render about('default-agent', 'Default agent', 'New sessions start with this agent.')}
          <select id="default-agent" aria-describedby="default-agent-help" value={preferences.defaultAgent}
            onchange={e => ondefaultagent(e.currentTarget.value as AgentId)}>
            {#each agentIds as agent (agent)}<option value={agent}>{agents[agent].name}</option>{/each}
          </select>
        </div>
        <div class="setting">
          {@render about('send-key', 'Send message with', preferences.modifiedEnter
            ? 'Enter adds a new line.' : 'Shift + Enter adds a new line.')}
          <select id="send-key" aria-describedby="send-key-help" value={String(preferences.modifiedEnter)}
            onchange={e => setPreference('modifiedEnter', e.currentTarget.value === 'true')}>
            <option value="false">Enter</option>
            <option value="true">{modifier} + Enter</option>
          </select>
        </div>
        <div class="setting">
          {@render about('notifications', 'Desktop notifications',
            preferences.notifications === 'off'
              ? 'No desktop notifications while Nimbus is in the background.'
              : preferences.notifications === 'attention'
                ? 'When Nimbus is in the background, notify when an agent needs you or hits a problem. Includes the session title.'
                : 'When Nimbus is in the background, notify when an agent needs you, hits a problem or finishes. Includes the session title.')}
          <select id="notifications" aria-describedby="notifications-help" value={preferences.notifications}
            onchange={e => setPreference('notifications', e.currentTarget.value as NotificationMode)}>
            <option value="off">Off</option>
            <option value="attention">Needs attention</option>
            <option value="all">All updates</option>
          </select>
        </div>
        <div class="setting">
          {@render about('confirm-close', 'Confirm before closing idle sessions',
            'Closing removes the conversation. Archiving is instant, and Nimbus always asks if work is still running.')}
          <input type="checkbox" role="switch" id="confirm-close" aria-describedby="confirm-close-help"
            checked={preferences.confirmIdleClose} onchange={e => setPreference('confirmIdleClose', e.currentTarget.checked)} />
        </div>
      {:else if id === 'appearance'}
        <div class="setting">
          {@render about('scale', 'Interface size', 'Scales everything in the window.')}
          <select id="scale" aria-describedby="scale-help" value={String(workspace.scale)}
            onchange={e => resize(e.currentTarget)}>
            {#each scales as scale (scale)}<option value={String(scale)}>{scale}%{scale === 100 ? ' (default)' : ''}</option>{/each}
          </select>
        </div>
        <div class="setting">
          {@render about('terminal-size', 'Terminal text size', 'Applies to the Claude Code terminal, including open ones.')}
          <select id="terminal-size" aria-describedby="terminal-size-help" value={String(preferences.terminalSize)}
            onchange={e => setPreference('terminalSize', Number(e.currentTarget.value))}>
            {#each terminalSizes as size (size)}<option value={String(size)}>{size} px{size === 14 ? ' (default)' : ''}</option>{/each}
          </select>
        </div>
      {:else if id === 'agents'}
        <AgentPanel launchers={workspace.launchers} {checkingClis} initialAgent={setupAgent}
          onchecked={setup => {
            if (onchecked) onchecked(setup)
            else Object.assign(workspace, setup)
          }} {onaccount} {onterminal} />
      {:else if id === 'shortcuts'}
        {#each shortcuts as group (group.name)}
          <h4>{group.name}</h4>
          <dl>
            {#each group.keys as [action, keys] (action)}
              <div><dt>{action}</dt><dd><kbd>{keys}</kbd></dd></div>
            {/each}
          </dl>
        {/each}
      {:else}
        <div class="app">
          <img src={mark} width="44" alt="" draggable="false" />
          <div>
            <Wordmark width={84} />
            <p>Version {workspace.version}</p>
          </div>
        </div>
        <p>Projects and chats close with Nimbus. Agents may keep their own history, and changes to your files stay.</p>
        <div class="links">
          <button onclick={() => open('guide')}>User guide <ArrowUpRight size={14} /></button>
          <button onclick={() => open('security')}>Security and privacy <ArrowUpRight size={14} /></button>
          <button onclick={() => open('issues')}>Report a bug <ArrowUpRight size={14} /></button>
        </div>
      {/if}
    </div>
  {/each}
</div>

<style>
  .settings {
    display: grid;
    grid-template-columns: 172px minmax(0, 1fr);
    /* One height for every tab. The rest of the dialog takes 92px, so only the panel scrolls. */
    height: min(520px, 95vh - var(--top) - 92px);
  }
  .tabs { display: flex; flex-direction: column; gap: 2px; margin-left: -10px; padding-right: 12px; border-right: 1px solid var(--line); }
  .tabs button { gap: 10px; padding: 9px 10px; border-radius: 8px; color: var(--muted); white-space: nowrap; }
  .tabs button:hover { color: var(--text); background: var(--hover); }
  .tabs [aria-selected="true"] { color: var(--text); background: var(--selected); }
  .panel { overflow-y: auto; scrollbar-width: thin; scrollbar-gutter: stable; padding: 2px 10px 2px 24px; }
  h3 { margin: 0 0 6px; font-size: 15px; font-weight: 550; line-height: 30px; }
  h4 { margin: 18px 0 4px; font-size: 12px; font-weight: 500; color: var(--muted); }
  h3 + h4 { margin-top: 0; }
  p { color: var(--muted); font-size: 13px; line-height: 1.5; }
  .error { color: #ffc097; }
  .setting { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 14px 0; }
  .setting + .setting { border-top: 1px solid var(--line); }
  .text { min-width: 0; }
  .text p { margin-top: 2px; }
  select { flex: none; width: 160px; padding: 7px 10px; background: var(--surface); border: 1px solid var(--edge); border-radius: 7px; }
  input {
    appearance: none;
    position: relative;
    flex: none;
    width: 36px;
    height: 20px;
    margin: 0;
    border-radius: 10px;
    background: #4a4e57;
    cursor: pointer;
    transition: background 120ms;
  }
  input::before {
    content: '';
    position: absolute;
    top: 3px;
    left: 3px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--text);
    transition: translate 120ms, background 120ms;
  }
  input:checked { background: var(--accent); }
  input:checked::before { translate: 16px; background: #17191c; }
  input:focus-visible { outline-offset: 2px; }
  dl { margin: 0; }
  dl div { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 0; }
  dd { margin: 0; }
  kbd { padding: 2px 7px; font-size: 12px; color: var(--muted); background: var(--surface); border: 1px solid var(--edge); border-radius: 7px; }
  .app { display: flex; align-items: center; gap: 14px; margin: 8px 0 16px; }
  .app p { margin-top: 5px; user-select: text; }
  .links { display: grid; justify-items: start; gap: 4px; margin-top: 14px; }
  .links button { gap: 4px; padding: 5px 0; color: var(--accent); }
  .links button:hover { text-decoration: underline; }
</style>
