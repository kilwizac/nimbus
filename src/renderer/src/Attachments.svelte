<script lang="ts">
  import { Check, CircleDot, CircleX, ClipboardList, Copy, FileDiff, Globe, MessageSquareText, SquareTerminal } from '@lucide/svelte'
  import type { Attachment } from '../../shared/bridge'
  import { describe, diffLines, shorten } from './attachments'
  import AttachmentChip from './AttachmentChip.svelte'
  import Dialog from './Dialog.svelte'

  let { items, sent = false, onremove, oninline }: {
    items: Attachment[]
    sent?: boolean
    onremove?: (id: string) => void
    oninline?: (id: string) => void
  } = $props()

  const icons = { text: ClipboardList, diff: FileDiff, output: SquareTerminal, link: Globe, comments: MessageSquareText, issue: CircleDot, checks: CircleX, feedback: MessageSquareText }
  let opened = $state<{ id: string; copy?: 'Copying…' | 'Copied' | 'Copy failed' }>()
  let preview = $derived(items.find(item => item.id === opened?.id))

  async function copyText() {
    const current = opened
    if (!current || !preview || preview.kind === 'image' || current.copy === 'Copying…') return
    current.copy = 'Copying…'
    try {
      await window.nimbus.copyText(preview.text)
      current.copy = 'Copied'
    } catch {
      current.copy = 'Copy failed'
    }
  }

  $effect(() => {
    const current = opened
    if (!current?.copy || current.copy === 'Copying…') return
    const timeout = setTimeout(() => current.copy = undefined, 2500)
    return () => clearTimeout(timeout)
  })

  const source = (item: Attachment & { kind: 'image' }) => 'data:' + item.mimeType + ';base64,' + item.data
</script>

{#each items as item (item.id)}
  {#if item.kind === 'image' && sent}
    <button type="button" class="picture" aria-label={'Preview ' + item.name} title={item.name} onclick={() => opened = { id: item.id }}>
      <img src={source(item)} alt={item.name} draggable="false" />
    </button>
  {:else}
    {const Icon = $derived(item.kind === 'image' ? undefined : icons[item.kind])}
    <AttachmentChip name={item.name} detail={item.kind === 'image' ? undefined : describe(item, true)}
      image={item.kind === 'image' ? source(item) : undefined} onopen={() => opened = { id: item.id }}
      onremove={onremove && (() => onremove(item.id))}>
      {#snippet icon()}<Icon size={14} />{/snippet}
    </AttachmentChip>
  {/if}
{/each}

{#if preview}
  <!-- Keys pressed in the preview shouldn't reach the app, where Esc stops the agent. -->
  <div role="presentation" class="preview" onkeydown={event => event.stopPropagation()}>
    <Dialog title={shorten(preview.name)} onclose={() => opened = undefined} --dialog-width="720px">
      {#if preview.kind === 'image'}
        <img src={source(preview)} alt={preview.name} />
      {:else}
        <div class="about">
          <span class="truncate" title={preview.url}>{preview.url ?? describe(preview)}</span>
          {#if oninline && preview.kind === 'text'}
            <button type="button" class="ui-button" onclick={() => {
              const id = preview.id
              opened = undefined
              oninline(id)
            }}>Put in message</button>
          {/if}
          <button type="button" class={['ui-button', 'copy', { copied: opened?.copy === 'Copied', failed: opened?.copy === 'Copy failed' }]}
            aria-label="Copy text" aria-disabled={opened?.copy === 'Copying…'} onclick={copyText}>
            {#if opened?.copy === 'Copied'}<Check size={15} />{:else}<Copy size={15} />{/if}
            <span role="status">{opened?.copy ?? 'Copy text'}</span>
          </button>
        </div>
        {#if preview.kind === 'diff'}
          <pre>{#each diffLines(preview.text).runs as run (run)}<span class={run.type}>{run.text}</span>{/each}</pre>
        {:else}
          <pre>{preview.text}</pre>
        {/if}
      {/if}
    </Dialog>
  </div>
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
  pre {
    margin: 0;
    padding: var(--space-3) var(--space-4);
    max-height: 60vh;
    overflow: auto;
    font: var(--text-sm)/1.6 var(--font-mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    tab-size: 2;
    background: var(--canvas);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    user-select: text;
  }
  pre span { display: block; margin-inline: calc(-1 * var(--space-4)); padding-inline: var(--space-4); }
  .header { color: var(--muted); }
  .added { background: var(--diff-add); color: var(--success); }
  .removed { background: var(--diff-remove); color: var(--danger); }
</style>
