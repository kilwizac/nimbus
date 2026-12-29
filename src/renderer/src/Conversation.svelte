<script lang="ts">
  import { Check, ChevronDown, CircleAlert, GitBranch, LoaderCircle, Terminal } from '@lucide/svelte'
  import type { AgentId } from '../../shared/bridge'
  import AgentIcon from './AgentIcon.svelte'
  import Markdown from './Markdown.svelte'
  import ToolDetails from './ToolDetails.svelte'
  import { agents, contextModes, threadParticipants, type Thread } from './workspace'

  let {
    thread, onbranch, onpromote
  }: {
    thread: Thread
    onbranch?: (messageId: string) => void
    onpromote?: (agent: AgentId, messageId: string) => void
  } = $props()

  let multiAgent = $derived(threadParticipants(thread).length > 1)

  function watchSize(content: HTMLElement) {
    const log = content.parentElement!
    let follow = true
    let previous = 0
    let height = log.clientHeight
    const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60
    function onscroll() {
      // More chunks can arrive between our scroll and its event. Only a
      // backwards scroll should turn off following the latest reply.
      const resized = log.clientHeight !== height
      height = log.clientHeight
      if (atEnd()) follow = true
      else if (!resized && log.scrollTop < previous) follow = false
      previous = log.scrollTop
    }
    function onclick(event: MouseEvent) {
      // Keep the row under the pointer when it opens. Following would scroll it away.
      if (event.target instanceof Element && event.target.closest('summary')) follow = false
    }
    log.addEventListener('scroll', onscroll)
    content.addEventListener('click', onclick)
    const observer = new ResizeObserver(() => {
      if (follow) {
        log.scrollTop = log.scrollHeight
        previous = log.scrollTop
        height = log.clientHeight
      } else if (atEnd()) {
        follow = true
      }
    })
    observer.observe(content)
    observer.observe(log)
    return () => {
      log.removeEventListener('scroll', onscroll)
      content.removeEventListener('click', onclick)
      observer.disconnect()
    }
  }

  // Open the row and render its content together, so it only resizes once.
  function toggle(event: MouseEvent, message: Thread['messages'][number]) {
    event.preventDefault()
    message.expanded = !message.expanded
  }

  function hasDiff(tool: Thread['messages'][number]['tool']) {
    return !!tool?.content?.some(item => item.type === 'diff')
  }
</script>

