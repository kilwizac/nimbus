<script lang="ts">
  import { CornerDownRight, LoaderCircle, Pencil, X } from '@lucide/svelte'
  import type { Thread } from './workspace'

  let { thread, onsteer, onedit, onremove, onresume }: {
    thread: Thread
    onsteer: (id: string) => void
    onedit: (id: string) => void
    onremove: (id: string) => void
    onresume: () => void
  } = $props()
</script>

<div class="queue" role="group" aria-label="Queued messages">
  {#if thread.queuePaused && !thread.closed}
    <div class="paused">
      <span role="status">Queue paused</span>
      <button disabled={thread.busy || thread.configuring} onclick={onresume}>Resume</button>
    </div>
  {/if}
  {#each thread.queue as item (item.id)}
    <div class="row">
      <CornerDownRight size={14} />
      <span class="truncate" title={item.text}>{item.text || item.attachments?.map(file => file.name).join(', ')}</span>
      {#if item.text && item.attachments?.length}
        <small>{item.attachments.length} attached</small>
      {/if}
      {#if item.steering}
        <LoaderCircle class="spin" size={14} />
      {:else}
        {#if thread.busy && !thread.stopping && thread.steerable}
          <button title="Add to the running turn" onclick={() => onsteer(item.id)}>Send now</button>
        {/if}
        {#if !thread.closed}
          <button class="icon" aria-label="Edit queued message" title="Edit" onclick={() => onedit(item.id)}><Pencil size={13} /></button>
        {/if}
        <button class="icon" aria-label="Remove queued message" title="Remove" onclick={() => onremove(item.id)}><X size={14} /></button>
      {/if}
    </div>
  {/each}
</div>

<style>
  .queue { flex: none; max-height: 132px; overflow-y: auto; scrollbar-width: thin; padding: 0 16px 8px; font-size: 13px; }
  .row, .paused { display: flex; align-items: center; gap: 8px; min-height: 28px; }
  .row > :global(svg) { color: var(--muted); }
  .row .truncate { flex: 1; min-width: 0; }
  .paused { justify-content: space-between; color: var(--muted); }
  small { flex: none; font-size: 12px; color: var(--muted); }
  button { flex: none; color: var(--accent); font-size: 12px; padding: 3px 7px; border-radius: 6px; }
  button:hover:enabled { background: #ffffff0f; }
  button:disabled { opacity: .5; cursor: default; }
  .icon { width: 24px; height: 24px; padding: 0; color: var(--muted); }
</style>
