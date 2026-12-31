<script lang="ts">
  import { Check, CircleAlert, GitBranch, LoaderCircle, Terminal } from '@lucide/svelte'
  import { activeSubagents, agents, subagentStep, threadParticipants, threadState, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'

  let { thread, parent }: {
    thread: Thread
    parent?: Thread
  } = $props()

  let state = $derived(threadState(thread))
  let participants = $derived(thread.terminal ? [] : threadParticipants(thread))
  let parentTitle = $derived(parent?.title ?? thread.handoff?.parentTitle)
  let activeSubs = $derived(activeSubagents(thread))
  let waitingSubs = $derived(activeSubs.filter(s => s.status === 'waiting').length)
  let reply = $derived(thread.messages.findLast(m => m.type === 'text' || m.type === 'error'))
  let tool = $derived(thread.messages.findLast(m => m.type === 'tool' || m.type === 'user'))
  let activity = $derived.by(() => {
    if (thread.reviews?.length) return 'Waiting for your response'
    if (thread.stopping) return 'Stopping…'
    if (tool?.type === 'tool' && tool.tool?.status !== 'completed') return tool.text
    if (activeSubs.length > 1) return `${activeSubs.length} subagents running`
    if (activeSubs.length === 1) {
      const sub = activeSubs[0]
      const step = subagentStep(sub).text
      return step ? `${sub.title}: ${step}` : `Running ${sub.title}`
    }
    return 'Working…'
  })
</script>

<div class="preview" role="status">
  <div class="author">
    {#if thread.terminal}
      <Terminal size={15} /> Claude Code terminal
    {:else if participants.length > 1}
      <span class="participants" title={participants.map(a => agents[a].name).join(' → ')}>
        {#each participants as agent, idx (agent)}
          {#if idx > 0}<span class="arrow" aria-hidden="true">→</span>{/if}
          <span class="participant">
            <AgentIcon {agent} size={13} />
            <span class="truncate">{agents[agent].name}</span>
          </span>
        {/each}
      </span>
    {:else}
      <AgentIcon agent={thread.agent} size={15} /> {agents[thread.agent].name}
    {/if}
    <span class="label">Preview</span>
  </div>
  {#if parentTitle}
    <div class="lineage truncate" title="Handed off from “{parentTitle}”">
      Handed off from “{parentTitle}”
    </div>
  {/if}
  {#if thread.worktree}
    <div class="meta-row">
      <span class="wt-chip truncate" title={thread.worktree.branch + '\n' + thread.worktree.path}>
        <GitBranch size={12} />
        <code class="truncate">{thread.worktree.branch}</code>
      </span>
    </div>
  {/if}
  {#if activeSubs.length > 0}
    <div class={['subagents-line', { waiting: waitingSubs > 0 }]}>
      {#if waitingSubs > 0}
        <CircleAlert size={12} />
      {:else}
        <LoaderCircle size={12} class="spin" />
      {/if}
      <span class="truncate">
        {activeSubs.length} active {activeSubs.length === 1 ? 'subagent' : 'subagents'}{#if waitingSubs > 0} · {waitingSubs} waiting{/if}{#if activeSubs.length === 1} · {activeSubs[0].title}{/if}
      </span>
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
  .author, .activity, .instructions, .subagents-line, .meta-row { display: flex; align-items: center; gap: 7px; font-size: var(--text-sm); }
  .author { font-weight: 550; min-height: 18px; }
  .participants {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
    flex: 1;
    overflow: hidden;
  }
  .participant {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
    flex: 0 1 auto;
  }
  .arrow { color: var(--muted); flex: none; font-weight: 400; }
  .author .label, .instructions span { margin-left: auto; flex: none; color: var(--muted); font-weight: 450; }
  .lineage { font-size: var(--text-sm); line-height: 15px; color: var(--muted); margin-top: -4px; }
  .meta-row { margin-top: -4px; }
  .wt-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: 100%;
    padding: 1px 7px;
    border-radius: var(--radius-sm);
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--accent);
    font-size: 12px;
    line-height: 17px;
  }
  .wt-chip code { color: var(--text); font-size: inherit; }
  .subagents-line {
    margin-top: -4px;
    gap: 5px;
    line-height: 15px;
    color: var(--accent);
    font-variant-numeric: tabular-nums;
  }
  .subagents-line.waiting { color: var(--warning); }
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
