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
        <button type="button" class="delete" onclick={() => remove(comment.id)}>Delete</button>
      </div>
    </div>
  {/if}
{:else}
  {const finding = $derived(note.finding)}
  <div class="note finding" role="group" aria-label={'Finding: ' + finding.title}>
    {#if label}<small>{label}</small>{/if}
    <p class="title">
      <AgentIcon agent={thread.codeReview!.agent} size={16} />
      <span class="ui-badge" data-tone={finding.severity === 'high' ? 'danger' : finding.severity === 'medium' ? 'warning' : 'accent'}>{finding.severity}</span>
      <strong>{finding.title}</strong>
    </p>
    {#if finding.detail}<p class="detail">{finding.detail}</p>{/if}
    <div class="actions">
      <button type="button" onclick={() => dismissFinding(thread, finding.id)}>Dismiss</button>
      <button type="button" class="add" onclick={() => commentOn(thread, finding)}>Add to message</button>
    </div>
  </div>
{/if}

<style>
  .note { max-width: 640px; margin: 8px 12px; padding: 10px 12px 8px; font-size: var(--text-body); line-height: 1.5; background: var(--surface); border: 1px solid var(--edge); border-left: 3px solid var(--accent); border-radius: var(--radius-md); }
  .finding { border-left: 1px solid var(--edge); }
  p { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; }
  small { font-size: var(--text-sm); color: var(--muted); overflow-wrap: anywhere; }
  strong { font-weight: 600; }
  .title { display: flex; align-items: center; gap: var(--space-2); }
  .ui-badge { text-transform: capitalize; }
  .detail { margin-top: 5px; color: var(--muted); }
  .actions { display: flex; align-items: center; justify-content: flex-end; gap: 4px; margin-top: 6px; }
  .actions small { margin-right: auto; }
  button { height: 28px; padding: 0 9px; border-radius: var(--radius-sm); font-size: var(--text-sm); color: var(--muted); }
  button:hover { color: var(--text); background: var(--hover); }
  .add { color: var(--accent); font-weight: 550; }
  .delete { color: var(--danger); }
  .delete:hover { color: var(--danger); background: var(--diff-remove); }
</style>
