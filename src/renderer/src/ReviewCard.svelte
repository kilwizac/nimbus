<script lang="ts">
  import { tick, untrack } from 'svelte'
  import { ChevronLeft, ChevronRight, LoaderCircle, MessageCircleQuestion, ShieldQuestion, Users, X } from '@lucide/svelte'
  import type { AgentId, Answer, ReviewAuditResult } from '../../shared/bridge'
  import { agents, errorText, recordRejectedReview, type TaggedReview, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import QuestionForm from './QuestionForm.svelte'
  import ToolDetails from './ToolDetails.svelte'

  let {
    thread,
    request,
    review: reviewProp,
    reviews,
    queueLength,
    otherAgents = [],
    oncancel
  }: {
    thread: Thread
    request?: TaggedReview
    review?: TaggedReview
    reviews?: TaggedReview[]
    queueLength?: number
    otherAgents?: AgentId[]
    oncancel?: (auditId: string) => void
  } = $props()

  const id = $props.id()

  let allReviews = $derived.by(() => {
    if (reviews?.length) return reviews
    if (thread.reviews?.length) return thread.reviews
    const single = request ?? reviewProp
    return single ? [single] : []
  })
  let totalWaiting = $derived(Math.max(allReviews.length, queueLength ?? 0))
  let selectedId = $state<string>()
  let activeIndex = $derived.by(() => {
    if (selectedId) {
      const idx = allReviews.findIndex(item => item.id === selectedId)
      if (idx >= 0) return idx
    }
    const preferred = request ?? reviewProp
    if (preferred) {
      const idx = allReviews.findIndex(item => item.id === preferred.id)
      if (idx >= 0) return idx
    }
    return 0
  })
  let activeRequest = $derived(allReviews[activeIndex] ?? request ?? reviewProp)
  let review = $derived(activeRequest?.review)
  let requester = $derived(activeRequest?.agent ?? activeRequest?.source?.agent ?? thread.agent)
  let subagentTitle = $derived(activeRequest?.subagentTitle ?? activeRequest?.source?.subagentTitle)
  let targetProject = $derived(activeRequest?.project ?? activeRequest?.source?.project ?? thread.project.path)
  let reviewers = $derived(otherAgents.filter(agentId => agentId !== requester))

  let disabled = $state(false)
  let error = $state('')
  let auditing = $state.raw<{ id: string; reviewer: AgentId }>()
  let audit = $state<ReviewAuditResult>()
  let auditError = $state('')
  let stopped = $state(false)
  let choosing = $state(false)
  let actions = $state<HTMLDivElement>()

  $effect.pre(() => {
    void activeRequest?.id
    const runningAudit = untrack(() => auditing)
    if (runningAudit) cancelRunningAudit(runningAudit.id)
    disabled = false
    error = ''
    auditing = undefined
    audit = undefined
    auditError = ''
    stopped = false
    choosing = false
  })

  function cancelRunningAudit(auditId: string) {
    if (oncancel) oncancel(auditId)
    else void window.nimbus.cancelAudit(auditId).catch(() => {})
  }

  $effect(() => () => {
    if (auditing) cancelRunningAudit(auditing.id)
  })

  function selectReview(reviewId: string) {
    if (reviewId === activeRequest?.id) return
    if (auditing) {
      cancelRunningAudit(auditing.id)
      auditing = undefined
    }
    selectedId = reviewId
  }

  function selectIndex(index: number) {
    const target = allReviews[index]
    if (target) selectReview(target.id)
  }

  async function respond(answer: Answer) {
    if (disabled || !activeRequest || !review) return
    const currentRequest = activeRequest
    const currentReview = review
    const currentRequester = requester
    if (auditing) {
      cancelRunningAudit(auditing.id)
      auditing = undefined
    }
    disabled = true
    error = ''
    try {
      await window.nimbus.answer(currentRequest.sessionId ?? thread.id, currentRequest.id, answer)
      const rejected = answer === null || (
        currentReview.kind === 'permission' &&
        'optionId' in answer &&
        !!currentReview.options.find(option => option.optionId === answer.optionId)?.kind.startsWith('reject')
      )
      if (rejected) {
        const summary = currentReview.kind === 'permission'
          ? `Rejected review: ${currentReview.tool.title ?? currentReview.tool.name ?? 'tool call'}`
          : `Declined form: ${currentReview.message}`
        recordRejectedReview(thread, { id: currentRequest.id, agent: currentRequester, summary })
      }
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
    if (auditing) {
      const auditId = auditing.id
      stopped = true
      cancelRunningAudit(auditId)
    }
    auditing = undefined
    choosing = false
    void focusAction()
  }

  async function runAudit(reviewer: AgentId) {
    if (!activeRequest || !review || review.kind !== 'permission' || auditing || disabled) return
    const auditId = crypto.randomUUID()
    const pending = { id: auditId, reviewer }
    auditing = pending
    audit = undefined
    auditError = ''
    stopped = false
    void focusAction()
    try {
      const result = await window.nimbus.auditReview({
        id: auditId,
        sessionId: activeRequest.sessionId ?? thread.id,
        requestId: activeRequest.id,
        reviewerAgent: reviewer,
        project: targetProject,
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

{#if activeRequest && review}
  <section class={{ question: review.kind === 'form' }}
    aria-label={review.kind === 'permission' ? 'Permission requested' : 'Agent question'}>
    <header>
      <strong>
        {#if review.kind === 'permission'}<ShieldQuestion size={18} />Permission requested
        {:else}<MessageCircleQuestion size={18} />Agent question{/if}
      </strong>
      <span class="agent">
        <AgentIcon agent={requester} />
        <span>{agents[requester].name}</span>
        {#if subagentTitle}
          <span class="sep" aria-hidden="true">·</span>
          <span class="subagent-title truncate" title={subagentTitle}>{subagentTitle}</span>
        {/if}
      </span>
      <span class="project truncate" title={targetProject}>{targetProject}</span>
      {#if totalWaiting > 1}<span class="ui-badge" data-tone="warning">{totalWaiting} waiting</span>{/if}
    </header>
    {#if allReviews.length > 1}
      <div class="switcher" role="group" aria-label="Switch pending request">
        <button type="button" class="nav-btn" aria-label="Previous request" title="Previous request"
          onclick={() => selectIndex((activeIndex - 1 + allReviews.length) % allReviews.length)}>
          <ChevronLeft size={14} />
        </button>
        <div class="pills">
          {#each allReviews as item, idx (item.id)}
            {const itemAgent = $derived(item.agent ?? item.source?.agent ?? thread.agent)}
            {const itemTitle = $derived(item.subagentTitle ?? item.source?.subagentTitle)}
            {const itemLabel = $derived(itemTitle ?? agents[itemAgent].name)}
            <button type="button" class={['pill', { active: idx === activeIndex }]}
              aria-pressed={idx === activeIndex}
              title={itemTitle ? `${agents[itemAgent].name} · ${itemTitle}` : agents[itemAgent].name}
              onclick={() => selectReview(item.id)}>
              <AgentIcon agent={itemAgent} size={13} />
              <span class="truncate">{itemLabel}</span>
            </button>
          {/each}
        </div>
        <button type="button" class="nav-btn" aria-label="Next request" title="Next request"
          onclick={() => selectIndex((activeIndex + 1) % allReviews.length)}>
          <ChevronRight size={14} />
        </button>
      </div>
    {/if}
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
        <div class="audit-strip" role="status">Stopped waiting. The audit was cancelled.</div>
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
                title="Cancel the audit and stop waiting">Stop waiting</button>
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
{/if}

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
    border: 1px solid var(--line);
    user-select: text;
    overflow-wrap: anywhere;
  }
  .question { max-height: 56dvh; }
  header, footer, .actions, strong, .agent, .audit-strip, .switcher, .pills {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  header, footer { padding: var(--space-3) var(--space-4); }
  header { color: var(--muted); font-size: var(--text-sm); gap: var(--space-3); }
  strong { color: var(--text); font-weight: 550; font-size: var(--text-body); }
  .agent { color: var(--text); font-weight: 550; min-width: 0; }
  header .agent { color: var(--muted); font-weight: 450; flex: 0 1 auto; }
  .sep { color: var(--edge-strong); flex: none; }
  .subagent-title { color: var(--text); font-weight: 500; max-width: 180px; }
  .project { flex: 1 1 80px; min-width: 0; }
  strong, .agent, .ui-badge { white-space: nowrap; }
  header .ui-badge { margin-left: auto; flex: none; }
  .switcher {
    flex: none;
    padding: 0 var(--space-4) var(--space-2);
    gap: 6px;
    border-bottom: 1px solid var(--line);
    margin-bottom: var(--space-2);
    user-select: none;
  }
  .pills {
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
    gap: 6px;
  }
  .nav-btn {
    width: 24px;
    height: 24px;
    flex: none;
    justify-content: center;
    border-radius: var(--radius-sm);
    color: var(--muted);
  }
  .nav-btn:hover { color: var(--text); background: var(--hover); }
  .pill {
    flex: none;
    max-width: 190px;
    min-height: 26px;
    padding: 2px 9px;
    gap: 5px;
    border-radius: 999px;
    font-size: var(--text-sm);
    color: var(--muted);
    background: var(--surface);
    border: 1px solid var(--line);
  }
  .pill:hover { color: var(--text); border-color: var(--edge); }
  .pill.active {
    color: var(--text);
    background: var(--selected);
    border-color: color-mix(in srgb, var(--warning) 45%, var(--edge));
    font-weight: 520;
  }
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
    font-weight: 550;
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
    background: var(--surface);
    color: var(--text);
    padding-bottom: var(--space-6);
    font-size: var(--text-body);
    text-align: left;
    line-height: 1.45;
  }
  .option span {
    grid-area: 1 / 1;
    align-self: end;
    padding: 0 12px 6px;
    pointer-events: none;
    color: var(--muted);
    font-size: var(--text-sm);
  }
  .option .persistent { color: var(--warning); }
  .option .allow { background: var(--raised); }
  .option button:hover:enabled { background: var(--edge); }
  @media (max-height: 800px) {
    header, footer { padding-block: var(--space-2); }
  }
</style>
