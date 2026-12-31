<script lang="ts">
  import { CornerDownLeft, GitBranch, Plus, Search, Settings, Terminal } from '@lucide/svelte'
  import type { AgentId } from '../../shared/bridge'
  import {
    activeSubagents, agents, parentThreadOf, threadParticipants, threadState, threadStatusLabel,
    type Thread, type ThreadNavigation
  } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import ThreadPreview from './ThreadPreview.svelte'
  import UsageButton from './UsageButton.svelte'

  let { modifier, running, waiting = 0, threads, allThreads, active, navigation, floating, models, onselect, onnew, ondialog }: {
    modifier: string
    running: number
    waiting?: number
    threads: Thread[]
    allThreads?: Thread[]
    active?: Thread
    navigation?: ThreadNavigation
    floating: boolean
    models: Partial<Record<AgentId, string>>
    onselect: (thread: Thread) => void
    onnew: () => void
    ondialog: (name: 'Threads' | 'Settings') => void
  } = $props()

  let lookupThreads = $derived(allThreads ?? threads)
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
        {const parent = $derived(parentThreadOf(lookupThreads, thread))}
        {const parentAgent = $derived(thread.handoff?.parentAgents[0] ?? parent?.agent)}
        {const liveParentTitle = $derived(parent?.title ?? thread.handoff?.parentTitle)}
        {const fromPrefix = $derived(
          thread.handoff
            ? (parentAgent ? `From ${agents[parentAgent].name}` : 'From') + (liveParentTitle ? ` · “${liveParentTitle}”` : '') + ' · '
            : ''
        )}
        {const activeSubs = $derived(activeSubagents(thread))}
        {const waitingSubs = $derived(activeSubs.some(s => s.status === 'waiting'))}
        {const extraTip = $derived([
          thread.worktree && 'Worktree: ' + thread.worktree.branch,
          activeSubs.length && `${activeSubs.length} ${activeSubs.length === 1 ? 'subagent' : 'subagents'} active`,
          liveParentTitle && ('From ' + (parentAgent ? agents[parentAgent].name + ' · ' : '') + '“' + liveParentTitle + '”')
        ].filter(Boolean).join(' · '))}
        {const tooltip = $derived(name + (extraTip ? ' · ' + extraTip : '') + shortcut)}
        <div class={['slot', { divided: !thread.pinned && threads[i - 1]?.pinned }]} {@attach (navigation?.thread ?? active) === thread ? reveal : undefined}>
          <button class={['thread', { current, highlighted: navigation?.thread === thread }]}
            aria-label={name} aria-current={current} title={tooltip}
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
                  <AgentIcon agent={secondary} size={13} />
                </span>
              {/if}
              {#if activeSubs.length > 0}
                <span class={['sub-badge', { waiting: waitingSubs }]} aria-hidden="true">
                  {activeSubs.length}
                </span>
              {/if}
              {#if thread.worktree}
                <span class="wt-badge" aria-hidden="true">
                  <GitBranch size={9} />
                </span>
              {/if}
            </span>
            {#if peek}
              <span class="details">
                <span class="truncate">{thread.title}</span>
                <small class="truncate">
                  {current ? 'Open · ' : ''}{#if status}<span class={state}>{status}</span>{' · '}{/if}{#if activeSubs.length}<span class={waitingSubs ? 'waiting' : 'working'}>{activeSubs.length} {activeSubs.length === 1 ? 'subagent' : 'subagents'}</span>{' · '}{/if}{fromPrefix}{#if thread.worktree}{thread.worktree.branch}{' · '}{/if}{thread.project.name}
                </small>
              </span>
              {#if i < 9}<kbd class="keycap">{i + 1}</kbd>{/if}
            {/if}
          </button>
        </div>
      {/each}
    </div>

    {#if peek}
      {#if navigation?.thread}
        <ThreadPreview thread={navigation.thread} parent={parentThreadOf(lookupThreads, navigation.thread)} />
      {:else}
        <p role="status">Send a message or open a terminal to start a thread.</p>
      {/if}
    {/if}
  </div>

  {#if cycle}
    <div class="target ui-popover" role="status">
      <div class="destination">
        <div class="details">
          <span class="truncate">{cycle.title}</span>
          <small class="truncate">{cycle.worktree ? `${cycle.worktree.branch} · ` : ''}{cycle.project.name}</small>
        </div>
        <span>{threads.indexOf(cycle) + 1} of {threads.length}</span>
      </div>
      <div class="hint">
        Release <kbd class="keycap">Ctrl</kbd> to open <CornerDownLeft size={14} />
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
    background: var(--panel);
    border-right: 1px solid var(--line);
  }
  .floating { position: absolute; inset: 0 auto 0 0; }
  button {
    width: 40px;
    height: 40px;
    flex: none;
    border-radius: var(--radius-lg);
    justify-content: center;
    color: var(--muted);
  }
  button:hover { color: var(--text); background: var(--hover); }
  .new { background: var(--selected); color: var(--text); }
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
    background: var(--edge);
  }
  .list { width: 100%; overflow-y: auto; scrollbar-width: none; overscroll-behavior: contain; }
  .slot, .mark { display: flex; align-items: center; justify-content: center; }
  .slot { height: 52px; }
  /* Pinned threads come first. */
  .divided { position: relative; height: 61px; padding-top: 9px; }
  .divided::before { content: ''; position: absolute; top: 4px; width: 34px; height: 1px; background: var(--edge); }
  .mark { position: relative; width: 40px; height: 40px; flex: none; }
  .mark.ended { opacity: .55; }
  .co-agent {
    position: absolute;
    top: -1px;
    right: -1px;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--canvas);
    border: 1px solid var(--edge);
  }
  .wt-badge {
    position: absolute;
    bottom: 0;
    left: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    border-radius: 4px;
    background: var(--panel);
    border: 1px solid var(--edge);
    color: var(--accent);
  }
  .sub-badge {
    position: absolute;
    top: -1px;
    left: -1px;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 14px;
    height: 14px;
    padding: 0 3px;
    border-radius: 999px;
    background: var(--canvas);
    border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--edge));
    color: var(--accent);
    font-size: 9px;
    font-weight: 650;
    line-height: 1;
    font-variant-numeric: tabular-nums;
  }
  .sub-badge.waiting {
    border-color: color-mix(in srgb, var(--warning) 55%, var(--edge));
    color: var(--warning);
  }
  .working { --signal: var(--accent); }
  .stopping { --signal: var(--muted); }
  .ready { --signal: var(--success); }
  .problem { --signal: var(--danger); }
  .waiting { --signal: var(--warning); }
  small span { color: var(--signal); }
  .mark:is(.working, .stopping, .waiting, .problem, .ready)::after {
    content: '';
    position: absolute;
    bottom: 1px;
    right: 1px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 2px solid var(--panel);
    background: var(--signal);
  }
  .mark:is(.waiting, .problem)::after { width: 10px; height: 10px; }
  .current { background: var(--selected); }
  .highlighted {
    anchor-name: --thread;
    background: var(--raised);
  }

  .peek {
    position: absolute;
    top: 66px;
    left: 0;
    width: 322px;
    max-height: calc(100% - 78px);
    margin: 0;
    background: var(--panel);
    border: 1px solid var(--edge);
    border-left: none;
    border-radius: 0 16px 16px 0;
    overflow: clip;
    box-shadow: var(--shadow-popover);
    z-index: 1;
  }
  .peek .history {
    width: 100%;
    height: 50px;
    padding: 0 21px;
    gap: 19px;
    color: var(--text);
    background:
      linear-gradient(90deg, var(--panel) 35%, color-mix(in srgb, var(--panel) 40%, transparent)),
      linear-gradient(0deg, var(--panel), transparent),
      url('./blue-hour.png') center 47% / cover;
  }
  .peek .history::before { display: none; }
  .history span { font: 400 23px/31px var(--font-display); letter-spacing: -.032em; }
  .history small { margin-left: auto; font-size: var(--text-sm); font-weight: 550; }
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
  .details {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
    letter-spacing: -.01em;
    font-size: var(--text-body);
    font-weight: 450;
    line-height: 19px;
  }
  .current .details, .highlighted .details, .target .details { font-weight: 550; }
  .details small { font-size: var(--text-sm); font-weight: 400; line-height: 16px; color: var(--muted); }
  .highlighted kbd { color: var(--text); background: var(--pressed); }

  .target {
    position: absolute;
    position-anchor: --thread;
    top: anchor(center);
    left: 67px;
    transform: translateY(-50%);
    width: 247px;
    font-size: var(--text-sm);
    pointer-events: none;
  }
  .destination, .hint { display: flex; align-items: center; padding-inline: 14px; gap: 6px; }
  .destination { height: 56px; }
  .destination > span, .hint :global(svg) { color: var(--accent); margin-left: auto; }
  .hint { height: 34px; color: var(--muted); border-top: 1px solid var(--edge); }
</style>
