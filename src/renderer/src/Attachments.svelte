<script lang="ts">
  import { Check, CircleDot, CircleX, ClipboardList, Copy, FileDiff, Globe, MessageSquareText, SquareTerminal } from '@lucide/svelte'
  import type { Attachment } from '../../shared/bridge'
  import { describe, diffLines, shorten } from './attachments'
  import AttachmentChip from './AttachmentChip.svelte'
  import Dialog from './Dialog.svelte'
  import { createCopyState } from './ui.svelte'

  let { items, sent = false, onremove, oninline }: {
    items: Attachment[]
    sent?: boolean
    onremove?: (id: string) => void
    oninline?: (id: string) => void
  } = $props()

  const icons = { text: ClipboardList, diff: FileDiff, output: SquareTerminal, link: Globe, comments: MessageSquareText, issue: CircleDot, checks: CircleX, feedback: MessageSquareText }
  let opened = $state<string>()
  let preview = $derived(items.find(item => item.id === opened))
  const copy = createCopyState(2500)

  function openPreview(id?: string) {
    opened = id
    copy.reset()
  }

  const source = (item: Attachment & { kind: 'image' }) => 'data:' + item.mimeType + ';base64,' + item.data
</script>

{#each items as item (item.id)}
  {#if item.kind === 'image' && sent}
    <button type="button" class="picture" aria-label={'Preview ' + item.name} title={item.name} onclick={() => openPreview(item.id)}>
      <img src={source(item)} alt={item.name} draggable="false" />
    </button>
  {:else}
    {const Icon = $derived(item.kind === 'image' ? undefined : icons[item.kind])}
    <AttachmentChip name={item.name} detail={item.kind === 'image' ? undefined : describe(item, true)}
      image={item.kind === 'image' ? source(item) : undefined} onopen={() => openPreview(item.id)}
      onremove={onremove && (() => onremove(item.id))}>
      {#snippet icon()}<Icon size={14} />{/snippet}
    </AttachmentChip>
  {/if}
{/each}

{#if preview}
  <Dialog title={shorten(preview.name)} onclose={() => openPreview()} --dialog-width="720px">
    <div class="preview">
      {#if preview.kind === 'image'}
        <img src={source(preview)} alt={preview.name} />
      {:else}
        <div class="about">
          <span class="truncate" title={preview.url}>{preview.url ?? describe(preview)}</span>
          {#if oninline && preview.kind === 'text'}
            <button type="button" class="ui-button" onclick={() => {
              const id = preview.id
              openPreview()
              oninline(id)
            }}>Put in message</button>
          {/if}
          <button type="button" class={['ui-button', 'copy', { copied: copy.status === 'ok', failed: copy.status === 'failed' }]}
            aria-label="Copy text" aria-disabled={copy.status === 'copying'}
            onclick={() => copy.status !== 'copying' && copy.copy(preview.text)}>
            {#if copy.status === 'ok'}<Check size={15} />{:else}<Copy size={15} />{/if}
            <span role="status">{copy.status === 'copying' ? 'Copying…' : copy.status === 'ok' ? 'Copied' : copy.status === 'failed' ? 'Copy failed' : 'Copy text'}</span>
          </button>
        </div>
        {#if preview.kind === 'diff'}
          <pre class="ui-diff">{#each diffLines(preview.text).runs as run (run)}<span class={run.type}>{run.text}</span>{/each}</pre>
        {:else}
          <pre class="ui-diff">{preview.text}</pre>
        {/if}
      {/if}
    </div>
  </Dialog>
{/if}

<style>
  .picture { overflow: hidden; max-width: 100%; border: 1px solid var(--line); border-radius: var(--radius-lg); }
  .picture:hover { border-color: var(--edge-strong); }
  .picture img { min-width: 40px; min-height: 40px; max-width: 100%; max-height: 140px; object-fit: contain; }
  .preview { overflow-wrap: anywhere; }
  .preview img { display: block; max-width: 100%; max-height: 70vh; margin: auto; border-radius: var(--radius-md); }
  .about { display: flex; align-items: center; gap: var(--space-2); margin: -8px 0 var(--space-3); font-size: var(--text-sm); color: var(--muted); }
  .about .truncate { flex: 1; user-select: text; }
  .about button { flex: none; }
  .copy { min-width: 124px; }
  .copied { color: var(--success); }
  .failed { color: var(--danger); }
  pre { --diff-pad: var(--space-4); padding-block: var(--space-3); max-height: 60vh; overflow: auto; border: 1px solid var(--line); }
</style>
