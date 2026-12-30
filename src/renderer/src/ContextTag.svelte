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
  <AgentIcon {agent} size={15} />
  <span class="truncate">{agents[agent].name} will see: <b>{contextModes[mode].label}</b></span>
  <ChevronDown size={14} />
</button>
<div id="context-modes" class="ui-popover modes" popover="auto" role="group" aria-label="What {agents[agent].name} will see"
  bind:this={menu} ontoggle={event => open = event.newState === 'open'}>
  {#each modes as id (id)}
    {const item = $derived(contextModes[id])}
    <!-- Popovers focus the element with this attribute as they open. Svelte's own autofocus only runs on mount. -->
    <button type="button" {@attach node => { node.toggleAttribute('autofocus', mode === id) }} aria-pressed={mode === id} aria-label={item.label}
      aria-describedby={item.readOnly ? `read-only context-${id}` : `context-${id}`}
      onkeydown={key} onclick={() => choose(id)}>
      <span>
        <strong>{item.label}{#if item.readOnly}<span id="read-only" class="ui-badge" data-tone="accent">Read-only</span>{/if}</strong>
        <small id={'context-' + id}>{item.about}</small>
      </span>
      <Check size={17} />
    </button>
  {/each}
</div>

<style>
  .tag {
    anchor-name: --context;
    gap: 6px;
    min-height: 28px;
    max-width: 100%;
    padding: 0 var(--space-2);
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
    white-space: nowrap;
    color: var(--muted);
    background: var(--raised);
    border: 1px solid var(--edge);
  }
  .tag:hover, .tag[aria-expanded="true"] { background: var(--selected); border-color: var(--edge-strong); }
  .tag[aria-expanded="true"] > :global(svg) { transform: rotate(180deg); }
  b { font-weight: 550; color: var(--text); }
  .modes {
    inset: auto;
    position-anchor: --context;
    position-area: top span-right;
    position-try-fallbacks: flip-block;
    width: 396px;
    max-width: calc(100% - 16px);
    max-height: calc(100dvh - 24px);
    overflow-y: auto;
    margin: 6px 0;
    padding: var(--space-1);
    transition: opacity var(--fast);
  }
  @starting-style { .modes { opacity: 0; } }
  .modes button {
    width: 100%;
    gap: var(--space-3);
    justify-content: space-between;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    text-align: left;
  }
  .modes button:hover { background: var(--hover); }
  .modes button[aria-pressed="true"] { background: var(--selected); }
  .modes button > :global(svg) { color: var(--accent); visibility: hidden; }
  .modes [aria-pressed="true"] > :global(svg) { visibility: visible; }
  strong { display: flex; align-items: center; gap: var(--space-2); font-size: var(--text-body); font-weight: 580; line-height: 22px; }
  small { display: block; font-size: var(--text-sm); line-height: 1.45; color: var(--muted); }
</style>
