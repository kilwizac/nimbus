<script lang="ts">
  import { tick } from 'svelte'
  import { LoaderCircle, MessageCircleQuestion, ShieldQuestion, Users, X } from '@lucide/svelte'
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

  const id = $props.id()
  let review = $derived(request.review)
  let requester = $derived(request.agent ?? thread.agent)
  let reviewers = $derived(otherAgents.filter(id => id !== requester))
  let disabled = $state(false)
  let error = $state('')
  let auditing = $state.raw<{ reviewer: AgentId }>()
  let audit = $state<ReviewAuditResult>()
  let auditError = $state('')
  let stopped = $state(false)
  let choosing = $state(false)
  let actions = $state<HTMLDivElement>()

  $effect.pre(() => {
    void request.id
    disabled = false
    error = ''
    auditing = undefined
    audit = undefined
    auditError = ''
    stopped = false
    choosing = false
  })

  async function respond(answer: Answer) {
    if (disabled) return
    disabled = true
    error = ''
    try {
      await window.nimbus.answer(request.sessionId ?? thread.id, request.id, answer)
    } catch (e) {
      error = errorText(e)
      disabled = false
    }
  }

  async function focusAction() {
    await tick()
    actions?.querySelector('button')?.focus()
  }

  function closeActions() {
    if (auditing) stopped = true
    auditing = undefined
    choosing = false
    void focusAction()
  }

  async function runAudit(reviewer: AgentId) {
    if (review.kind !== 'permission' || auditing || disabled) return
    const pending = { reviewer }
    auditing = pending
    audit = undefined
    auditError = ''
    stopped = false
    void focusAction()
    try {
      const result = await window.nimbus.auditReview({
        sessionId: request.sessionId ?? thread.id,
        requestId: request.id,
        reviewerAgent: reviewer,
        project: thread.project.path,
        tool: $state.snapshot(review.tool)
      })
      if (auditing === pending) {
        audit = result
        choosing = false
      }
    } catch (e) {
      if (auditing === pending) auditError = `${agents[reviewer].name} couldn’t complete the audit. ${errorText(e)}`
    } finally {
      if (auditing === pending) {
        auditing = undefined
        if (actions?.contains(document.activeElement)) void focusAction()
      }
    }
  }
</script>

<svelte:document onkeydown={event => {
  if (event.key !== 'Escape' || event.isComposing || !(choosing || auditing) || !actions?.contains(document.activeElement)) return
  event.preventDefault()
  event.stopPropagation()
  closeActions()
}} />

