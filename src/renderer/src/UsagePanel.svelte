<script lang="ts">
  import { RefreshCw } from '@lucide/svelte'
  import { agentIds, type AgentId, type LimitWindow, type Usage, type Workspace } from '../../shared/bridge'
  import type { Thread } from './workspace'
  import { preferences } from './preferences.svelte'
  import AgentIcon from './AgentIcon.svelte'
  import {
    clock, clockTime, enterPanel, leavePanel, left, panelToggled, planName, poolsInUse, readAll, readings, shownAgents, untilReset, type Reading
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
    if (!times.length) return loading ? 'Reading limits…' : 'No limits to show'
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

{#snippet meter(item: LimitWindow, stale: boolean)}
  {const value = $derived(left(item))}
  {const reset = $derived(untilReset(item.resetsAt))}
  <div class={['meter', { stale, low: value !== undefined && value <= 20, reached: value === 0 }]} role="meter"
    aria-label={item.label} aria-valuemin="0" aria-valuemax="100" aria-valuenow={value ?? 0}
    aria-valuetext={value === undefined ? 'No reading' : value + '% left' + (reset ? ', resets in ' + reset : '')}>
    <span class="window">{item.label}</span>
    <span class="track">{#if value !== undefined}<span style:width="{value}%"></span>{/if}</span>
    <span class="left">{value === undefined ? '–' : value + '%'}</span>
    <span class="reset">{reset ?? '–'}</span>
  </div>
{/snippet}

{#snippet sessionCost({ amount, currency }: NonNullable<Usage['cost']>)}
  {amount.toLocaleString(undefined, { maximumSignificantDigits: 6 })} {currency} estimated in this session.
{/snippet}

<div id="usage" class={['usage', { floating }]} popover="auto" role="dialog" tabindex="-1" aria-label="Usage"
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
          {#if stale && reading.limits && reading.readAt}<small>As of {clockTime(reading.readAt)}</small>{/if}
        </h3>
        {#if reading.limits}
          {#each reading.limits.pools as pool, i (i)}
            {#if pool.name}
              <h4>{pool.name}{' '}{#if inUse.includes(pool)}<span>In use</span>{/if}</h4>
            {/if}
            {#each pool.windows as item (item.label)}{@render meter(item, stale)}{/each}
          {/each}
        {:else if reading.loading}
          <p role="status">Reading limits…</p>
        {/if}
        {#if message && (reading.limits || !reading.loading)}
          <div class="note">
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
    color: var(--text);
    background: #1c1f26;
    border: 1px solid var(--edge);
    border-radius: 16px;
    box-shadow: 0 12px 32px #00000059;
    font-size: 13px;
    line-height: 18px;
    transition: opacity 120ms;
  }
  @starting-style { .usage:popover-open { opacity: 0; } }
  .floating { left: 12px; }
  header, h3, h4, .meter, .note, footer { display: flex; align-items: center; }
  header { align-items: flex-end; gap: 12px; padding-bottom: 12px; }
  h2 { flex: 1; font: 400 23px/31px 'Newsreader Variable', Georgia, serif; letter-spacing: -.04em; color: #f0efed; }
  h3, h4 { margin: 0; font-weight: 550; }
  header span { padding-bottom: 5px; font-size: 12px; line-height: 16px; color: var(--muted); }
  section { padding: 10px 0 12px; border-top: 1px solid var(--line); }
  h3 { gap: 10px; height: 30px; font-size: 14px; }
  small { margin-left: auto; font-size: 12px; font-weight: 400; color: var(--muted); }
  h4 { gap: 8px; height: 24px; margin-top: 6px; font-size: 12px; }
  h4 span { font-weight: 400; color: var(--accent); }
  .meter { gap: 12px; height: 26px; font-variant-numeric: tabular-nums; }
  .window { width: 48px; flex: none; color: #c3c8cf; white-space: nowrap; }
  .track { display: flex; flex: 1; height: 4px; border-radius: 2px; background: #32353b; overflow: clip; }
  .track span { min-width: 4px; border-radius: 2px; background: var(--agent); }
  .stale .track span { opacity: .5; }
  .left, .reset { flex: none; text-align: right; white-space: nowrap; }
  .left { width: 40px; }
  .reset { width: 56px; color: var(--muted); }
  .meter .left { font-weight: 550; }
  .low .left { color: #ffb8a5; }
  .low .track span { background: #ffb8a5; }
  .reached .left { color: #ffb8b8; }
  .reached .track span { background: #ffb8b8; }
  .note { align-items: flex-start; gap: 12px; padding: 4px 0; }
  .note span { flex: 1; }
  .note, p { color: var(--muted); }
  p { padding: 4px 0; }
  .note button { flex: none; color: var(--accent); }
  .note button:hover:enabled { text-decoration: underline; }
  button:disabled { cursor: default; opacity: .6; }
  footer { height: 44px; border-top: 1px solid var(--line); font-size: 12px; color: var(--muted); }
  footer .icon { margin: 0 -8px 0 auto; }
</style>
