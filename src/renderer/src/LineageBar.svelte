<script lang="ts">
  import { Bot, Check, ChevronDown, CircleAlert, CornerUpLeft, GitBranch, LoaderCircle, Terminal } from '@lucide/svelte'
  import {
    activeSubagents, agents, threadState, threadStatusLabel,
    type Thread, type ThreadState
  } from './workspace'
  import AgentIcon from './AgentIcon.svelte'

  let {
    thread,
    parent,
    children = [],
    onselectthread,
    onreturn,
    onopenoverview,
    onopen
  }: {
    thread: Thread
    parent?: Thread
    children?: Thread[]
    onselectthread: (threadId: string) => void
    onreturn?: () => void
    onopenoverview?: () => void
    onopen?: (open: boolean) => void
  } = $props()

  const uid = $props.id()
  const popoverId = `lineage-children-${uid}`
  const anchor = `--lineage-${uid.replace(/[^a-zA-Z0-9_-]/g, '')}`

  let popover = $state<HTMLDivElement>()
  let childrenOpen = $state(false)

  let subagents = $derived(thread.subagents ?? [])
  let activeSubs = $derived(activeSubagents(thread))
  let waitingSubs = $derived(activeSubs.filter(s => s.status === 'waiting').length)
  let failedSubs = $derived(subagents.filter(s => s.status === 'failed').length)
  let hasParentInfo = $derived(!!parent || !!thread.handoff)
  let visible = $derived(hasParentInfo || children.length > 0 || subagents.length > 0)

  let childAggregateState = $derived.by((): ThreadState | undefined => {
    let best: ThreadState | undefined
    for (const child of children) {
      const s = threadState(child)
      if (s === 'waiting') return 'waiting'
      if (s === 'problem') best = 'problem'
      else if (s === 'working' && best !== 'problem') best = 'working'
      else if (s === 'ready' && !best) best = 'ready'
    }
    return best
  })

  function selectChild(threadId: string) {
    popover?.hidePopover()
    onselectthread(threadId)
  }

  function popoverKey(event: KeyboardEvent & { currentTarget: HTMLButtonElement }) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const buttons = [...popover?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []]
    const idx = buttons.indexOf(event.currentTarget)
    if (idx < 0 || !buttons.length) return
    buttons[(idx + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus()
  }
</script>

{#if visible}
  <div class="lineage-bar" role="region" aria-label="Thread lineage">
    <div class="left">
      {#if parent}
        <button type="button" class="crumb parent"
          title={`Open parent thread: ${parent.title}${parent.archived ? ' (archived)' : ''}`}
          onclick={() => onselectthread(parent.id)}>
          <span class="prefix">From</span>
          {#if parent.terminal}
            <Terminal size={13} />
          {:else}
            <AgentIcon agent={parent.agent} size={13} />
          {/if}
          <span class="truncate">{parent.title}</span>
          {#if parent.archived}<span class="muted">(archived)</span>{/if}
        </button>
      {:else if thread.handoff}
        <span class="crumb deleted" title={`Handed off from “${thread.handoff.parentTitle}” (deleted)`}>
          <span class="prefix">From</span>
          {#if thread.handoff.parentAgents[0]}
            <AgentIcon agent={thread.handoff.parentAgents[0]} size={13} />
          {/if}
          <span class="truncate">“{thread.handoff.parentTitle}”</span>
          <span class="muted">(deleted)</span>
        </span>
      {/if}

      {#if children.length > 0}
        {#if hasParentInfo}<span class="sep" aria-hidden="true"></span>{/if}
        <div class="group children" role="group" aria-label="Branched threads">
          {#if children.length <= 2}
            {#each children as child (child.id)}
              {const state = $derived(threadState(child))}
              {const status = $derived(threadStatusLabel(child))}
              <button type="button" class="chip child"
                title={child.title + (status ? ' · ' + status : '') + (child.handoff?.returnedAt ? ' · Returned' : '')}
                onclick={() => onselectthread(child.id)}>
                <span class={['dot', state]} aria-hidden="true"></span>
                {#if child.terminal}
                  <Terminal size={12} />
                {:else}
                  <AgentIcon agent={child.agent} size={12} />
                {/if}
                <span class="truncate">{child.title}</span>
                {#if child.handoff?.returnedAt}
                  <Check size={12} class="returned-mark" aria-label="Returned" />
                {/if}
              </button>
            {/each}
          {:else}
            <button type="button" class="chip trigger" style:anchor-name={anchor}
              popovertarget={popoverId} aria-expanded={childrenOpen}
              title={`Show ${children.length} branched threads`}>
              {#if childAggregateState}
                <span class={['dot', childAggregateState]} aria-hidden="true"></span>
              {:else}
                <GitBranch size={13} />
              {/if}
              <span>{children.length} branched</span>
              <ChevronDown size={13} class="chevron" />
            </button>
            <div id={popoverId} class="ui-popover children-popover" style:position-anchor={anchor}
              popover="auto" role="group" aria-label="Branched threads"
              bind:this={popover}
              {@attach () => () => { if (childrenOpen) { childrenOpen = false; onopen?.(false) } }}
              onbeforetoggle={event => onopen?.(event.newState === 'open')}
              ontoggle={event => childrenOpen = event.newState === 'open'}>
              {#each children as child, i (child.id)}
                {const state = $derived(threadState(child))}
                {const status = $derived(threadStatusLabel(child))}
                <button type="button" class="pop-item"
                  {@attach node => { node.toggleAttribute('autofocus', i === 0) }}
                  onkeydown={popoverKey}
                  onclick={() => selectChild(child.id)}>
                  <span class={['dot', state]} aria-hidden="true"></span>
                  {#if child.terminal}
                    <Terminal size={14} />
                  {:else}
                    <AgentIcon agent={child.agent} size={14} />
                  {/if}
                  <span class="pop-meta">
                    <span class="truncate pop-title">{child.title}</span>
                    <small class="truncate">
                      {child.terminal ? 'Claude Code terminal' : agents[child.agent].name}
                      {#if status} · <span class={state}>{status}</span>{/if}
                      {#if child.worktree} · {child.worktree.branch}{/if}
                      {#if child.handoff?.returnedAt} · Returned{/if}
                    </small>
                  </span>
                </button>
              {/each}
            </div>
          {/if}
        </div>
      {/if}

      {#if subagents.length > 0}
        {#if hasParentInfo || children.length > 0}<span class="sep" aria-hidden="true"></span>{/if}
        <button type="button"
          class={['chip', 'subagents', {
            waiting: waitingSubs > 0,
            working: waitingSubs === 0 && activeSubs.length > 0,
            problem: activeSubs.length === 0 && failedSubs > 0
          }]}
          disabled={!onopenoverview}
          title={onopenoverview ? 'Open thread overview' : undefined}
          onclick={() => onopenoverview?.()}>
          {#if waitingSubs > 0}
            <CircleAlert size={13} />
            <span>{waitingSubs} waiting · {subagents.length} {subagents.length === 1 ? 'subagent' : 'subagents'}</span>
          {:else if activeSubs.length > 0}
            <LoaderCircle size={13} class="spin" />
            <span>{activeSubs.length}/{subagents.length} {subagents.length === 1 ? 'subagent' : 'subagents'}</span>
          {:else}
            <Bot size={13} />
            <span>{subagents.length} {subagents.length === 1 ? 'subagent' : 'subagents'}</span>
          {/if}
        </button>
      {/if}
    </div>

    {#if parent}
      <div class="right">
        {#if thread.handoff?.returnedAt}
          <span class="ui-badge" data-tone="success"><Check size={13} />Returned</span>
          {#if onreturn}
            <button type="button" class="return-btn again" onclick={onreturn}>Return again…</button>
          {/if}
        {:else if onreturn}
          <button type="button" class="return-btn" onclick={onreturn}>
            <CornerUpLeft size={14} />Return to parent…
          </button>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .lineage-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex: none;
    flex-wrap: wrap;
    gap: 6px var(--space-3);
    min-height: 36px;
    padding: 5px 18px;
    font-size: var(--text-sm);
    color: var(--muted);
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  .left, .right, .group {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
  }
  .left { flex: 1 1 auto; }
  .right { flex: none; margin-left: auto; gap: var(--space-2); }
  .sep::before {
    content: '·' / '';
    color: var(--edge-strong);
  }
  .crumb, .chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    min-height: 26px;
    padding: 2px 8px;
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
    color: var(--muted);
  }
  .crumb { max-width: min(320px, 100%); }
  .crumb.parent { color: var(--text); padding-inline: 6px; }
  .crumb.parent:hover { background: var(--hover); }
  .crumb.deleted { opacity: .75; padding-inline: 4px; }
  .prefix, .muted { color: var(--muted); flex: none; }
  .chip {
    max-width: 200px;
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--text);
  }
  .chip:hover:enabled { background: var(--hover); border-color: var(--edge); }
  .chip:disabled { cursor: default; }
  .trigger[aria-expanded="true"] { background: var(--selected); border-color: var(--edge-strong); }
  .trigger[aria-expanded="true"] :global(.chevron) { transform: rotate(180deg); }
  .subagents { max-width: none; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .subagents.working { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 30%, var(--line)); }
  .subagents.waiting { color: var(--warning); border-color: color-mix(in srgb, var(--warning) 35%, var(--line)); }
  .subagents.problem { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 30%, var(--line)); }
  .dot {
    width: 7px;
    height: 7px;
    flex: none;
    border-radius: 50%;
    background: var(--edge-strong);
  }
  .dot.working { background: var(--accent); }
  .dot.stopping { background: var(--muted); }
  .dot.waiting { background: var(--warning); }
  .dot.ready { background: var(--success); }
  .dot.problem { background: var(--danger); }
  .chip :global(.returned-mark) { color: var(--success); flex: none; }
  .return-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 26px;
    padding: 2px 10px;
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--accent);
    white-space: nowrap;
  }
  .return-btn:hover { background: var(--hover); }
  .return-btn.again { color: var(--muted); font-weight: 450; }
  .return-btn.again:hover { color: var(--text); }

  .children-popover {
    width: min(320px, calc(100vw - 24px));
    max-height: min(300px, 50dvh);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--space-1);
    transition: opacity var(--fast) var(--ease-out);
  }
  @supports (position-area: block-end) {
    .children-popover {
      inset: auto;
      margin: 6px 0;
      position-area: block-end span-inline-end;
      position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
    }
  }
  @starting-style { .children-popover:popover-open { opacity: 0; } }
  .pop-item {
    width: 100%;
    min-height: 36px;
    padding: 6px 10px;
    gap: 8px;
    border-radius: var(--radius-sm);
    text-align: left;
    color: var(--text);
  }
  .pop-item:hover, .pop-item:focus-visible { background: var(--selected); }
  .pop-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .pop-title { font-size: var(--text-body); font-weight: 480; line-height: 18px; }
  .pop-meta small { font-size: var(--text-sm); color: var(--muted); line-height: 16px; }
  .pop-meta small .working { color: var(--accent); }
  .pop-meta small .waiting { color: var(--warning); }
  .pop-meta small .problem { color: var(--danger); }
  .pop-meta small .ready { color: var(--success); }
</style>