<section class={{ question: review.kind === 'form' }}
  aria-label={review.kind === 'permission' ? 'Permission requested' : 'Agent question'}>
  <header>
    <strong>
      {#if review.kind === 'permission'}<ShieldQuestion size={18} />Permission requested
      {:else}<MessageCircleQuestion size={18} />Agent question{/if}
    </strong>
    <span class="agent"><AgentIcon agent={requester} />{agents[requester].name}</span>
    <span class="truncate" title={thread.project.path}>{thread.project.path}</span>
    {#if (thread.reviews?.length ?? 0) > 1}<span class="ui-badge" data-tone="warning">{thread.reviews?.length} waiting</span>{/if}
  </header>
  <div class="body">
    {#if review.kind === 'permission'}
      {const tool = $derived(review.tool)}
      {const identity = $derived(tool.name || tool.kind)}
      <h2>
        {tool.title || tool.name || 'Allow this tool call?'}
        {#if identity && identity !== (tool.title || tool.name)}<code>{identity}</code>{/if}
      </h2>
      <ToolDetails tool={review.tool} />
    {:else}
      {#key review.form}
        <QuestionForm form={review.form} message={review.message} {disabled} onanswer={answers => respond(answers && { answers })} />
      {/key}
    {/if}
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if review.kind === 'permission'}
    {#if review.missingEdit}
      <p role="alert">The agent sent no edit preview. This change cannot be approved.</p>
    {:else if auditing}
      <div class="audit-strip" role="status">
        <LoaderCircle class="spin" size={16} />
        {agents[auditing.reviewer].name} is auditing this request…
      </div>
    {:else if audit}
      <div class={['audit-strip', audit.verdict]} role="status">
        <span class="agent"><AgentIcon agent={audit.agent} />{agents[audit.agent].name}</span>
        <span class="ui-badge" data-tone={audit.verdict === 'safe' ? 'success' : audit.verdict === 'caution' ? 'warning' : 'danger'}>
          {audit.verdict === 'safe' ? 'Safe' : audit.verdict === 'caution' ? 'Caution' : 'Risky'}
        </span>
        <span class="summary">{audit.summary.replace(/^(?:verdict\s*:\s*)?(?:safe|caution|risky)\s*[-—:]\s+/i, '')}</span>
      </div>
    {:else if auditError}
      <p role="alert">{auditError}</p>
    {:else if stopped}
      <div class="audit-strip" role="status">Stopped waiting. The audit may still finish in the background.</div>
    {/if}
    <footer>
      {#if !review.options.some(o => o.kind === 'reject_once')}
        <button class="ui-button" {disabled} onclick={() => respond(null)}>Cancel request</button>
      {/if}
      {#each review.options.toSorted((a, b) => Number(b.kind === 'reject_once') - Number(a.kind === 'reject_once')) as option, index (option.optionId)}
        {const persistent = $derived(option.kind.endsWith('_always'))}
        <div class="option">
          <button {disabled} class={['ui-button', { allow: option.kind === 'allow_once' }]}
            aria-label={option.name} aria-describedby="{id}-scope-{index}"
            onclick={() => respond({ optionId: option.optionId })}>{option.name}</button>
          <span id="{id}-scope-{index}" class={{ persistent }}>
            {persistent ? 'Applies to future requests' : 'This time only'}
          </span>
        </div>
      {/each}
      {#if !review.missingEdit && reviewers.length}
        <div class="actions" role="group" aria-label="Second opinion" bind:this={actions}>
          {#if auditing}
            <button class="ui-button" {disabled} onclick={closeActions}
              title="Ignore the result. The audit may continue in the background.">Stop waiting</button>
          {:else if reviewers.length > 1 && !choosing}
            <button class="ui-button" {disabled} onclick={() => { choosing = true; void focusAction() }}>
              <Users size={16} />Second opinion
            </button>
          {:else}
            {#each reviewers as reviewer (reviewer)}
              <button class="ui-button" {disabled} onclick={() => runAudit(reviewer)}>
                <AgentIcon agent={reviewer} />Audit with {agents[reviewer].name}
              </button>
            {/each}
            {#if choosing}
              <button class="icon" aria-label="Close reviewer choices" title="Close reviewer choices (Esc)" onclick={closeActions}><X size={16} /></button>
            {/if}
          {/if}
        </div>
      {/if}
    </footer>
  {/if}
</section>

<style>
  section {
    width: var(--content);
    margin: 0 auto 14px;
    max-height: 52dvh;
    flex: none;
    display: flex;
    flex-direction: column;
    border-radius: var(--radius-xl);
    overflow: clip;
    background: var(--panel);
    border: 1px solid var(--edge);
    box-shadow: var(--shadow-card);
    user-select: text;
    overflow-wrap: anywhere;
  }
  .question { max-height: 56dvh; }
  header, footer, .actions, strong, .agent, .audit-strip {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  header, footer { padding: var(--space-3) var(--space-4); }
  header { color: var(--muted); font-size: var(--text-sm); gap: var(--space-3); }
  strong { color: var(--warning); font-weight: 570; font-size: var(--text-body); }
  .question strong { color: var(--accent); }
  .agent { color: var(--text); font-weight: 550; }
  header .agent { border-left: 1px solid var(--edge); padding-left: var(--space-3); }
  strong, .agent, .ui-badge { white-space: nowrap; }
  header .ui-badge { margin-left: auto; }
  .body, footer, p, .audit-strip { overflow-y: auto; overscroll-behavior: contain; }
  .body { padding: 0 var(--space-4) var(--space-4); }
  .question .body { display: flex; flex-direction: column; padding: 0; }
  h2 {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--space-2);
    margin-bottom: var(--space-2);
    font-size: max(var(--text-heading), var(--thread-size, 15px));
    font-weight: 600;
    line-height: 1.45;
    white-space: pre-wrap;
  }
  code { color: var(--muted); font-size: var(--text-body); font-weight: 400; }
  .audit-strip, p {
    flex: none;
    max-height: 12dvh;
    color: var(--muted);
    font-size: var(--text-body);
    padding: var(--space-3) var(--space-4);
    border-top: 1px solid var(--line);
    line-height: 1.45;
  }
  .audit-strip { flex-wrap: wrap; }
  .summary { flex: 1 1 260px; color: var(--text); }
  p { color: var(--danger); }
  footer, .actions { flex-wrap: wrap; }
  footer {
    flex: none;
    max-height: 18dvh;
    border-top: 1px solid var(--line);
    user-select: none;
  }
  .actions { margin-left: auto; }
  .option { display: grid; max-width: 100%; }
  .option button {
    grid-area: 1 / 1;
    justify-content: start;
    padding-bottom: var(--space-6);
    font-size: var(--text-body);
    text-align: left;
    line-height: 1.45;
  }
  .option span {
    grid-area: 1 / 1;
    align-self: end;
    padding: 0 13px 6px;
    pointer-events: none;
    color: var(--muted);
    font-size: var(--text-sm);
  }
  .option .persistent { color: var(--warning); }
  .allow { background: var(--accent-soft); border-color: var(--selection); }
  .allow:hover:enabled { background: var(--selected); border-color: var(--accent); }
  @media (max-height: 800px) {
    header, footer { padding-block: var(--space-2); }
  }
</style>
