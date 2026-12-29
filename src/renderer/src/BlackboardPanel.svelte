<script lang="ts">
  import { Check, CircleAlert, FileCode, LoaderCircle } from '@lucide/svelte'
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
    return { agent, isCurrent, role, status, busy, closed, usage }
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
    onopen?.(event.newState === 'open')
  }

  function switchTo(agent: AgentId) {
    panel?.hidePopover()
    onswitch(agent)
  }
</script>

<div id="blackboard" class="blackboard" popover="auto" role="dialog" aria-label="Blackboard"
  bind:this={panel} onbeforetoggle={toggled}>
  <header>
    <h2>Blackboard</h2>
    <span class="count">{participants.length} agents</span>
  </header>

  <section aria-label="Participants">
    <h3>Participants</h3>
    <div class="list">
      {#each participantRows as row (row.agent)}
        <div class="participant">
          <AgentIcon agent={row.agent} size={15} />
          <div class="meta">
            <div class="line">
              <strong>{agents[row.agent].name}</strong>
              <span class={['role', { cold: row.role === 'cold-read' }]}>
                {row.role === 'cold-read' ? contextModes['cold-read'].label : 'Driver'}
              </span>
            </div>
            <small class="stats">
              <span class={['status', { running: row.busy, ended: row.closed }]}>
                {#if row.busy}<LoaderCircle size={11} class="spin" />{/if}
                {row.status}
              </span>
              {#if row.usage?.cost}
                <span> · {row.usage.cost.amount.toLocaleString(undefined, { maximumSignificantDigits: 4 })} {row.usage.cost.currency}</span>
              {/if}
              {#if row.usage && row.usage.size > 0}
                <span> · {Math.round((row.usage.used / row.usage.size) * 100)}% ctx</span>
              {/if}
            </small>
          </div>
          {#if row.isCurrent}
            <span class="active-tag">Active</span>
          {:else}
            <button type="button" class="switch-btn" disabled={thread.busy}
              title={thread.busy ? 'Wait for the current turn to finish' : `Switch to ${agents[row.agent].name}`}
              onclick={() => switchTo(row.agent)}>Switch to</button>
          {/if}
        </div>
      {/each}
    </div>
  </section>

  <section aria-label="Touched files">
    <h3>Touched files <small>{touchedFiles.length}</small></h3>
    {#if touchedFiles.length}
      <ul class="files">
        {#each touchedFiles as file (file)}
          <li title={file}><FileCode size={12} /><span class="truncate">{file}</span></li>
        {/each}
      </ul>
    {:else}
      <p class="empty">No files touched yet.</p>
    {/if}
  </section>

  <section aria-label="Plan and decisions">
    <h3>Plan / decisions</h3>
    {#if plans.length}
      <div class="plans">
        {#each plans as msg (msg.id)}
          {#if msg.plan?.type === 'items'}
            <ul class="plan-items">
              {#each msg.plan.entries as entry, idx (idx)}
                <li class={{ done: entry.status === 'completed' }}>
                  <span class="dot">{#if entry.status === 'completed'}<Check size={11} />{/if}</span>
                  <span>{entry.content}</span>
                </li>
              {/each}
            </ul>
          {:else if msg.plan}
            <p class="plan-text">{msg.plan.content}</p>
          {/if}
        {/each}
      </div>
    {:else}
      <p class="empty">No plan recorded yet.</p>
    {/if}
  </section>

  <section aria-label="What went wrong">
    <h3>What went wrong <small>{negativeSpace.length}</small></h3>
    {#if negativeSpace.length}
      <ul class="neg-list">
        {#each negativeSpace as item (item.id)}
          <li>
            <CircleAlert size={12} />
            <span class={['kind', item.kind.toLowerCase()]}>{item.kind}</span>
            <span class="truncate" title={item.text}>{item.text}</span>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="empty">No errors or failed steps.</p>
    {/if}
  </section>
</div>

<style>
  .blackboard {
    position: fixed;
    inset: 108px 18px auto auto;
    width: 360px;
    max-width: calc(100vw - 36px);
    max-height: calc(100dvh - 126px);
    margin: 0;
    padding: 14px 18px 10px;
    overflow-y: auto;
    scrollbar-width: thin;
    overscroll-behavior: contain;
    color: var(--text);
    background: #1b1d22;
    border: 1px solid var(--edge);
    border-radius: 16px;
    box-shadow: 0 12px 32px #00000059;
    font-size: 13px;
    line-height: 18px;
    transition: opacity 120ms;
  }
  @starting-style { .blackboard:popover-open { opacity: 0; } }
  @media (max-height: 720px) {
    .blackboard { inset: 96px 18px auto auto; max-height: calc(100dvh - 112px); }
  }
  header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    padding-bottom: 10px;
  }
  h2 {
    font: 400 22px/28px 'Newsreader Variable', Georgia, serif;
    letter-spacing: -.04em;
    color: #f0efed;
  }
  .count { font-size: 12px; color: var(--muted); }
  section { padding: 10px 0; border-top: 1px solid var(--line); }
  h3 {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin: 0 0 8px;
    font-size: 11.5px;
    font-weight: 550;
    color: var(--muted);
    letter-spacing: .01em;
  }
  h3 small { font-size: 11px; font-weight: 450; color: var(--muted); }
  .list { display: flex; flex-direction: column; gap: 7px; }
  .participant {
    display: flex;
    align-items: center;
    gap: 9px;
    padding: 7px 9px;
    border-radius: 9px;
    background: #16181d;
    border: 1px solid var(--line);
  }
  .meta { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .line { display: flex; align-items: center; gap: 6px; }
  .line strong { font-size: 12.5px; font-weight: 550; }
  .role {
    font-size: 10px;
    line-height: 15px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--surface);
    border: 1px solid var(--edge);
    color: var(--muted);
  }
  .role.cold { color: #b7caff; border-color: #394868; background: #1e2638; }
  .stats {
    display: flex;
    align-items: center;
    gap: 3px;
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .status { display: inline-flex; align-items: center; gap: 3px; }
  .status.running { color: var(--accent); }
  .status.ended { opacity: .7; }
  .active-tag { font-size: 11px; color: #7fd1a5; font-weight: 500; flex: none; }
  .switch-btn {
    flex: none;
    font-size: 11.5px;
    font-weight: 520;
    padding: 4px 8px;
    border-radius: 6px;
    background: var(--surface);
    border: 1px solid var(--edge);
    color: var(--accent);
  }
  .switch-btn:hover:enabled { background: #262f42; border-color: var(--accent); }
  .switch-btn:disabled { opacity: .45; cursor: default; }

  ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
  .files li {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 11.5px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: #c3c8cf;
  }
  .files li :global(svg) { color: var(--muted); }
  .plan-items li {
    display: flex;
    align-items: flex-start;
    gap: 7px;
    font-size: 12px;
    color: #d6dae0;
  }
  .plan-items li.done { color: var(--muted); }
  .dot {
    width: 14px;
    height: 14px;
    margin-top: 2px;
    flex: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 50%;
    border: 1px solid var(--edge);
    color: #7fd1a5;
  }
  .plan-text { font-size: 12px; color: #c3c8cf; line-height: 1.45; }
  .neg-list li {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: #d6dae0;
  }
  .neg-list li :global(svg) { color: #f6c676; flex: none; }
  .kind {
    flex: none;
    font-size: 10px;
    font-weight: 550;
    line-height: 15px;
    padding: 0 5px;
    border-radius: 999px;
    color: #f6c676;
    background: #2a2318;
    border: 1px solid #5b4929;
  }
  .kind.error { color: #ffacac; background: #2a1d20; border-color: #5b373c; }
  .empty { font-size: 12px; color: var(--muted); }
</style>
