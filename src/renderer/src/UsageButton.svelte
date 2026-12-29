<script lang="ts">
  import { meteredAgents, type MeteredAgent } from '../../shared/bridge'
  import { agents } from './workspace'
  import { agentWindows, tightest } from './usage.svelte'

  let { models }: { models: Partial<Record<MeteredAgent, string>> } = $props()

  let bars = $derived(meteredAgents.map(id => ({ id, left: tightest(agentWindows(id, models[id]))?.left })))
  let summary = $derived(bars.map(({ id, left }) =>
    agents[id].name + (left === undefined ? ': no reading' : ' ' + left + '% left')).join(' · '))
</script>

<button aria-label="Usage" title="Usage · {summary}" popovertarget="usage">
  {#each bars as { id, left } (id)}
    <span class={['bar', { unknown: left === undefined, low: left !== undefined && left <= 20, reached: left === 0 }]}>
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
    border-radius: 12px;
  }
  button:hover { background: var(--hover); }
  :global(body:has(#usage:popover-open)) button { background: #2b3344; }
  .bar { display: flex; width: 22px; height: 5px; border-radius: 3px; background: #5a5f6a; overflow: clip; }
  .bar span { min-width: 5px; border-radius: 3px; background: var(--text); }
  .unknown { background: #34373f; }
  .low { background: #7d5c54; }
  .low span { background: #ffb8a5; }
  .reached { background: #8a5a5e; }
</style>
