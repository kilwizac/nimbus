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
  {#if detail}<small>{detail}</small>{/if}
{/snippet}

<div class={['chip', { removable: onremove }]} {title}>
  {#if onopen}
    <button type="button" class={['open', { picture: image }]} aria-label={openLabel} onclick={onopen}>{@render content()}</button>
  {:else}
    <div class="open">{@render content()}</div>
  {/if}
  {#if onremove}
    <button type="button" class="remove" aria-label={removeLabel} onclick={onremove}><X size={12} /></button>
  {/if}
</div>

<style>
  /* Matches the tag that says what a joining agent will see. */
  .chip {
    position: relative;
    max-width: 240px;
    height: 24px;
    overflow: hidden;
    font-size: 12px;
    line-height: 16px;
    background: #ffffff0e;
    border: 1px solid var(--edge);
    border-radius: 999px;
    transition: background 120ms, border-color 120ms;
  }
  .chip:hover { background: #ffffff18; border-color: #50545d; }
  .open { display: flex; align-items: center; gap: 6px; width: 100%; height: 100%; padding: 0 9px 0 8px; border-radius: 999px; }
  .open > :global(svg) { color: var(--muted); }
  .open > :global(svg.spin) { color: var(--accent); }
  .picture { padding-left: 0; }
  img { width: 30px; height: 100%; object-fit: cover; }
  .truncate { min-width: 0; }
  small { flex: none; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  /* Shown over the end of the text, so the chip keeps its width. */
  .remove {
    position: absolute;
    top: 0;
    right: 0;
    justify-content: center;
    width: 24px;
    height: 100%;
    color: var(--muted);
    opacity: 0;
  }
  .remove:hover { color: var(--text); }
  .chip:hover .remove, .remove:focus-visible { opacity: 1; }
  .removable:hover .open, .removable:has(.remove:focus-visible) .open { mask-image: linear-gradient(to left, transparent 20px, #000 38px); }
</style>
