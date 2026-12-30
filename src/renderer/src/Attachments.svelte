<script lang="ts">
  import { CircleDot, CircleX, ClipboardList, FileDiff, Globe, MessageSquareText, SquareTerminal } from '@lucide/svelte'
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
  let opened = $state<string>()
  let preview = $derived(items.find(item => item.id === opened))

  const source = (item: Attachment & { kind: 'image' }) => 'data:' + item.mimeType + ';base64,' + item.data
</script>

{#each items as item (item.id)}
  {#if item.kind === 'image' && sent}
    <button type="button" class="picture" aria-label={'Preview ' + item.name} title={item.name} onclick={() => opened = item.id}>
      <img src={source(item)} alt={item.name} draggable="false" />
    </button>
  {:else}
    {const Icon = $derived(item.kind === 'image' ? undefined : icons[item.kind])}
    <AttachmentChip name={item.name} detail={item.kind === 'image' ? undefined : describe(item, true)}
      image={item.kind === 'image' ? source(item) : undefined} onopen={() => opened = item.id}
      onremove={onremove && (() => onremove(item.id))}>
      {#snippet icon()}<Icon size={12} />{/snippet}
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
            <button type="button" onclick={() => {
              const id = preview.id
              opened = undefined
              oninline(id)
            }}>Put in message</button>
          {/if}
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
  .picture { overflow: hidden; max-width: 100%; border: 1px solid var(--line); border-radius: 10px; }
  .picture:hover { border-color: #50545d; }
  .picture img { min-width: 40px; min-height: 40px; max-width: 100%; max-height: 140px; object-fit: contain; }
  .preview img { display: block; max-width: 100%; max-height: 70vh; margin: auto; border-radius: 8px; }
  .about { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; margin: -12px 0 12px; font-size: 13px; line-height: 18px; color: var(--muted); }
  .about .truncate { user-select: text; }
  .about button { flex: none; color: var(--accent); }
  .about button:hover { text-decoration: underline; }
  pre {
    margin: 0;
    padding: 10px 14px;
    font: 12px/1.6 'Cascadia Code', Consolas, monospace;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    tab-size: 2;
    color: #d9dce3;
    background: #111318;
    border-radius: 8px;
    user-select: text;
  }
  pre span { display: block; margin-inline: -14px; padding-inline: 14px; }
  .header { color: #7d838d; }
  .added { background: #21403380; color: #a0edc0; }
  .removed { background: #49293280; color: #ffb4ba; }
</style>
