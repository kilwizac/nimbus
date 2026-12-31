<script lang="ts">
  import { ArrowUpRight } from '@lucide/svelte'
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
  <button class="place" title="Open on GitHub" onclick={() => window.nimbus.openPage(thread.url).catch(() => {})}>{placeOf(thread)}<ArrowUpRight size={14} /></button>
  {#if thread.outdated}<small>The code has changed since.</small>{/if}
  {#if thread.code.length}<pre class="ui-diff">{#each thread.code as line, i (i)}<span class={{ added: line[0] === '+', removed: line[0] === '-' }}>{line}</span>{/each}</pre>{/if}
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
      <button class="ui-button" disabled={busy} onclick={onsend}>Send to agent</button>
      <button class="ui-button plain" disabled={busy} onclick={() => replying = true}>Reply</button>
      <button class="ui-button plain" disabled={busy} onclick={onresolve}>{thread.resolved ? 'Reopen' : 'Resolve'}</button>
    </div>
  {/if}
</div>

<style>
  .thread { margin-block: var(--space-3); padding-left: var(--space-3); border-left: 2px solid var(--edge); }
  .place { max-width: 100%; min-height: 24px; gap: var(--space-1); font: var(--text-sm)/1.4 var(--font-mono); color: var(--accent); text-align: left; overflow-wrap: anywhere; }
  .place:hover { text-decoration: underline; }
  small { font-size: var(--text-sm); color: var(--warning); }
  pre { --diff-pad: var(--space-2); margin-top: var(--space-1); padding-block: var(--space-1); border-radius: var(--radius-sm); }
  .comment { max-height: 300px; margin-top: var(--space-2); overflow-y: auto; user-select: text; overflow-wrap: anywhere; }
  .comment :global(.markdown) { font-size: var(--text-sm); line-height: 1.5; }
  strong { font-weight: 600; }
  .thread :global(.note) { max-width: none; margin: 8px 0 0; }
</style>
