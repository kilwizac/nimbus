<script lang="ts">
  import AgentIcon from './AgentIcon.svelte'
  import { place, type Note } from './changes'
  import CommentEditor from './CommentEditor.svelte'
  import { commentOn, dismissFinding } from './review'
  import { agents, type Thread } from './workspace'

  let { note, thread, where }: {
    note: Note
    thread: Thread
    // Says where it belongs when it isn't shown at its line.
    where?: 'line' | 'file'
  } = $props()

  let editing = $state(false)
  let anchor = $derived(note.comment ?? note.finding)
  let label = $derived(where === 'file' ? place(anchor) : where && anchor.line ? 'Line ' + anchor.line : '')

  function remove(id: string) {
    thread.comments = thread.comments?.filter(comment => comment.id !== id)
  }
</script>

{#if note.comment}
  {const comment = $derived(note.comment)}
  {#if editing}
    <CommentEditor label={'Comment on ' + place(comment)} text={comment.text} action="Save"
      onsave={text => { comment.text = text; editing = false }} oncancel={() => editing = false} />
  {:else}
    <div class="note" role="group" aria-label="Your comment">
      {#if label}<small>{label}</small>{/if}
      <p>{comment.text}</p>
      <div class="actions">
        {#if comment.agent}<small>From {agents[comment.agent].name}</small>{/if}
        <button type="button" onclick={() => editing = true}>Edit</button>
        <button type="button" onclick={() => remove(comment.id)}>Delete</button>
      </div>
    </div>
  {/if}
{:else}
  {const finding = $derived(note.finding)}
  <div class="note" role="group" aria-label={'Finding: ' + finding.title}>
    {#if label}<small>{label}</small>{/if}
    <p class="title">
      <AgentIcon agent={thread.codeReview!.agent} size={13} />
      <span class={['severity', finding.severity]}>{finding.severity}</span>
      <strong>{finding.title}</strong>
    </p>
    {#if finding.detail}<p class="detail">{finding.detail}</p>{/if}
    <div class="actions">
      <button type="button" onclick={() => dismissFinding(thread, finding.id)}>Dismiss</button>
      <button type="button" onclick={() => commentOn(thread, finding)}>Add to message</button>
    </div>
  </div>
{/if}

<style>
  .note { max-width: 640px; margin: 6px 12px 8px; padding: 9px 12px 7px; font-size: 13px; line-height: 1.5; background: #1f222a; border: 1px solid var(--edge); border-radius: 10px; }
  p { font-size: 13px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
  small { font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }
  strong { font-weight: 550; }
  .title :global(svg) { vertical-align: -2px; }
  .detail { margin-top: 3px; color: #c3c8cf; }
  .severity { margin-inline: 3px 5px; font-size: 12px; text-transform: capitalize; color: var(--muted); }
  .severity.high { color: #ffacac; }
  .severity.medium { color: #f6c676; }
  .actions { display: flex; align-items: center; justify-content: flex-end; gap: 4px; margin-top: 4px; }
  .actions small { margin-right: auto; }
  button { height: 24px; padding: 0 8px; border-radius: 6px; font-size: 12px; color: var(--muted); }
  button:hover { color: var(--text); background: #ffffff12; }
</style>
