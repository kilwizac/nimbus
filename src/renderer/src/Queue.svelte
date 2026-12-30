<script lang="ts">
  import { ChevronRight, LoaderCircle, Paperclip, Pencil, X } from '@lucide/svelte'
  import Dialog from './Dialog.svelte'
  import type { Thread } from './workspace'

  let { thread, onsteer, onedit, onremove, onresume }: {
    thread: Thread
    onsteer: (id: string) => void
    onedit: (id: string) => void
    onremove: (id: string) => void
    onresume: () => void
  } = $props()

  let opened = $state<string>()
  let preview = $derived(thread.queue?.find(item => item.id === opened))

  $effect(() => {
    if (!preview) opened = undefined
  })
</script>

<div class="queue" role="group" aria-label="Queued messages">
  {#if thread.queuePaused && !thread.closed}
    <div class="paused">
      <span class="ui-badge" data-tone="warning" role="status">Queue paused</span>
      <button class="action" disabled={thread.busy || thread.configuring} onclick={onresume}>Resume</button>
    </div>
  {/if}
  {#each thread.queue as item, index (item.id)}
    <div class="row">
      <button type="button" class="inspect" aria-haspopup="dialog" aria-label="Preview queued message {index + 1}"
        aria-describedby={'queued-' + item.id} title="Preview queued message" onclick={() => opened = item.id}>
        <ChevronRight size={16} />
        <span class="truncate" id={'queued-' + item.id}>{item.text || item.attachments?.map(file => file.name).join(', ')}</span>
        {#if item.attachments?.length}
          <small><Paperclip size={13} />{item.attachments.length}</small>
        {/if}
      </button>
      {#if item.steering}
        <LoaderCircle class="spin" size={14} />
      {:else}
        {#if thread.busy && !thread.stopping && thread.steerable}
          <button class="action" title="Add to the running turn" onclick={() => onsteer(item.id)}>Send now</button>
        {/if}
        {#if !thread.closed}
          <button class="icon" aria-label="Edit queued message" title="Edit" onclick={() => onedit(item.id)}><Pencil size={15} /></button>
        {/if}
        <button class="icon" aria-label="Remove queued message" title="Remove" onclick={() => onremove(item.id)}><X size={16} /></button>
      {/if}
    </div>
  {/each}
</div>

{#if preview}
  <div role="presentation" onkeydown={event => event.stopPropagation()}>
    <Dialog title="Queued message" onclose={() => opened = undefined} --dialog-width="640px">
      {#if preview.attachments?.length}
        <ul aria-label="Attachments">
          {#each preview.attachments as file (file.id)}
            <li><Paperclip size={15} />{file.name}</li>
          {/each}
        </ul>
      {/if}
      {#if preview.text}<p>{preview.text}</p>{/if}
    </Dialog>
  </div>
{/if}

<style>
  .queue {
    flex: none;
    max-height: 154px;
    margin: 0 var(--space-2) var(--space-2);
    overflow-y: auto;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
  }
  .row, .paused { display: flex; align-items: center; gap: var(--space-1); min-height: 38px; padding: 3px 5px; }
  .row + .row, .paused + .row { border-top: 1px solid var(--line); }
  .paused { justify-content: space-between; padding-inline: var(--space-3); }
  .inspect, .action { min-height: 30px; gap: var(--space-2); padding-inline: var(--space-2); border-radius: var(--radius-md); }
  .inspect { flex: 1; min-width: 0; text-align: left; }
  .inspect > :global(svg), small { color: var(--muted); }
  .inspect:hover > :global(svg) { color: var(--accent); }
  small { display: flex; align-items: center; gap: var(--space-1); margin-left: auto; font-size: var(--text-sm); }
  .action { flex: none; color: var(--accent); font-size: var(--text-sm); font-weight: 500; }
  .action:hover:enabled, .inspect:hover { background: var(--hover); }
  .action:disabled { opacity: .5; }
  ul, p { margin: 0; padding: 0; user-select: text; overflow-wrap: anywhere; line-height: 1.6; }
  li { display: flex; align-items: baseline; gap: var(--space-2); color: var(--muted); }
  ul + p { margin-top: var(--space-3); padding-top: var(--space-3); border-top: 1px solid var(--line); }
  p { white-space: pre-wrap; font-size: var(--thread-size, 16px); }
</style>
