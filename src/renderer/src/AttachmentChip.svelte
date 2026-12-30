<script lang="ts">
  import type { Snippet } from 'svelte'
  import { X } from '@lucide/svelte'

  let { name, detail, title, image, icon, onopen, onremove, openLabel = 'Preview ' + name, removeLabel = 'Remove ' + name }: {
    name: string
    detail?: string
    title?: string
    image?: string
    icon?: Snippet
    onopen?: () => void
    onremove?: () => void
    openLabel?: string
    removeLabel?: string
  } = $props()
</script>

{#snippet content()}
  {#if image}<img src={image} alt={name} draggable="false" />{:else}{@render icon?.()}{/if}
  <span class="truncate">{name}</span>
  {#if detail}<small class="truncate" title={detail}>{detail}</small>{/if}
{/snippet}

<div class="chip" title={title ?? name}>
  {#if onopen}
    <button type="button" class={['open', { picture: image }]} aria-label={openLabel} onclick={onopen}>{@render content()}</button>
  {:else}
    <div class="open">{@render content()}</div>
  {/if}
  {#if onremove}
    <button type="button" class="remove" title={removeLabel} aria-label={removeLabel} onclick={onremove}><X size={14} /></button>
  {/if}
</div>

<style>
  .chip {
    display: flex;
    max-width: min(100%, 268px);
    height: 26px;
    overflow: hidden;
    font-size: var(--text-sm);
    line-height: 16px;
    background: var(--raised);
    border: 1px solid var(--edge);
    border-radius: 999px;
    transition: background-color var(--fast), border-color var(--fast);
  }
  .chip:hover, .chip:focus-within { background: var(--selected); border-color: var(--edge-strong); }
  .open { display: flex; align-items: center; gap: 6px; min-width: 0; padding: 0 10px; border-radius: inherit; }
  .open:not(:only-child) { padding-right: 2px; }
  .open > :global(svg) { color: var(--muted); }
  .open > :global(svg.spin) { color: var(--accent); }
  .picture { padding-left: 0; }
  img { width: 30px; height: 100%; object-fit: cover; }
  .truncate { min-width: 0; }
  small { flex: none; max-width: 12ch; font-size: inherit; color: var(--muted); font-variant-numeric: tabular-nums; }
  .remove {
    flex: none;
    justify-content: center;
    width: 24px;
    border-radius: inherit;
    color: var(--muted);
  }
  .remove:hover { color: var(--text); background: var(--pressed); }
</style>
