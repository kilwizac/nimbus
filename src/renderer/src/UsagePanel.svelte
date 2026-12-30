<script lang="ts">
  import { CircleAlert, CircleMinus, RefreshCw } from '@lucide/svelte'
  import { agentIds, type AgentId, type LimitWindow, type Usage, type Workspace } from '../../shared/bridge'
  import type { Thread } from './workspace'
  import { preferences } from './preferences.svelte'
  import AgentIcon from './AgentIcon.svelte'
  import {
    clock, clockTime, enterPanel, leavePanel, left, localReset, panelToggled, planName, poolsInUse, readAll, readings, shownAgents, untilReset, type Reading
  } from './usage.svelte'

  let { workspace, models, active, floating, onopen, onsetup, onsettings, onterminal }: {
    workspace: Workspace
    models: Partial<Record<AgentId, string>>
    active?: Thread
    floating: boolean
    onopen: (open: boolean) => void
    onsetup: (agent: AgentId) => void
    onsettings: () => void
    onterminal: () => void
  } = $props()

  let panel = $state<HTMLDivElement>()
  let loading = $derived(shownAgents().some(id => readings[id].loading))
  // Claude reports an estimated session cost on ACP chat turns.
  let cost = $derived(active?.agent === 'claude' && !active.terminal ? active.usage?.cost : undefined)
  let updated = $derived.by(() => {
    const times = shownAgents().flatMap(id => readings[id].issue ? [] : readings[id].readAt ?? [])
    if (!times.length) {
      if (loading) return 'Reading limits…'
      return shownAgents().some(id => readings[id].limits) ? 'Showing last known limits' : 'No limits to show'
    }
    const minutes = Math.floor((clock.now - Math.min(...times)) / 60_000)
    return minutes < 1 ? 'Updated just now' : 'Updated ' + minutes + ' min ago'
  })

  function toggled(event: ToggleEvent) {
    const open = event.newState === 'open'
    panelToggled(open)
    onopen(open)
    if (open) readAll(workspace, 60_000)
  }

  function leave(action: () => void) {
    panel?.hidePopover()
    action()
  }

  function note(id: AgentId, reading: Reading) {
    const name = planName(id)
    if (workspace.launchers[id].source !== 'installed') return { text: name + ' isn’t set up.', action: 'Set up' }
    switch (reading.issue) {
      case 'setup': return { text: 'Sign in to see your limits.', action: 'Set up' }
      case 'outdated': return { text: 'Update Antigravity to 1.5.22 or later to see limits.' }
      case 'unsupported': return { text: name + ' doesn’t report limits for this account.' }
      case 'failed': return { text: reading.limits ? 'Couldn’t refresh.' : 'Couldn’t read your limits.', action: 'Try again' }
    }
    const credits = reading.limits?.credits
    if (credits) return { text: credits.toLocaleString() + ' credits cover extra use.' }
  }
</script>

