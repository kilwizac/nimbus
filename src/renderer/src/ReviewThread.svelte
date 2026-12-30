<script lang="ts">
  import type { ReviewThread } from '../../shared/bridge'
  import CommentEditor from './CommentEditor.svelte'
  import Markdown from './Markdown.svelte'
  import { placeOf } from './shipping'

  let { thread, busy, onreply, onresolve, onsend }: {
    thread: ReviewThread
    busy: boolean
    onreply: (text: string) => Promise<boolean>
    onresolve: () => void
    onsend: () => void
  } = $props()

  let replying = $state(false)
</script>

<div class="thread" role="group" aria-label={'Comment on ' + placeOf(thread)}>
  <button class="place truncate" title="Open on GitHub" onclick={() => window.nimbus.openPage(thread.url).catch(() => {})}>{placeOf(thread)}</button>
  {#if thread.outdated}<small>The code has changed since.</small>{/if}
  {#if thread.code.length}<pre>{#each thread.code as line, i (i)}<span class={{ added: line[0] === '+', removed: line[0] === '-' }}>{line}</span>{/each}</pre>{/if}
  {#each thread.comments as comment (comment.id)}
    <div class="comment">
      <strong>{comment.author}</strong>
      <Markdown text={comment.text} />
    </div>
  {/each}
  {#if replying}
    <CommentEditor label={'Reply on ' + placeOf(thread)} placeholder="Write a reply…" action="Reply" oncancel={() => replying = false}
      onsave={async text => { if (await onreply(text)) replying = false }} />
  {:else}
    <div class="actions">
      <button class="act" disabled={busy} onclick={onsend}>Send to agent</button>
      <button class="act plain" disabled={busy} onclick={() => replying = true}>Reply</button>
      <button class="act plain" disabled={busy} onclick={onresolve}>{thread.resolved ? 'Reopen' : 'Resolve'}</button>
    </div>
  {/if}
</div>

<style>
  .thread { margin-top: 8px; padding: 10px 12px; background: #1a1d22; border: 1px solid var(--line); border-radius: 10px; }
  .place { display: block; max-width: 100%; font: 12px 'Cascadia Code', Consolas, monospace; color: #cfd6e3; text-align: left; }
  .place:hover { text-decoration: underline; }
  small { font-size: 12px; color: var(--muted); }
  pre { margin: 6px 0 0; padding: 5px 9px; font: 11.5px/1.55 'Cascadia Code', Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; color: #d9dce3; background: #111318; border-radius: 7px; user-select: text; }
  pre span { display: block; }
  .added { color: #a0edc0; }
  .removed { color: #ffb4ba; }
  .comment { max-height: 300px; margin-top: 8px; overflow-y: auto; user-select: text; scrollbar-width: thin; }
  .comment :global(.markdown) { font-size: 13px; line-height: 1.5; }
  strong { font-size: 12px; font-weight: 550; color: var(--muted); }
  .thread :global(.note) { max-width: none; margin: 8px 0 0; }
</style>
