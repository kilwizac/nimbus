<script lang="ts">
  import type { AgentId } from '../../shared/bridge'
  import { agentWindows, enterPanel, keepPanel, leavePanel, panel, planName, shownAgents, tightest } from './usage.svelte'

  let { models }: { models: Partial<Record<AgentId, string>> } = $props()

  let bars = $derived(shownAgents().map(id => ({ id, left: tightest(agentWindows(id, models[id]))?.left })))
  let summary = $derived(bars.map(({ id, left }) =>
    planName(id) + (left === undefined ? ': no reading' : ' ' + left + '% left')).join(' · '))
</script>

<button aria-label="Usage" title={panel.open ? undefined : 'Usage · ' + summary} popovertarget="usage"
  onpointerenter={enterPanel} onpointerleave={leavePanel} onclick={keepPanel}>
  {#each bars as { id, left } (id)}
    <span class={['bar', { unknown: left === undefined, low: left !== undefined && left <= 20, reached: left === 0 }]}
      style:--agent="var(--{id})">
      {#if left}<span style:width="{left}%"></span>{/if}
    </span>
  {/each}
</button>

<style>
  button {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    flex: none;
    gap: 4px;
    width: 40px;
    height: 40px;
    margin-top: auto;
    border-radius: var(--radius-lg);
  }
  button:hover { background: var(--hover); }
  :global(body:has(#usage:popover-open)) button { background: var(--selected); }
  .bar { display: flex; width: 22px; height: 5px; border-radius: 3px; background: color-mix(in srgb, var(--agent) 28%, var(--raised)); overflow: clip; }
  .bar span { min-width: 3px; border-radius: inherit; background: var(--agent); }
  .unknown { background: var(--edge); }
  /* The fill keeps the agent's color, so the track carries the warning. */
  .low { background: color-mix(in srgb, var(--danger) 45%, var(--diff-remove)); }
  .reached { background: var(--danger); }
</style>
