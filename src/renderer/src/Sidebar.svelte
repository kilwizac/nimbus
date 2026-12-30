<script lang="ts">
  import { CornerDownLeft, Plus, Search, Settings, Terminal } from '@lucide/svelte'
  import type { AgentId } from '../../shared/bridge'
  import { agents, threadParticipants, threadState, threadStatusLabel, type Thread, type ThreadNavigation } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import ThreadPreview from './ThreadPreview.svelte'
  import UsageButton from './UsageButton.svelte'

  let { modifier, running, waiting = 0, threads, active, navigation, floating, models, onselect, onnew, ondialog }: {
    modifier: string
    running: number
    waiting?: number
    threads: Thread[]
    active?: Thread
    navigation?: ThreadNavigation
    floating: boolean
    models: Partial<Record<AgentId, string>>
    onselect: (thread: Thread) => void
    onnew: () => void
    ondialog: (name: 'Threads' | 'Settings') => void
  } = $props()

  let peek = $derived(navigation?.mode === 'peek')
  let cycle = $derived(navigation?.mode === 'cycle' ? navigation.thread : undefined)

  function reveal(row: HTMLElement) {
    row.scrollIntoView({ block: 'nearest' })
  }
</script>

<nav aria-label="Workspace" class={{ floating }}>
  <button aria-label="New session" title="New session ({modifier}+N)" class="new" onclick={onnew}>
    <Plus size={21} />
  </button>
  <div class={['threads', { peek }]}>
    <button class="history" aria-label="Threads"
      aria-keyshortcuts={(modifier === '⌘' ? 'Meta' : 'Control') + '+K Control+Space'}
      title={`Threads (${modifier}+K) · ${running} running${waiting ? ` · ${waiting} waiting` : ''} · Hold Ctrl+Space to peek`}
      onclick={() => ondialog('Threads')}>
      <Search size={18} />
      {#if peek}
        <span>Threads</span>
        <small>{running} running{#if waiting}{' · '}{waiting} waiting{/if}</small>
      {/if}
    </button>

    <div class="list">
      {#each threads as thread, i (thread.id)}
        {const current = $derived(active === thread)}
        {const state = $derived(threadState(thread))}
        {const status = $derived(threadStatusLabel(thread))}
        {const shortcut = $derived(i < 9 ? ' (' + modifier + '+' + (i + 1) + ')' : '')}
        {const name = $derived(thread.title + ' · ' + thread.project.name + (thread.pinned ? ' · Pinned' : '') + (status ? ' · ' + status : ''))}
        {const participants = $derived(thread.terminal ? [] : threadParticipants(thread))}
        {const secondary = $derived(participants.length > 1 ? (participants.findLast(a => a !== thread.agent) ?? participants[1]) : undefined)}
        {const parentAgent = $derived(thread.handoff?.parentAgents[0])}
        {const fromPrefix = $derived(parentAgent ? 'From ' + agents[parentAgent].name + ' · ' : '')}
        <div class={['slot', { divided: !thread.pinned && threads[i - 1]?.pinned }]} {@attach (navigation?.thread ?? active) === thread ? reveal : undefined}>
          <button class={['thread', { current, highlighted: navigation?.thread === thread }]}
            aria-label={name} aria-current={current} title={name + shortcut}
            aria-keyshortcuts={i < 9 ? (modifier === '⌘' ? 'Meta+' : 'Control+') + (i + 1) : undefined}
            onclick={() => onselect(thread)}>
            <span class={['mark', state]}>
              {#if thread.terminal}
                <Terminal size={18} />
              {:else}
                <AgentIcon agent={thread.agent} size={thread.agent === 'codex' ? 20 : 18} />
              {/if}
              {#if secondary}
                <span class="co-agent" aria-hidden="true">
                  <AgentIcon agent={secondary} size={11} />
                </span>
              {/if}
            </span>
            {#if peek}
              <span class="details">
                <span class="truncate">{thread.title}</span>
                <small class="truncate">{fromPrefix}{current ? 'Open · ' : ''}{status && state !== 'working' ? status + ' · ' : ''}{thread.project.name}</small>
              </span>
              {#if i < 9}<kbd>{i + 1}</kbd>{/if}
            {/if}
          </button>
        </div>
      {/each}
    </div>

    {#if peek}
      {#if navigation?.thread}
        <ThreadPreview thread={navigation.thread} />
      {:else}
        <p role="status">Send a message or open a terminal to start a thread.</p>
      {/if}
    {/if}
  </div>

  {#if cycle}
    <div class="target" role="status">
      <div class="destination">
        <div class="details">
          <span class="truncate">{cycle.title}</span>
          <small class="truncate">{cycle.project.name}</small>
        </div>
        <span>{threads.indexOf(cycle) + 1} of {threads.length}</span>
      </div>
      <div class="hint">
        Release <b>Ctrl</b> to open <CornerDownLeft size={14} />
      </div>
    </div>
  {/if}

  <UsageButton {models} />
  <button aria-label="Settings" title="Settings ({modifier}+,)" onclick={() => ondialog('Settings')}>
    <Settings size={18} />
  </button>
</nav>

<style>
  nav {
    position: relative;
    z-index: 2;
    display: flex;
    flex-direction: column;
    align-items: center;
    flex: none;
    gap: 4px;
    padding-block: 12px;
    width: 60px;
    background: #14161b;
    border-right: 1px solid var(--line);
  }
  .floating { position: absolute; inset: 0 auto 0 0; }
  button {
    width: 40px;
    height: 40px;
    flex: none;
    border-radius: 12px;
    justify-content: center;
    color: #c3c8cf;
  }
  button:hover { color: var(--text); background: var(--hover); }
  .new { background: #272a31; color: var(--text); }
  .new:hover { background: var(--edge); }
  .threads {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-height: 0;
    width: 60px;
    margin-top: 10px;
  }
  .history { height: 51px; position: relative; }
  .history::before {
    content: '';
    position: absolute;
    top: 0;
    width: 34px;
    height: 1px;
    background: #34373f;
  }
  .list { width: 100%; overflow-y: auto; scrollbar-width: none; overscroll-behavior: contain; }
  .slot, .mark { display: flex; align-items: center; justify-content: center; }
  .slot { height: 52px; }
  /* Pinned threads come first. */
  .divided { position: relative; height: 61px; padding-top: 9px; }
  .divided::before { content: ''; position: absolute; top: 4px; width: 34px; height: 1px; background: #34373f; }
  .mark { position: relative; width: 40px; height: 40px; flex: none; }
  .mark.ended { opacity: .55; }
  .co-agent {
    position: absolute;
    top: 2px;
    right: 2px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 15px;
    height: 15px;
    border-radius: 50%;
    background: #14161b;
    border: 1px solid #2c313b;
  }
  .current .co-agent { background: #2b3344; border-color: #3d475c; }
  .peek .current .co-agent { background: #272b34; }
  .highlighted .co-agent { background: #242c40; }
  .working::after, .stopping::after, .waiting::after, .problem::after, .ready::after {
    content: '';
    position: absolute;
    top: 26px;
    left: 27px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    border: 2px solid #14161b;
  }
  .working::after { background: var(--accent); }
  .stopping::after { background: #7985a8; }
  .ready::after { background: #7fd1a5; }
  .problem::after { background: #f08d95; width: 7px; height: 7px; }
  .waiting::after { background: #f6c676; width: 8px; height: 8px; animation: arrive 260ms ease-out; }
  @keyframes arrive { from { scale: .5; opacity: .4; } to { scale: 1; opacity: 1; } }
  .current { background: #2b3344; }
  .current .mark::after { border-color: #2b3344; }
  .peek .current .mark::after { border-color: #272b34; }
  .highlighted {
    anchor-name: --thread;
    background: #242c40;
    box-shadow: inset 0 0 0 1.5px var(--accent);
  }
  .highlighted .mark::after { border-color: #242c40; }

  .peek {
    position: absolute;
    top: 66px;
    left: 0;
    width: 322px;
    max-height: calc(100% - 78px);
    margin: 0;
    background: #191b21;
    border: 1px solid #363a43;
    border-left: none;
    border-radius: 0 16px 16px 0;
    overflow: clip;
    box-shadow: 6px 10px 26px #00000040;
    z-index: 1;
  }
  .peek .history {
    width: 100%;
    height: 50px;
    padding: 0 21px;
    gap: 19px;
    color: var(--text);
    background:
      linear-gradient(90deg, #191b21 35%, #191b2166),
      linear-gradient(0deg, #191b21, #191b2111),
      url('./blue-hour.png') center 47% / cover;
  }
  .peek .history::before { display: none; }
  .history span { font: 400 23px/31px 'Newsreader Variable', Georgia, serif; letter-spacing: -.04em; }
  .history small { margin-left: auto; font-size: 12px; font-weight: 550; color: #e6ecff; }
  .peek p { padding: 8px 21px 20px; color: var(--muted); line-height: 1.5; }
  .peek .thread {
    width: 302px;
    height: 48px;
    border-radius: 11px;
    padding: 0 12px 0 1px;
    gap: 8px;
    text-align: left;
    color: var(--text);
  }
  .peek .current { background: #272b34; }
  .peek .highlighted { background: #29354d; box-shadow: inset 0 0 0 1px var(--accent); }
  .details {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
    letter-spacing: -.01em;
    font-size: 14px;
    font-weight: 450;
    line-height: 19px;
  }
  .current .details, .highlighted .details, .target .details { font-weight: 550; }
  .details small { font-size: 12px; font-weight: 400; line-height: 16px; color: var(--muted); }
  .highlighted small { color: #cfd9ed; }
  kbd {
    font-size: 12px;
    font-weight: 550;
    line-height: 20px;
    min-width: 22px;
    text-align: center;
    background: #272a31;
    border: 1px solid #454952;
    border-radius: 6px;
  }
  .highlighted kbd { color: #162138; background: #b7caff; border-color: #b8c9f7; }

  .target {
    position: absolute;
    position-anchor: --thread;
    top: anchor(center);
    left: 67px;
    transform: translateY(-50%);
    width: 247px;
    border-radius: 13px;
    border: 1px solid #3b414e;
    background: #1c1f26;
    box-shadow: 0 8px 20px #0000004d;
    font-size: 12px;
    pointer-events: none;
  }
  .destination, .hint { display: flex; align-items: center; padding-inline: 14px; gap: 6px; }
  .destination { height: 56px; }
  .destination > span, .hint :global(svg) { color: var(--accent); margin-left: auto; }
  .hint { height: 34px; color: #c3c8cf; border-top: 1px solid #313741; }
  b { font-weight: 600; color: var(--text); }
</style>
