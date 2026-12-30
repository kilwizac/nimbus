<script lang="ts">
  import { Check, Copy, FileCode, LoaderCircle, X } from '@lucide/svelte'
  import type { AgentId } from '../../shared/bridge'
  import { agents, contextModes, threadParticipants, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'

  let {
    thread,
    onswitch,
    onopen
  }: {
    thread: Thread
    onswitch: (agent: AgentId) => void
    onopen?: (open: boolean) => void
  } = $props()

  let panel = $state<HTMLDivElement>()
  let feedback = $state.raw<{ path: string; result?: 'Copied' | 'Copy failed' }>()
  let participants = $derived(threadParticipants(thread))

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

  let touchedFiles = $derived.by(() => {
    const seen = new Set<string>()
    for (const m of thread.messages) {
      if (m.type !== 'tool' || !m.tool?.locations) continue
      for (const loc of m.tool.locations) {
        if (loc.path) seen.add(loc.path)
      }
    }
    return [...seen]
  })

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
    if (!items.length && (thread.outcome === 'incomplete' || thread.outcome === 'failed')) {
      items.push({
        id: 'outcome',
        kind: thread.outcome === 'incomplete' ? 'Stopped' : 'Error',
        text: thread.outcome === 'incomplete' ? 'Last turn stopped early.' : 'Last turn failed.'
      })
    }
    return items
  })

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
  header, h3, .participant, .line, .stats, .status, .files li, .files button {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  header { justify-content: space-between; padding: var(--space-3) 0; }
  h2 { font-size: var(--text-heading); font-weight: 610; letter-spacing: -.02em; }
  section { padding: var(--space-3) 0; border-top: 1px solid var(--edge); }
  h3 { margin: 0 0 var(--space-2); font-size: var(--text-body); font-weight: 580; }
  small { font-size: var(--text-sm); font-weight: 400; color: var(--muted); font-variant-numeric: tabular-nums; }
  .participant {
    padding: var(--space-2);
    gap: var(--space-3);
    border-radius: var(--radius-md);
  }
  .participant.current { background: var(--selected); }
  .meta { flex: 1; min-width: 0; }
  .line, .stats { flex-wrap: wrap; }
  .line strong { font-size: var(--text-body); font-weight: 580; }
  .stats, .status { gap: var(--space-1); }
  .stats { margin-top: 2px; }
  .status.running, .active-tag { color: var(--accent); }
  .active-tag { font-weight: 550; padding-inline: var(--space-2); }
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
