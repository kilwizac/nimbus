<script lang="ts">
  import { ArrowUpRight, Check, Copy, CornerUpLeft, FileCode, GitBranch, LoaderCircle, Terminal, X } from '@lucide/svelte'
  import type { AgentId, SubagentStatus } from '../../shared/bridge'
  import {
    activeSubagents, agents, collectTouchedFiles, contextModes, isSubagentActive,
    threadParticipants, threadState, threadStatusLabel, type Thread
  } from './workspace'
  import AgentIcon from './AgentIcon.svelte'

  let {
    thread,
    onswitch,
    onopen,
    parent,
    children = [],
    onselectthread,
    onreturn,
    onstopsubagent,
    onopensubagentthread
  }: {
    thread: Thread
    onswitch: (agent: AgentId) => void
    onopen?: (open: boolean) => void
    parent?: Thread
    children?: Thread[]
    onselectthread?: (threadId: string) => void
    onreturn?: () => void
    onstopsubagent?: (id: string) => void
    onopensubagentthread?: (id: string) => void
  } = $props()

  let panel = $state<HTMLDivElement>()
  let feedback = $state.raw<{ path: string; result?: 'Copied' | 'Copy failed' }>()
  let participants = $derived(threadParticipants(thread))
  let subagents = $derived(thread.subagents ?? [])
  let activeSubCount = $derived(activeSubagents(thread).length)
  let hasRelated = $derived(!!parent || !!thread.handoff || children.length > 0)

  let participantRows = $derived(participants.map(agent => {
    const s = thread.sessions?.[agent]
    const isCurrent = thread.agent === agent
    const busy = s ? s.busy : isCurrent && thread.busy
    const stopping = s ? s.stopping : isCurrent && thread.stopping
    const closed = s ? s.closed : isCurrent && thread.closed
    const usage = s?.usage ?? (isCurrent ? thread.usage : undefined)
    const role = s?.role ?? 'driver'
    const status = stopping ? 'Stopping' : busy ? 'Running' : closed ? 'Ended' : 'Idle'
    return { agent, isCurrent, role, status, busy, usage }
  }))

  let touchedFiles = $derived(collectTouchedFiles(thread))

  let plans = $derived(thread.messages.filter(m => m.type === 'plan' && m.plan))

  let negativeSpace = $derived.by(() => {
    const items: { id: string; kind: 'Error' | 'Failed' | 'Cancelled' | 'Stopped'; text: string }[] = []
    for (const m of thread.messages) {
      if (m.type === 'error') {
        items.push({ id: m.id, kind: 'Error', text: m.text })
      } else if (m.type === 'tool' && (m.tool?.status === 'failed' || m.tool?.status === 'cancelled')) {
        items.push({
          id: m.id,
          kind: m.tool.status === 'failed' ? 'Failed' : 'Cancelled',
          text: m.text
        })
      }
    }
    for (const sub of subagents) {
      if (sub.status === 'failed') {
        items.push({
          id: 'sub-' + sub.id,
          kind: 'Failed',
          text: sub.error ? `${sub.title || sub.task}: ${sub.error}` : `Subagent failed: ${sub.title || sub.task}`
        })
      }
    }
    if (!items.length && (thread.outcome === 'incomplete' || thread.outcome === 'failed')) {
      items.push({
        id: 'outcome',
        kind: thread.outcome === 'incomplete' ? 'Stopped' : 'Error',
        text: thread.outcome === 'incomplete' ? 'Last turn stopped early.' : 'Last turn failed.'
      })
    }
    return items
  })

  function subagentStatusLabel(status: SubagentStatus): string {
    switch (status) {
      case 'starting': return 'Starting'
      case 'running': return 'Running'
      case 'waiting': return 'Needs input'
      case 'completed': return 'Completed'
      case 'failed': return 'Failed'
      case 'cancelled': return 'Stopped'
    }
  }

  function toggled(event: ToggleEvent) {
    feedback = undefined
    onopen?.(event.newState === 'open')
  }

  async function copyPath(path: string) {
    const request = { path }
    feedback = request
    try {
      await window.nimbus.copyText(path)
      if (feedback === request) feedback = { path, result: 'Copied' }
    } catch {
      if (feedback === request) feedback = { path, result: 'Copy failed' }
    }
  }

  $effect(() => {
    if (!feedback?.result) return
    const timer = setTimeout(() => feedback = undefined, 2400)
    return () => clearTimeout(timer)
  })

  function switchTo(agent: AgentId) {
    panel?.hidePopover()
    onswitch(agent)
  }

  function selectThread(threadId: string) {
    panel?.hidePopover()
    onselectthread?.(threadId)
  }

  function returnToParent() {
    panel?.hidePopover()
    onreturn?.()
  }

  function openSubagentThread(id: string) {
    panel?.hidePopover()
    onopensubagentthread?.(id)
  }
