<script lang="ts">
  import { Check, CircleAlert, LoaderCircle, Terminal } from '@lucide/svelte'
  import { agents, threadParticipants, threadState, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'

  let { thread }: { thread: Thread } = $props()
  let state = $derived(threadState(thread))
  let participants = $derived(thread.terminal ? [] : threadParticipants(thread))
  let reply = $derived(thread.messages.findLast(m => m.type === 'text' || m.type === 'error'))
  let tool = $derived(thread.messages.findLast(m => m.type === 'tool' || m.type === 'user'))
  let activity = $derived(thread.reviews?.length ? 'Waiting for your response' :
    thread.stopping ? 'Stopping…' :
    tool?.type === 'tool' && tool.tool?.status !== 'completed' ? tool.text : 'Working…')
</script>

<div class="preview" role="status">
  <div class="author">
    {#if thread.terminal}
      <Terminal size={15} /> Claude Code terminal
    {:else if participants.length > 1}
      {const from = $derived(participants[0])}
      {const to = $derived(participants[participants.length - 1])}
      <AgentIcon agent={from} size={14} />
      <span class="pair truncate">{agents[from].name} → {agents[to].name}</span>
      <AgentIcon agent={to} size={14} />
    {:else}
      <AgentIcon agent={thread.agent} size={15} /> {agents[thread.agent].name}
    {/if}
    <span class="label">Preview</span>
  </div>
  {#if thread.handoff}
    <div class="lineage truncate" title="Handed off from “{thread.handoff.parentTitle}”">
      Handed off from “{thread.handoff.parentTitle}”
    </div>
  {/if}
  {#if thread.terminal}
    <p>Terminal output stays in the terminal.</p>
  {:else}
    <p>{reply?.text || (thread.busy ? 'Waiting for a reply…' : 'No reply yet.')}</p>
  {/if}
  <div class={['activity', state]}>
    {#if state === 'waiting'}
      {#if thread.terminal}
        <CircleAlert size={14} /> Terminal needs attention
      {:else}
        <CircleAlert size={14} /><span class="truncate">{activity}</span>
      {/if}
    {:else if state === 'stopping' || state === 'working'}
      <LoaderCircle size={14} class="spin" /><span class="truncate">{activity}</span>
    {:else if state === 'problem'}
      <CircleAlert size={14} /> {thread.outcome === 'incomplete' ? 'Stopped early' : 'Error'}
    {:else if state === 'ready'}
      <Check size={14} /> Finished
    {:else if state === 'ended'}
      <CircleAlert size={14} /> Session ended
    {:else if thread.terminal}
      <Terminal size={14} /> Terminal open
    {:else if reply?.type === 'error' || thread.outcome === 'failed' || thread.outcome === 'unsent'}
      <CircleAlert size={14} /> Error
    {:else}
      <Check size={14} /> Idle
    {/if}
  </div>
</div>
<div class="instructions">
  <kbd class="keycap">↑</kbd><kbd class="keycap">↓</kbd> Preview
  <span>Release</span> <kbd class="keycap">Space</kbd> to hide
</div>

<style>
  .preview {
    width: 278px;
    display: flex;
    flex: none;
    flex-direction: column;
    gap: 9px;
    margin: 13px 0 16px;
    padding-top: 14px;
    border-top: 1px solid var(--edge);
    letter-spacing: -.01em;
  }
  .author, .activity, .instructions { display: flex; align-items: center; gap: 7px; font-size: var(--text-sm); }
  .author { font-weight: 550; height: 18px; }
  .pair { min-width: 0; }
  .author .label, .instructions span { margin-left: auto; color: var(--muted); font-weight: 450; }
  .lineage { font-size: var(--text-sm); line-height: 15px; color: var(--muted); margin-top: -4px; }
  p {
    height: 63px;
    line-height: 21px;
    color: var(--text);
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 3;
    line-clamp: 3;
    overflow-wrap: anywhere;
  }
  .activity { height: 17px; color: var(--muted); }
  .working, .stopping { color: var(--accent); }
  .waiting { color: var(--warning); }
  .problem { color: var(--danger); }
  .ready { color: var(--success); }
  .instructions {
    flex: none;
    width: 100%;
    height: 46px;
    padding-inline: 17px;
    gap: 5px;
    border-top: 1px solid var(--line);
    background: var(--surface);
    color: var(--muted);
  }
  @media (max-height: 720px) {
    p { height: 42px; -webkit-line-clamp: 2; line-clamp: 2; }
    .preview { margin: 8px 0; padding-top: 8px; }
  }
</style>
