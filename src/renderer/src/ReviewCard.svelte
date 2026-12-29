<script lang="ts">
  import { MessageCircleQuestion, ShieldQuestion } from '@lucide/svelte'
  import type { Answer, SessionUpdate } from '../../shared/bridge'
  import { agents, errorText, type Thread } from './workspace'
  import QuestionForm from './QuestionForm.svelte'
  import ToolDetails from './ToolDetails.svelte'

  let { thread, request }: {
    thread: Thread
    request: Extract<SessionUpdate, { type: 'review' }>
  } = $props()
  let review = $derived(request.review)
  let disabled = $state(false)
  let error = $state('')

  async function respond(answer: Answer) {
    if (disabled) return
    disabled = true
    try {
      await window.nimbus.answer(thread.id, request.id, answer)
    } catch (e) {
      error = errorText(e)
      disabled = false
    }
  }
</script>

<section class={{ question: review.kind === 'form' }}
  aria-label={review.kind === 'permission' ? 'Permission requested' : 'Agent question'}>
  <header>
    {#if review.kind === 'permission'}<ShieldQuestion size={17} />{:else}<MessageCircleQuestion size={17} />{/if}
    <strong>{agents[thread.agent].name}</strong>
    <span class="truncate" title={thread.project.path}>{thread.project.path}</span>
    {#if (thread.reviews?.length ?? 0) > 1}<small>{thread.reviews?.length} waiting</small>{/if}
  </header>
  <div class="body">
    {#if review.kind === 'permission'}
      <h2>{review.tool.title ?? review.tool.name ?? 'Allow this tool call?'}</h2>
      <ToolDetails tool={review.tool} />
      {#if review.missingEdit}
        <p role="alert">The agent sent no edit preview. This change cannot be approved.</p>
      {/if}
    {:else}
      <h2>{review.message}</h2>
      <QuestionForm form={review.form} {disabled} onanswer={answers => respond(answers && { answers })} />
    {/if}
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if review.kind === 'permission'}
    <footer>
      {#if !review.options.some(o => o.kind === 'reject_once')}
        <button {disabled} onclick={() => respond(null)}>Cancel request</button>
      {/if}
      {#each review.options.toSorted((a, b) => Number(b.kind === 'reject_once') - Number(a.kind === 'reject_once')) as option (option.optionId)}
        <button {disabled} class={{ allow: option.kind === 'allow_once' }} aria-label={option.name}
          onclick={() => respond({ optionId: option.optionId })}>
          {option.name}
          {#if option.kind.endsWith('_always')}<small>Applies to future requests</small>{/if}
        </button>
      {/each}
    </footer>
  {/if}
</section>

<style>
  section {
    width: var(--content);
    margin: 0 auto 14px;
    max-height: 48dvh;
    flex: none;
    display: flex;
    flex-direction: column;
    border-radius: 16px;
    background: #1b1e24;
    border: 1px solid #4c5364;
    user-select: text;
    overflow-wrap: anywhere;
  }
  .question { max-height: 56dvh; }
  header, footer { display: flex; align-items: center; gap: 9px; padding: 12px 16px; }
  header { color: var(--muted); font-size: 13px; }
  header :global(svg) { color: #f6c676; }
  strong { font-weight: 550; white-space: nowrap; color: var(--text); }
  small { white-space: nowrap; margin-left: auto; font-size: 12px; color: #f6c676; }
  .body, footer { overflow-y: auto; overscroll-behavior: contain; }
  .body { padding: 0 16px 14px; }
  h2 { font-size: 15px; font-weight: 550; line-height: 1.5; margin-bottom: 10px; white-space: pre-wrap; }
  p { color: #ffb4ba; font-size: 13px; padding: 8px 16px; }
  footer { flex: none; flex-wrap: wrap; max-height: 18dvh; border-top: 1px solid var(--edge); }
  button {
    border: 1px solid #464b56;
    border-radius: 8px;
    padding: 8px 12px;
    font-size: 13px;
    display: block;
    text-align: left;
    user-select: none;
  }
  button small { display: block; margin: 2px 0 0; }
  button:hover { background: #ffffff12; }
  .allow { border-color: #4a5c87; background: #293653; color: #c7d6ff; }
  .allow:hover { background: #394d76; }
  button:disabled { opacity: .65; cursor: default; }
</style>
