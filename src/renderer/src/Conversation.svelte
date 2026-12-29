<script lang="ts">
  import { Check, ChevronDown, CircleAlert, LoaderCircle, Terminal } from '@lucide/svelte'
  import AgentIcon from './AgentIcon.svelte'
  import Markdown from './Markdown.svelte'
  import ToolDetails from './ToolDetails.svelte'
  import { agents, type Thread } from './workspace'

  let { thread }: { thread: Thread } = $props()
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
</script>

<div class="log" role="log" aria-label="Conversation">
  <div class="messages" {@attach watchSize}>
    {#each thread.messages as message (message.id)}
      {#if message.type === 'user'}
        <p class="user">{message.text}</p>
      {:else if message.type === 'text'}
        <div class="response">
          <div class="author"><AgentIcon agent={thread.agent} size={19} />{agents[thread.agent].name}</div>
          <Markdown text={message.text} />
        </div>
      {:else if message.type === 'thought'}
        <details open={message.expanded}>
          <summary onclick={event => toggle(event, message)}>Reasoning<ChevronDown size={15} /></summary>
          {#if message.expanded}<Markdown text={message.text} />{/if}
        </details>
      {:else if message.plan}
        <section aria-label="Plan">
          <strong>Plan</strong>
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
        {#snippet toolSummary()}
          <span class={['notice', { failure: tool.status === 'failed' }]}>
            {#if tool.status === 'failed'}<CircleAlert size={15} />
            {:else if tool.status === 'completed'}<Check size={15} />
            {:else}<Terminal size={15} />{/if}
            <span>{message.text}</span>
            {#if tool.status && tool.status !== 'completed'}<small>{tool.status.replaceAll('_', ' ')}</small>{/if}
          </span>
        {/snippet}
        {#if tool.content?.length || tool.locations?.length || tool.rawInput != null || tool.rawOutput != null}
          <details open={message.expanded}>
            <summary onclick={event => toggle(event, message)}>{@render toolSummary()}<ChevronDown size={15} /></summary>
            {#if message.expanded}
              <div class="output"><ToolDetails {tool} /></div>
            {/if}
          </details>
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
  .author { font-weight: 550; line-height: 19px; margin-bottom: 12px; }
  .notice { color: var(--muted); font-size: 13px; line-height: 18px; }
  .failure { color: #ffacac; }
  small { margin-left: auto; font-size: 12px; white-space: nowrap; }
  details, section { padding: 12px 14px; border: 1px solid var(--line); border-radius: 12px; }
  summary { display: flex; align-items: center; gap: 10px; cursor: pointer; color: var(--muted); font-size: 13px; line-height: 18px; }
  summary .notice { flex: 1; min-width: 0; }
  summary > :global(svg) { margin-left: auto; }
  details[open] > summary > :global(svg) { transform: rotate(180deg); }
  details[open] summary, strong { margin-bottom: 10px; }
  strong { display: block; }
  .output { overflow: auto; max-height: 50dvh; }
  .step { display: flex; align-items: baseline; gap: 12px; overflow-wrap: anywhere; line-height: 1.6; }
  .step small { color: var(--muted); }
</style>