{#snippet meter(item: LimitWindow, stale: boolean, resetId: string)}
  {const value = $derived(left(item))}
  {const reset = $derived(untilReset(item.resetsAt))}
  {const exact = $derived(reset && item.resetsAt ? localReset(item.resetsAt) : undefined)}
  {const low = $derived(value !== undefined && value <= 20)}
  <div class={['row', { stale, low, reached: value === 0 }]}>
    <div class="meter" role="meter" aria-label={item.label} aria-valuemin="0" aria-valuemax="100" aria-valuenow={value ?? 0}
      aria-valuetext={value === undefined ? 'No reading' : value + '% left' + (reset ? ', resets in ' + reset : '')}>
      <span class={['window', { long: item.label.length > 8 }]}>{item.label}</span>
      <span class="track">{#if value}<span style:width="{value}%"></span>{/if}</span>
      <span class="left">
        {#if value === 0}<CircleMinus size={14} />{:else if low}<CircleAlert size={14} />{/if}
        {value === undefined ? '–' : value + '%'}
      </span>
    </div>
    {#if exact}
      <button class="reset" aria-label="{item.label} resets in {reset}" aria-describedby={resetId} style:anchor-name="--{resetId}"
        popovertarget={resetId} popovertargetaction="show" {@attach node => node.setAttribute('interestfor', resetId)}>
        {reset}
      </button>
      <span id={resetId} class="ui-popover" role="tooltip" popover="hint" style:position-anchor="--{resetId}">{exact}</span>
    {:else}
      <span class="reset">–</span>
    {/if}
  </div>
{/snippet}

{#snippet sessionCost({ amount, currency }: NonNullable<Usage['cost']>)}
  {amount.toLocaleString(undefined, { maximumSignificantDigits: 6 })} {currency} estimated in this session.
{/snippet}

<div id="usage" class={['usage', 'ui-popover', { floating }]} popover="auto" role="dialog" tabindex="-1" aria-label="Usage"
  bind:this={panel} onbeforetoggle={toggled} onpointerenter={enterPanel} onpointerleave={leavePanel}>
  <header>
    <h2>Usage</h2>
    <span class="left">Left</span>
    <span class="reset">Resets in</span>
  </header>

  {#each agentIds as id (id)}
    <section aria-label={planName(id)} style:--agent="var(--{id})">
      {#if id === 'claude' && !preferences.claudeLimits}
        <h3><AgentIcon agent="claude" />Claude<small>{cost ? 'Session cost' : 'Subscription'}</small></h3>
        <div class="note">
          {#if cost}
            <span>{@render sessionCost(cost)}</span>
          {:else if workspace.claudeTerminal}
            <span>Type /usage in Claude Code.</span>
            <button onclick={() => leave(onterminal)}>Open terminal</button>
          {:else}
            <span>Install Claude Code to use a subscription.</span>
            <button onclick={() => leave(() => onsetup('claude'))}>Set up</button>
          {/if}
        </div>
        {#if workspace.launchers.claude.source === 'installed'}
          <div class="note">
            <span>Nimbus can show your plan limits here.</span>
            <button onclick={() => leave(onsettings)}>Open settings</button>
          </div>
        {/if}
      {:else}
        {const reading = $derived(readings[id])}
        {const stale = $derived(reading.issue === 'failed')}
        {const message = $derived(note(id, reading))}
        {const inUse = $derived(models[id] ? poolsInUse(id, models[id]) : [])}
        <h3>
          <AgentIcon agent={id} />{planName(id)}
          {#if stale && reading.limits && reading.readAt}<small class="warning">As of {clockTime(reading.readAt)}</small>{/if}
        </h3>
        {#if reading.limits}
          {#each reading.limits.pools as pool, i (i)}
            {#if pool.name}
              <h4>{pool.name}{' '}{#if inUse.includes(pool)}<span class="ui-badge" data-tone="accent">In use</span>{/if}</h4>
            {/if}
            {#each pool.windows as item, j (item.label)}{@render meter(item, stale, `reset-${id}-${i}-${j}`)}{/each}
          {/each}
        {:else if reading.loading}
          <p role="status">Reading limits…</p>
        {/if}
        {#if message && (reading.limits || !reading.loading)}
          <div class={['note', { warning: stale }]}>
            <span>{message.text}</span>
            {#if message.action === 'Try again'}
              <button disabled={reading.loading} onclick={() => readAll(workspace)}>Try again</button>
            {:else if message.action}
              <button onclick={() => leave(() => onsetup(id))}>{message.action}</button>
            {/if}
          </div>
        {/if}
        {#if id === 'claude' && cost}<p>{@render sessionCost(cost)}</p>{/if}
      {/if}
    </section>
  {/each}

  <footer>
    <span role="status">{updated}</span>
    <button class="icon" aria-label="Refresh usage" title="Refresh" disabled={loading} onclick={() => readAll(workspace)}>
      <RefreshCw size={14} class={loading ? 'spin' : ''} />
    </button>
  </footer>
</div>

<style>
  .usage {
    position: fixed;
    inset: auto auto 12px 68px;
    width: 392px;
    max-height: calc(100dvh - 74px);
    margin: 0;
    padding: 14px 20px 6px;
    overflow-y: auto;
    scrollbar-width: thin;
    overscroll-behavior: contain;
    font-size: var(--text-sm);
    line-height: 1.45;
    transition: opacity var(--fast) var(--ease-out);
  }
  @starting-style { .usage:popover-open { opacity: 0; } }
  .floating { left: 12px; }
  header, h3, h4, .note, footer, .left { display: flex; align-items: center; }
  header { gap: var(--space-3); padding-bottom: var(--space-2); color: var(--muted); }
  h2 { flex: 1; font: 400 23px/32px var(--font-display); letter-spacing: -.032em; color: var(--display); }
  h3, h4 { margin: 0; font-weight: 600; }
  section { padding: 10px 0 var(--space-3); border-top: 1px solid var(--edge); }
  h3 { gap: var(--space-2); height: 30px; font-size: var(--text-body); }
  small { margin-left: auto; font-size: var(--text-sm); font-weight: 400; color: var(--muted); }
  h4 { gap: var(--space-2); min-height: 24px; margin-top: 6px; font-size: var(--text-sm); overflow-wrap: anywhere; }
  .ui-badge { flex: none; }
  .row, .meter {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    min-height: 28px;
    font-variant-numeric: tabular-nums;
  }
  .meter { flex: 1; }
  .window { width: 56px; flex: none; color: var(--muted); overflow-wrap: anywhere; }
  .usage:has(.long) .window { width: 96px; }
  .track { display: flex; flex: 1; height: 6px; border-radius: 3px; background: var(--edge); overflow: clip; }
  .track span { min-width: 3px; border-radius: inherit; background: var(--agent); }
  .stale .track span { opacity: .6; }
  .left, .reset { flex: none; white-space: nowrap; }
  .left { width: 52px; justify-content: flex-end; gap: var(--space-1); }
  .reset { width: 62px; color: var(--muted); text-align: right; }
  .meter .left { font-weight: 600; font-size: var(--text-body); }
  .low { --agent: var(--warning); }
  .reached { --agent: var(--danger); }
  .low .left { color: var(--agent); }
  .reached .track { background: repeating-linear-gradient(-45deg, var(--diff-remove) 0 3px, var(--edge) 3px 6px); }
  button.reset {
    height: 28px;
    justify-content: flex-end;
    text-decoration: underline dotted var(--edge-strong);
    text-underline-offset: 3px;
    interest-delay: 150ms 0s;
    border-radius: var(--radius-sm);
  }
  button.reset:is(:hover, :focus-visible) { color: var(--accent); outline-offset: 2px; }
  [role="tooltip"] {
    position: fixed;
    inset: auto;
    margin: 0 0 var(--space-1);
    right: anchor(right);
    bottom: anchor(top);
    pointer-events: none;
    font-variant-numeric: tabular-nums;
    background: var(--panel);
  }
  .note { align-items: flex-start; gap: var(--space-3); padding: var(--space-1) 0; }
  .note span { flex: 1; }
  .note, p { color: var(--muted); }
  .warning { color: var(--warning); }
  p { padding: var(--space-1) 0; }
  .note button { flex: none; color: var(--accent); }
  .note button:hover:enabled { text-decoration: underline; }
  button:disabled { cursor: default; opacity: .6; }
  footer { height: 44px; border-top: 1px solid var(--edge); color: var(--muted); }
  footer .icon { margin: 0 -8px 0 auto; }
</style>