</script>

<div id="blackboard" class="ui-popover blackboard" popover="auto" role="dialog" aria-label="Thread overview"
  bind:this={panel} onbeforetoggle={toggled}>
  <header>
    <h2>Overview</h2>
    <button type="button" class="icon" aria-label="Close overview" popovertarget="blackboard" popovertargetaction="hide"
      {@attach node => { node.toggleAttribute('autofocus', true) }}><X size={16} /></button>
  </header>

  <section aria-label="Agents">
    <h3>Agents <small>{participants.length}</small></h3>
    <div>
      {#each participantRows as row (row.agent)}
        <div class={['participant', { current: row.isCurrent }]}>
          <AgentIcon agent={row.agent} size={19} />
          <div class="meta">
            <div class="line">
              <strong>{agents[row.agent].name}</strong>
              {#if row.role === 'cold-read'}<span class="ui-badge" data-tone="accent">{contextModes['cold-read'].label}</span>{/if}
            </div>
            <small class="stats">
              <span class={['status', { running: row.busy }]}>
                {#if row.busy}<LoaderCircle size={13} class="spin" />{/if}
                {row.status}
              </span>
              {#if row.usage?.cost}
                <span> · {row.usage.cost.amount.toLocaleString(undefined, { maximumSignificantDigits: 4 })} {row.usage.cost.currency}</span>
              {/if}
              {#if row.usage && row.usage.size > 0}
                <span> · {Math.round((row.usage.used / row.usage.size) * 100)}% context</span>
              {/if}
            </small>
          </div>
          {#if row.isCurrent}
            <span class="active-tag">Current</span>
          {:else}
            <button type="button" class="ui-button" disabled={thread.busy}
              title={thread.busy ? 'Wait for the current turn to finish' : `Switch to ${agents[row.agent].name}`}
              onclick={() => switchTo(row.agent)}>Switch</button>
          {/if}
        </div>
      {/each}
    </div>
  </section>

  {#if subagents.length}
    <section aria-label="Subagents">
      <h3>Subagents <small>{activeSubCount > 0 ? `${activeSubCount} active / ` : ''}{subagents.length}</small></h3>
      <div class="stack">
        {#each subagents as sub (sub.id)}
          {const active = $derived(isSubagentActive(sub))}
          <div class="subagent-row">
            <AgentIcon agent={sub.agent} size={17} />
            <div class="meta">
              <div class="line">
                <strong class="truncate" title={sub.title || sub.task}>{sub.title || sub.task}</strong>
                {#if sub.mode === 'read-only'}<span class="ui-badge">Read-only</span>{/if}
                {#if sub.origin === 'native'}<span class="ui-badge">Native</span>{/if}
              </div>
              <small class="stats">
                <span class={['status', {
                  running: sub.status === 'starting' || sub.status === 'running',
                  waiting: sub.status === 'waiting',
                  ready: sub.status === 'completed',
                  problem: sub.status === 'failed'
                }]}>
                  {#if sub.status === 'starting' || sub.status === 'running'}<LoaderCircle size={12} class="spin" />{/if}
                  {subagentStatusLabel(sub.status)}
                </span>
                <span> · {agents[sub.agent].name}</span>
                {#if sub.worktree}
                  <span class="wt-inline" title={sub.worktree.branch + '\n' + sub.worktree.path}>
                    · <GitBranch size={11} /><code>{sub.worktree.branch}</code>
                  </span>
                {/if}
                {#if sub.usage?.cost}
                  <span> · {sub.usage.cost.amount.toLocaleString(undefined, { maximumSignificantDigits: 4 })} {sub.usage.cost.currency}</span>
                {/if}
                {#if sub.usage && sub.usage.size > 0}
                  <span> · {Math.round((sub.usage.used / sub.usage.size) * 100)}% context</span>
                {/if}
              </small>
            </div>
            <div class="row-actions">
              {#if active && sub.canCancel !== false && onstopsubagent}
                <button type="button" class="ui-button" onclick={() => onstopsubagent(sub.id)}>Stop</button>
              {/if}
              {#if sub.promotedThreadId && onselectthread}
                <button type="button" class="ui-button" onclick={() => selectThread(sub.promotedThreadId!)}>
                  Open thread<ArrowUpRight size={13} />
                </button>
              {:else if sub.origin !== 'native' && onopensubagentthread}
                <button type="button" class="ui-button" disabled={active}
                  title={active ? 'Wait for this subagent to finish' : 'Open as its own thread'}
                  onclick={() => openSubagentThread(sub.id)}>
                  Open as thread
                </button>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    </section>
  {/if}

  {#if hasRelated}
    <section aria-label="Related threads">
      <h3>Related threads</h3>
      <div class="stack">
        {#if parent}
          {const parentState = $derived(threadState(parent))}
          {const parentStatus = $derived(threadStatusLabel(parent))}
          <div class="related-item">
            <button type="button" class="thread-link" disabled={!onselectthread}
              onclick={() => selectThread(parent.id)}>
              <span class={['state-dot', parentState]} aria-hidden="true"></span>
              {#if parent.terminal}<Terminal size={15} />{:else}<AgentIcon agent={parent.agent} size={15} />{/if}
              <span class="meta">
                <span class="line">
                  <strong class="truncate">{parent.title}</strong>
                  <span class="ui-badge">Parent</span>
                  {#if parent.archived}<span class="ui-badge">Archived</span>{/if}
                </span>
                {#if parentStatus}
                  <small>{parentStatus}</small>
                {/if}
              </span>
            </button>
            {#if onreturn}
              <div class="return-row">
                {#if thread.handoff?.returnedAt}
                  <span class="ui-badge" data-tone="success"><Check size={13} />Returned</span>
                  <button type="button" class="ui-button" onclick={returnToParent}>Return again…</button>
                {:else}
                  <button type="button" class="ui-button return-action" onclick={returnToParent}>
                    <CornerUpLeft size={14} />Return to parent…
                  </button>
                {/if}
              </div>
            {/if}
          </div>
        {:else if thread.handoff}
          <div class="related-deleted">
            <span class="ui-badge">Parent</span>
            <span class="truncate">“{thread.handoff.parentTitle}” (deleted)</span>
          </div>
        {/if}

        {#if children.length}
          <ul class="related-list">
            {#each children as child (child.id)}
              {const childState = $derived(threadState(child))}
              {const childStatus = $derived(threadStatusLabel(child))}
              <li>
                <button type="button" class="thread-link" disabled={!onselectthread}
                  onclick={() => selectThread(child.id)}>
                  <span class={['state-dot', childState]} aria-hidden="true"></span>
                  {#if child.terminal}<Terminal size={15} />{:else}<AgentIcon agent={child.agent} size={15} />{/if}
                  <span class="meta">
                    <span class="line">
                      <strong class="truncate">{child.title}</strong>
                      {#if child.handoff?.returnedAt}<span class="ui-badge" data-tone="success">Returned</span>{/if}
                    </span>
                    <small class="stats">
                      <span>{child.terminal ? 'Claude Code terminal' : agents[child.agent].name}</span>
                      {#if childStatus}<span> · {childStatus}</span>{/if}
                      {#if child.worktree}<span> · {child.worktree.branch}</span>{/if}
                    </small>
                  </span>
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    </section>
  {/if}

  {#if touchedFiles.length}
    <section aria-label="Files">
      <h3>Files <small>{touchedFiles.length}</small></h3>
      <ul class="files">
        {#each touchedFiles as file (file)}
          <li>
            <button type="button" aria-label="Copy path: {file}" title="Copy path" onclick={() => copyPath(file)}>
              <FileCode size={15} />
              <code>{#each file.split(/(?<=[/\\])/) as part, i (i)}{part}<wbr />{/each}</code>
              <Copy size={15} />
            </button>
            <span role="status" class={{ failed: feedback?.result === 'Copy failed' }}>
              {#if feedback?.path === file && feedback.result}{feedback.result}{/if}
            </span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if plans.length}
    <section aria-label="Plan">
      <h3>Plan</h3>
      <div class="plans">
        {#each plans as msg (msg.id)}
          {#if msg.plan?.type === 'items'}
            <ul class="plan-items">
              {#each msg.plan.entries as entry, idx (idx)}
                <li class={{ done: entry.status === 'completed' }}>
                  <span class="dot">{#if entry.status === 'completed'}<Check size={12} />{/if}</span>
                  <span>{entry.content}</span>
                </li>
              {/each}
            </ul>
          {:else if msg.plan}
            <p class="plan-text">{msg.plan.content}</p>
          {/if}
        {/each}
      </div>
    </section>
  {/if}

  {#if negativeSpace.length}
    <section aria-label="What went wrong">
      <h3>What went wrong <small>{negativeSpace.length}</small></h3>
      <ul class="neg-list">
        {#each negativeSpace as item (item.id)}
          <li>
            <span class="ui-badge" data-tone={item.kind === 'Error' ? 'danger' : 'warning'}>{item.kind}</span>
            <span>{item.text}</span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>

<style>
  .blackboard {
    position: fixed;
    inset: 108px 18px auto auto;
    width: min(410px, 100vw - 36px);
    max-height: calc(100dvh - 126px);
    margin: 0;
    padding: 0 var(--space-4) var(--space-1);
    overflow-y: auto;
    overscroll-behavior: contain;
    font-size: var(--text-sm);
    line-height: 1.45;
    overflow-wrap: anywhere;
    transition: opacity var(--fast);
  }
  @starting-style { .blackboard:popover-open { opacity: 0; } }
  @media (max-height: 720px) {
    .blackboard { inset: 96px 18px auto auto; max-height: calc(100dvh - 112px); }
  }
  header, h3, .participant, .subagent-row, .line, .stats, .status, .files li, .files button, .row-actions, .return-row, .related-deleted, .wt-inline {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  header { justify-content: space-between; padding: var(--space-3) 0; }
  h2 { font-size: var(--text-heading); font-weight: 610; letter-spacing: -.02em; }
  section { padding: var(--space-3) 0; border-top: 1px solid var(--edge); }
  h3 { margin: 0 0 var(--space-2); font-size: var(--text-body); font-weight: 580; }
  small { font-size: var(--text-sm); font-weight: 400; color: var(--muted); font-variant-numeric: tabular-nums; }
  .stack { display: grid; gap: var(--space-2); }
  .participant, .subagent-row {
    padding: var(--space-2);
    gap: var(--space-3);
    border-radius: var(--radius-md);
  }
  .subagent-row {
    flex-wrap: wrap;
    align-items: flex-start;
    background: var(--panel);
    border: 1px solid var(--line);
  }
  .subagent-row > :global(span) { margin-top: 2px; }
  .participant.current { background: var(--selected); }
  .meta { flex: 1; min-width: 0; }
  .line, .stats { flex-wrap: wrap; }
  .line strong { font-size: var(--text-body); font-weight: 580; }
  .stats, .status, .wt-inline { gap: var(--space-1); }
  .stats { margin-top: 2px; }
  .wt-inline code { flex: none; font-size: 12px; color: var(--text); }
  .status.running, .active-tag { color: var(--accent); }
  .status.waiting { color: var(--warning); }
  .status.ready { color: var(--success); }
  .status.problem { color: var(--danger); }
  .active-tag { font-weight: 550; padding-inline: var(--space-2); }
  .row-actions { flex-wrap: wrap; gap: var(--space-1); margin-left: auto; }
  .row-actions .ui-button { min-height: 28px; padding: 2px 8px; }
  .related-item { display: grid; gap: var(--space-1); }
  .related-list { gap: var(--space-1); }
  .thread-link {
    width: 100%;
    padding: 6px var(--space-2);
    gap: var(--space-2);
    border-radius: var(--radius-md);
    text-align: left;
    color: var(--text);
  }
  .thread-link:hover:enabled, .thread-link:focus-visible { background: var(--hover); }
  .thread-link:disabled { cursor: default; }
  .related-deleted { padding: 4px var(--space-2); color: var(--muted); }
  .return-row { padding: 0 var(--space-2); justify-content: flex-end; }
  .return-action { color: var(--accent); }
  .state-dot {
    width: 7px;
    height: 7px;
    flex: none;
    border-radius: 50%;
    background: var(--edge-strong);
  }
  .state-dot.working { background: var(--accent); }
  .state-dot.waiting { background: var(--warning); }
  .state-dot.ready { background: var(--success); }
  .state-dot.problem { background: var(--danger); }
  ul, .plans { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--space-2); }
  .files, .files li { gap: 0; }
  .files button {
    min-width: 0;
    flex: 1;
    padding: 6px var(--space-2);
    text-align: left;
    border-radius: var(--radius-sm);
    color: var(--muted);
  }
  .files button:hover, .files button:focus-visible { color: var(--accent); background: var(--hover); }
  code { flex: 1; color: var(--text); white-space: pre-wrap; }
  .files span { color: var(--success); }
  .files span.failed { color: var(--danger); }
  .files span:not(:empty) { margin-left: var(--space-2); }
  .plan-items li, .neg-list li {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
  }
  .done { color: var(--muted); }
  .dot {
    width: 15px;
    height: 15px;
    margin-top: 2px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: 50%;
    border: 1px solid var(--edge-strong);
  }
  .done .dot { color: var(--success); border-color: currentColor; }
  .plan-text { white-space: pre-wrap; }
  .neg-list .ui-badge { flex: none; }
</style>
