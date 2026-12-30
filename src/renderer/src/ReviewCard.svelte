<script lang="ts">
  import { LoaderCircle, MessageCircleQuestion, ShieldQuestion } from '@lucide/svelte'
  import type { AgentId, Answer, ReviewAuditResult } from '../../shared/bridge'
  import { agents, errorText, type TaggedReview, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import QuestionForm from './QuestionForm.svelte'
  import ToolDetails from './ToolDetails.svelte'

  let { thread, request, otherAgents = [] }: {
    thread: Thread
    request: TaggedReview
    otherAgents?: AgentId[]
  } = $props()

  let review = $derived(request.review)
  let requester = $derived(request.agent ?? thread.agent)
  let reviewers = $derived(otherAgents.filter(id => id !== requester))
  let disabled = $state(false)
  let error = $state('')
  let auditing = $state<AgentId>()
  let audit = $state<ReviewAuditResult>()
  let auditError = $state('')
  let choosing = $state(false)

  $effect.pre(() => {
    void request.id
    disabled = false
    error = ''
    auditing = undefined
    audit = undefined
    auditError = ''
    choosing = false
  })

  async function respond(answer: Answer) {
    if (disabled) return
    disabled = true
    try {
      await window.nimbus.answer(request.sessionId ?? thread.id, request.id, answer)
    } catch (e) {
      error = errorText(e)
      disabled = false
    }
  }

  async function runAudit(reviewer: AgentId) {
    if (review.kind !== 'permission' || auditing || disabled) return
    const currentRequestId = request.id
    auditing = reviewer
    audit = undefined
    auditError = ''
    try {
      const result = await window.nimbus.auditReview({
        sessionId: request.sessionId ?? thread.id,
        requestId: request.id,
        reviewerAgent: reviewer,
        project: thread.project.path,
        tool: $state.snapshot(review.tool)
      })
      if (request.id === currentRequestId) audit = result
    } catch (e) {
      if (request.id === currentRequestId) auditError = errorText(e)
    } finally {
      if (request.id === currentRequestId) auditing = undefined
    }
  }
</script>

<section class={{ question: review.kind === 'form' }}
  aria-label={review.kind === 'permission' ? 'Permission requested' : 'Agent question'}>
  <header>
    {#if review.kind === 'permission'}<ShieldQuestion size={17} />{:else}<MessageCircleQuestion size={17} />{/if}
    <AgentIcon agent={requester} size={15} />
    <strong>{agents[requester].name}</strong>
    <span class="truncate" title={thread.project.path}>{thread.project.path}</span>
    {#if (thread.reviews?.length ?? 0) > 1}<small>{thread.reviews?.length} waiting</small>{/if}
  </header>
  <div class="body">
    {#if review.kind === 'permission'}
      <h2>{review.tool.title ?? review.tool.name ?? 'Allow this tool call?'}</h2>
      <ToolDetails tool={review.tool} />
      {#if auditing}
        <div class="audit-strip pending" role="status">
          <LoaderCircle class="spin" size={13} />
          <span>{agents[auditing].name} is auditing this request…</span>
        </div>
      {:else if audit}
        <div class={['audit-strip', audit.verdict]} role="status">
          <AgentIcon agent={audit.agent} size={13} />
          <span class="verdict">{audit.verdict === 'safe' ? 'Safe' : audit.verdict === 'caution' ? 'Caution' : 'Risky'}</span>
          <span class="summary">{audit.summary}</span>
        </div>
      {:else if auditError}
        <p class="audit-error" role="status">{auditError}</p>
      {/if}
      {#if review.missingEdit}
        <p role="alert">The agent sent no edit preview. This change cannot be approved.</p>
      {/if}
    {:else}
      {#key review.form}
        <QuestionForm form={review.form} message={review.message} {disabled} onanswer={answers => respond(answers && { answers })} />
      {/key}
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
      {#if !review.missingEdit && reviewers.length > 1 && !choosing}
        <button class="audit-btn" {disabled} onclick={() => choosing = true}>Second opinion</button>
      {:else if !review.missingEdit}
        {#each reviewers as reviewer (reviewer)}
          <button class="audit-btn" disabled={disabled || !!auditing}
            onclick={() => runAudit(reviewer)}>
            Audit with {agents[reviewer].name}
          </button>
        {/each}
      {/if}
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
    overflow: clip;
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
  .body, footer { overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
  .body { padding: 0 16px 16px; }
  .question .body { display: flex; flex-direction: column; padding: 0; }
  h2 { font-size: 15px; font-weight: 550; line-height: 1.5; margin-bottom: 10px; white-space: pre-wrap; }
  p { color: #ffb4ba; font-size: 13px; padding: 8px 16px; }
  .audit-strip {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin-top: 10px;
    padding: 8px 12px;
    border-radius: 8px;
    border: 1px solid var(--edge);
    font-size: 13px;
    line-height: 1.45;
  }
  .audit-strip.pending { align-items: center; color: var(--muted); background: #16181d; }
  .audit-strip.safe { background: #172b24; border-color: #2c5f4c; color: #a0edc0; }
  .audit-strip.caution { background: #2e2517; border-color: #6b5328; color: #f6c676; }
  .audit-strip.risky { background: #331c21; border-color: #6e3541; color: #ffb4ba; }
  .verdict { font-weight: 600; white-space: nowrap; }
  .audit-strip .summary { color: var(--text); min-width: 0; }
  .audit-error { padding: 8px 0 0; }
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
  .audit-btn { margin-left: auto; color: var(--muted); border-color: var(--edge); }
  .audit-btn + .audit-btn { margin-left: 0; }
  .audit-btn:hover:enabled { color: var(--text); }
  button:disabled { opacity: .65; cursor: default; }
</style>
