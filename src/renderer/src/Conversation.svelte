<script lang="ts">
  import { Check, CircleAlert, LoaderCircle, Terminal } from '@lucide/svelte'
  import AgentIcon from './AgentIcon.svelte'
  import { agents, type Thread } from './workspace'

  let { thread }: { thread: Thread } = $props()
  function watchSize(content: HTMLElement) {
    const log = content.parentElement!
    let follow = true
    function onscroll() {
      follow = log.scrollHeight - log.scrollTop - log.clientHeight < 60
    }
    log.addEventListener('scroll', onscroll)
    const observer = new ResizeObserver(() => {
      if (follow) log.scrollTop = log.scrollHeight
    })
    observer.observe(content)
    return () => {
      log.removeEventListener('scroll', onscroll)
      observer.disconnect()
    }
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
          <p>{message.text}</p>
        </div>
      {:else}
        <div class={['notice', { failure: message.type === 'error' || message.status === 'failed' }]}>
          {#if message.type === 'error' || message.status === 'failed'}
            <CircleAlert size={15} />
          {:else if message.status === 'completed'}
            <Check size={15} />
          {:else if message.type === 'tool'}
            <Terminal size={15} />
          {/if}
          {message.text}
          {#if message.status && message.status !== 'completed'}
            <small>{message.status.replaceAll('_', ' ')}</small>
          {/if}
        </div>
      {/if}
    {/each}
    {#if thread.busy}
      <div class="notice"><LoaderCircle class="spin" size={15} />{agents[thread.agent].name} is working…</div>
    {/if}
  </div>
</div>

<style>
  .log { min-height: 0; flex: 1; overflow-y: auto; user-select: text; }
  .messages { width: var(--content); margin: auto; padding: 28px 0; display: grid; gap: 18px; }
  p, .notice { overflow-wrap: anywhere; white-space: pre-wrap; }
  p { font-size: 15px; line-height: 1.65; }
  .user { justify-self: end; max-width: 88%; background: var(--selected); padding: 10px 16px; border-radius: 14px; }
  .author, .notice { display: flex; align-items: center; gap: 10px; }
  .author { font-weight: 550; margin-bottom: 12px; }
  .notice { color: var(--muted); font-size: 13px; }
  .failure { color: #ffacac; }
  small { margin-left: auto; white-space: nowrap; }
</style>