<div class="log" role="log" aria-label="Conversation">
  <div class="messages" {@attach watchSize}>
    {#each thread.messages as message (message.id)}
      {#if message.type === 'user'}
        <p class="user">{message.text}</p>
      {:else if message.type === 'divider'}
        <div class="divider">
          <div class="divider-line">
            {#if message.agent}<AgentIcon agent={message.agent} size={13} />{/if}
            <span>{message.text}</span>
          </div>
          {#if message.contextDetail}
            <details class="context-detail">
              <summary>Context details<ChevronDown size={13} /></summary>
              <pre>{message.contextDetail}</pre>
            </details>
          {/if}
        </div>
      {:else if message.type === 'text'}
        {const speaker = $derived(message.agent ?? thread.agent)}
        <div class="response">
          <div class="author">
            <AgentIcon agent={speaker} size={19} />
            <span>{agents[speaker].name}</span>
            {#if message.contextMode === 'cold-read'}
              <span class="pill">{contextModes['cold-read'].label}</span>
              {#if onpromote && !thread.busy && !message.promoted}
                <button class="promote" type="button" onclick={() => onpromote(speaker, message.id)}>
                  Promote to driver
                </button>
              {/if}
            {/if}
            {#if onbranch}
              <button class="branch" type="button" aria-label="Branch from here" title="Branch from here"
                onclick={() => onbranch(message.id)}>
                <GitBranch size={13} /><span>Branch from here</span>
              </button>
            {/if}
          </div>
          <Markdown text={message.text} />
        </div>
      {:else if message.type === 'thought'}
        <details open={message.expanded}>
          <summary onclick={event => toggle(event, message)}>
            {#if multiAgent && message.agent}<AgentIcon agent={message.agent} size={13} />{/if}
            <span>Reasoning</span>
            <ChevronDown size={15} />
          </summary>
          {#if message.expanded}<Markdown text={message.text} />{/if}
        </details>
      {:else if message.plan}
        <section aria-label="Plan">
          <div class="plan-head">
            <div class="plan-title">
              {#if multiAgent && message.agent}<AgentIcon agent={message.agent} size={13} />{/if}
              <strong>Plan</strong>
            </div>
            {#if onbranch}
              <button class="branch" type="button" aria-label="Branch from here" title="Branch from here"
                onclick={() => onbranch(message.id)}>
                <GitBranch size={13} /><span>Branch from here</span>
              </button>
            {/if}
          </div>
          {#if message.plan.type === 'markdown'}
            <Markdown text={message.plan.content} />
          {:else}
            {#each message.plan.entries as entry (entry)}
              <div class="step">
                <span>{entry.content}</span>
                <small>{entry.status.replaceAll('_', ' ')}</small>
              </div>
            {/each}
          {/if}
        </section>
      {:else if message.tool}
        {const tool = $derived(message.tool)}
        {const showBranch = $derived(!!onbranch && hasDiff(tool))}
        {#snippet toolSummary()}
          <span class={['notice', { failure: tool.status === 'failed' }]}>
            {#if multiAgent && message.agent}<AgentIcon agent={message.agent} size={13} />{/if}
            {#if tool.status === 'failed'}<CircleAlert size={15} />
            {:else if tool.status === 'completed'}<Check size={15} />
            {:else}<Terminal size={15} />{/if}
            <span>{message.text}</span>
            {#if tool.status && tool.status !== 'completed'}<small>{tool.status.replaceAll('_', ' ')}</small>{/if}
          </span>
        {/snippet}
        {#if tool.content?.length || tool.locations?.length || tool.rawInput != null || tool.rawOutput != null}
          <div class={['tool-wrap', { branchable: showBranch }]}>
            <details open={message.expanded}>
              <summary onclick={event => toggle(event, message)}>{@render toolSummary()}<ChevronDown size={15} /></summary>
              {#if message.expanded}
                <div class="output"><ToolDetails {tool} /></div>
              {/if}
            </details>
            {#if showBranch}
              <button class="branch overlay" type="button" aria-label="Branch from here" title="Branch from here"
                onclick={() => onbranch?.(message.id)}>
                <GitBranch size={13} /><span>Branch from here</span>
              </button>
            {/if}
          </div>
        {:else if showBranch}
          <div class="tool-wrap branchable">
            {@render toolSummary()}
            <button class="branch overlay" type="button" aria-label="Branch from here" title="Branch from here"
              onclick={() => onbranch?.(message.id)}>
              <GitBranch size={13} /><span>Branch from here</span>
            </button>
          </div>
        {:else}
          {@render toolSummary()}
        {/if}
      {:else}
        <div class={['notice', { failure: message.type === 'error' }]}>
          {#if message.type === 'error'}<CircleAlert size={15} />{/if}
          <span>{message.text}</span>
        </div>
      {/if}
    {/each}
    {#if thread.busy && !thread.reviews?.length}
      <div class="notice"><LoaderCircle class="spin" size={15} />{thread.stopping ? `Stopping ${agents[thread.agent].name}…` : `${agents[thread.agent].name} is working…`}</div>
    {/if}
  </div>
</div>

<style>
  .log { min-height: 0; flex: 1; overflow-y: auto; scrollbar-gutter: stable both-edges; user-select: text; overflow-anchor: none; }
  .messages { width: var(--content); margin: auto; padding: 28px 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 18px; }
  p, .notice { overflow-wrap: anywhere; white-space: pre-wrap; }
  p { font-size: 15px; line-height: 1.65; }
  .user { justify-self: end; max-width: 88%; background: var(--selected); padding: 10px 16px; border-radius: 14px; }
  .author, .notice { display: flex; align-items: center; gap: 10px; }
  .author { font-weight: 550; line-height: 19px; margin-bottom: 12px; flex-wrap: nowrap; min-width: 0; }
  .pill {
    font-size: 11px;
    font-weight: 500;
    line-height: 18px;
    padding: 0 7px;
    border-radius: 999px;
    color: #c7d6ff;
    background: #293653;
    border: 1px solid #4a5c87;
    white-space: nowrap;
  }
  .promote {
    font-size: 12px;
    font-weight: 450;
    color: var(--accent);
    white-space: nowrap;
    padding: 1px 6px;
    border-radius: 6px;
  }
  .promote:hover { background: #ffffff0f; text-decoration: underline; }
  .branch {
    margin-left: auto;
    gap: 5px;
    font-size: 12px;
    font-weight: 400;
    color: var(--muted);
    padding: 1px 7px;
    border-radius: 6px;
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
    transition: opacity 120ms, color 120ms, background 120ms;
  }
  .branch:hover { color: var(--text); background: #ffffff10; }
  .response:hover .branch,
  .response:focus-within .branch,
  section:hover .branch,
  section:focus-within .branch,
  .tool-wrap:hover .branch,
  .tool-wrap:focus-within .branch {
    opacity: 1;
    pointer-events: auto;
  }
  .tool-wrap { position: relative; }
  .branch.overlay {
    position: absolute;
    top: 11px;
    right: 36px;
    background: #17191d;
    border: 1px solid var(--edge);
  }
  .plan-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .plan-title { display: flex; align-items: center; gap: 8px; }
  .notice { color: var(--muted); font-size: 13px; line-height: 18px; }
  .failure { color: #ffacac; }
  small { margin-left: auto; font-size: 12px; white-space: nowrap; }
  .divider { display: flex; flex-direction: column; align-items: center; gap: 6px; padding-block: 4px; }
  .divider-line {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    color: var(--muted);
    font-size: 12px;
    line-height: 16px;
  }
  .divider-line::before,
  .divider-line::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--line);
  }
  .context-detail {
    width: 100%;
    padding: 0;
    border: none;
    border-radius: 0;
  }
  .context-detail summary {
    justify-content: center;
    gap: 4px;
    font-size: 12px;
    color: var(--muted);
  }
  .context-detail summary > :global(svg) { margin-left: 0; }
  .context-detail[open] summary { margin-bottom: 6px; }
  .context-detail pre {
    margin: 0;
    padding: 10px 12px;
    background: #16181c;
    border: 1px solid var(--line);
    border-radius: 10px;
    color: var(--muted);
    font: 12px/1.55 'Cascadia Code', Consolas, monospace;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 220px;
    overflow-y: auto;
  }
  details, section { padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; }
  summary { display: flex; align-items: center; gap: 10px; cursor: pointer; color: var(--muted); font-size: 13px; line-height: 18px; }
  summary .notice { flex: 1; min-width: 0; }
  summary > :global(svg) { margin-left: auto; }
  details[open] > summary > :global(svg) { transform: rotate(180deg); }
  details[open] summary { margin-bottom: 10px; }
  strong { display: block; }
  .output { overflow: auto; max-height: 50dvh; }
  .step { display: flex; align-items: baseline; gap: 12px; overflow-wrap: anywhere; line-height: 1.6; }
  .step small { color: var(--muted); }
</style>
