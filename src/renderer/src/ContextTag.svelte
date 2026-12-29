<script lang="ts">
  import { Check, ChevronDown } from '@lucide/svelte'
  import type { AgentId, ContextMode } from '../../shared/bridge'
  import AgentIcon from './AgentIcon.svelte'
  import { agents, contextModes } from './workspace'

  let { agent, mode, onmode }: {
    agent: AgentId
    mode: ContextMode
    onmode: (mode: ContextMode) => void
  } = $props()

  let menu = $state<HTMLDivElement>()
  let open = $state(false)
  const modes = Object.keys(contextModes) as ContextMode[]

  function key(event: KeyboardEvent & { currentTarget: HTMLButtonElement }) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const next = event.key === 'ArrowDown' ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling
    if (next instanceof HTMLButtonElement) next.focus()
  }

  function choose(next: ContextMode) {
    menu?.hidePopover()
    onmode(next)
  }
</script>

<button type="button" class="tag" popovertarget="context-modes" aria-expanded={open}>
  <AgentIcon {agent} size={12} />
  <span>{agents[agent].name} will see: <b>{contextModes[mode].label}</b></span>
  <ChevronDown size={12} />
</button>
<div id="context-modes" class="modes" popover="auto" role="group" aria-label="What {agents[agent].name} will see"
  bind:this={menu} ontoggle={event => open = event.newState === 'open'}>
  {#each modes as id (id)}
    {const item = $derived(contextModes[id])}
    <!-- Popovers focus the element with this attribute as they open. Svelte's own autofocus only runs on mount. -->
    <button type="button" {@attach node => { node.toggleAttribute('autofocus', mode === id) }} aria-pressed={mode === id} aria-label={item.label} aria-describedby={'context-' + id}
      onkeydown={key} onclick={() => choose(id)}>
      <span>
        <strong>{item.label}{#if item.readOnly}<em>Read-only</em>{/if}</strong>
        <small id={'context-' + id}>{item.about}</small>
      </span>
      <Check size={14} />
    </button>
  {/each}
</div>

<style>
  .tag {
    anchor-name: --context;
    gap: 6px;
    height: 24px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: 12px;
    white-space: nowrap;
    color: var(--muted);
    background: #ffffff0e;
    border: 1px solid var(--edge);
  }
  .tag > :global(svg) { margin-inline: -2.5px; }
  .tag:hover, .tag[aria-expanded="true"] { background: #ffffff18; border-color: #50545d; }
  .tag[aria-expanded="true"] > :global(svg) { transform: rotate(180deg); }
  b { font-weight: 500; color: var(--text); }
  .modes {
    inset: auto;
    position-anchor: --context;
    position-area: top span-right;
    position-try-fallbacks: flip-block;
    width: 372px;
    max-width: calc(100% - 16px);
    margin: 6px 0;
    padding: 4px;
    color: var(--text);
    background: linear-gradient(110deg, #20262a, #202226 50%, #282326);
    border: 1px solid var(--edge);
    border-radius: 10px;
    box-shadow: 0 8px 24px #0005;
    transition: opacity 120ms;
  }
  @starting-style { .modes { opacity: 0; } }
  .modes button { width: 100%; gap: 16px; justify-content: space-between; padding: 7px 8px; border-radius: 6px; text-align: left; }
  .modes button + button { margin-top: 1px; }
  .modes button:hover { background: #ffffff14; }
  .modes [aria-pressed="true"] { background: #373e43; }
  .modes button > :global(svg) { color: #a4e2dc; visibility: hidden; }
  .modes [aria-pressed="true"] > :global(svg) { visibility: visible; }
  strong { display: flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 500; line-height: 19px; }
  small { display: block; font-size: 12px; line-height: 17px; color: #b4b9c1; }
  em { padding: 0 6px; border-radius: 999px; font-size: 11px; font-style: normal; line-height: 16px; color: #c7d6ff; background: #293653; }
</style>
