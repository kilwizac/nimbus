<script lang="ts" module>
  export interface ReturnHandoffOptions {
    summary: string
    applyWorktree: boolean
    archiveChild: boolean
    sendNow: boolean
  }
</script>

<script lang="ts">
  import { onDestroy, untrack } from 'svelte'
  import { CircleAlert, Clock3, CornerUpLeft, GitBranch, LoaderCircle, Sparkles } from '@lucide/svelte'
  import type { AgentId, HandoffCapsule, HandoffDistillResult } from '../../shared/bridge'
  import { agents, anyRunning, errorText, seedReturnSummary, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import Dialog from './Dialog.svelte'

  let {
    open,
    thread,
    parent,
    capsule,
    hasUnappliedWorktree = false,
    canArchiveSource = false,
    ondistill,
    oncanceldistill,
    onconfirm,
    onclose
  }: {
    open: boolean
    thread: Thread
    parent: Thread
    capsule?: HandoffCapsule
    hasUnappliedWorktree?: boolean
    canArchiveSource?: boolean
    ondistill?: (goal: string, agent: AgentId) => Promise<HandoffDistillResult>
    oncanceldistill?: () => void
    onconfirm: (options: ReturnHandoffOptions) => void
    onclose: () => void
  } = $props()

  const uid = $props.id()

  let summary = $state('')
  let summaryEdited = $state(false)
  let applyWorktree = $state(false)
  let applyTouched = $state(false)
  let archiveChild = $state(false)
  let archiveTouched = $state(false)
  let distilling = $state(false)
  let distillError = $state('')
  let distillToken = 0
  let wasOpen = false
  let seededKey = ''

  let parentBusy = $derived(anyRunning(parent))
  let canApplyWorktree = $derived(hasUnappliedWorktree && !parentBusy)
  let canSubmit = $derived(!!summary.trim() && !distilling)

  $effect(() => {
    if (!open) {
      if (wasOpen) untrack(() => cancelDistill())
      wasOpen = false
      seededKey = ''
      return
    }
    const key = `${thread.id}:${parent.id}`
    if (!wasOpen || seededKey !== key) {
      wasOpen = true
      seededKey = key
      summary = seedReturnSummary(thread, capsule)
      summaryEdited = false
      applyWorktree = canApplyWorktree
      applyTouched = false
      archiveChild = canArchiveSource
      archiveTouched = false
      distilling = false
      distillError = ''
    } else {
      if (capsule && !summaryEdited) summary = seedReturnSummary(thread, capsule)
      if (!applyTouched) applyWorktree = canApplyWorktree
      if (!archiveTouched) archiveChild = canArchiveSource
    }
  })

  function cancelDistill() {
    if (!distilling) return
    distillToken++
    distilling = false
    oncanceldistill?.()
  }

  async function runDistill() {
    if (!ondistill || distilling) return
    const token = ++distillToken
    distilling = true
    distillError = ''
    try {
      const result = await ondistill(
        `Summarize completed work, key findings, and next steps to return to parent thread “${parent.title}”`,
        thread.agent
      )
      if (token !== distillToken) return
      const next = result.brief.trim() || result.objective.trim()
      if (next) {
        summary = next
        summaryEdited = true
      }
    } catch (e) {
      if (token === distillToken) distillError = errorText(e)
    } finally {
      if (token === distillToken) distilling = false
    }
  }

  function resetSummary() {
    summary = seedReturnSummary(thread, capsule)
    summaryEdited = false
  }

  function handleClose() {
    if (distilling) cancelDistill()
    onclose()
  }

  function submit(sendNow: boolean) {
    if (!canSubmit) return
    onconfirm({
      summary: summary.trim(),
      applyWorktree: canApplyWorktree && applyWorktree,
      archiveChild: canArchiveSource && archiveChild,
      sendNow
    })
  }

  onDestroy(() => {
    if (distilling) oncanceldistill?.()
  })
</script>

{#if open}
  <Dialog title="Return to parent" onclose={handleClose} --dialog-width="600px">
    <div class="return-dialog">
      <div class="destination">
        <div class="dest-row">
          <CornerUpLeft size={15} />
          <span class="muted">Returning to</span>
          <span class="parent-agent"><AgentIcon agent={parent.agent} size={15} />{agents[parent.agent].name}</span>
          <strong class="truncate" title={parent.title}>{parent.title}</strong>
        </div>
        {#if parentBusy}
          <p class="notice" role="status">
            <Clock3 size={14} />
            <span>
              {parent.busy
                ? 'Parent thread is running — Return & send will queue this summary for the next turn.'
                : 'Parent thread has background work running — worktree changes can be applied once it finishes.'}
            </span>
          </p>
        {/if}
        {#if thread.worktree}
          <p class="worktree-meta">
            <GitBranch size={14} />
            <span class="branch truncate">{thread.worktree.branch}</span>
          </p>
        {/if}
      </div>

      <section>
        <div class="label-row">
          <label class="label" for={`${uid}-summary`}>Summary for parent</label>
          <div class="label-actions">
            {#if summaryEdited}
              <button type="button" class="link-btn" onclick={resetSummary}>Reset</button>
            {/if}
            {#if ondistill}
              {#if distilling}
                <span class="distill-status" role="status">
                  <LoaderCircle size={14} class="spin" />
                  <span>Distilling…</span>
                </span>
                <button type="button" class="ui-button compact" onclick={cancelDistill}>Cancel</button>
              {:else}
                <button type="button" class="ui-button compact" onclick={runDistill}>
                  <Sparkles size={14} />Distill
                </button>
              {/if}
            {/if}
          </div>
        </div>
        {#if distillError}
          <p class="error" role="alert"><CircleAlert size={14} /><span>{distillError}</span></p>
        {/if}
        <textarea id={`${uid}-summary`} rows="8"
          placeholder="What did this thread find or change?"
          bind:value={summary}
          oninput={() => summaryEdited = true}></textarea>
      </section>

      {#if hasUnappliedWorktree || canArchiveSource}
        <div class="options">
          {#if hasUnappliedWorktree}
            <div class="option-group">
              <label class="check">
                <input type="checkbox"
                  checked={canApplyWorktree && applyWorktree}
                  disabled={parentBusy}
                  aria-describedby={parentBusy ? `${uid}-apply-busy` : undefined}
                  onchange={e => { applyWorktree = e.currentTarget.checked; applyTouched = true }} />
                <span>Apply worktree changes to parent project first</span>
              </label>
              {#if parentBusy}
                <small id={`${uid}-apply-busy`} class="option-note">
                  Wait for the parent thread to finish before applying worktree changes.
                </small>
              {/if}
            </div>
          {/if}
          {#if canArchiveSource}
            <label class="check">
              <input type="checkbox" bind:checked={archiveChild} onchange={() => archiveTouched = true} />
              <span>Archive this thread after returning</span>
            </label>
          {/if}
        </div>
      {/if}

      <div class="actions">
        <button type="button" class="ui-button" disabled={!canSubmit} onclick={() => submit(false)}>
          Open in parent composer
        </button>
        <button type="button" class="ui-button primary" disabled={!canSubmit} onclick={() => submit(true)}>
          Return &amp; send
        </button>
      </div>
    </div>
  </Dialog>
{/if}

<style>
  .return-dialog, section, .destination, .options {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .return-dialog {
    font-size: var(--text-sm);
    line-height: 1.45;
    gap: var(--space-4);
    overflow-wrap: anywhere;
  }
  .destination {
    padding: var(--space-3);
    border-radius: var(--radius-md);
    background: var(--surface);
    border: 1px solid var(--line);
    gap: var(--space-2);
  }
  .dest-row, .parent-agent, .notice, .worktree-meta, .label-row, .label-actions, .distill-status, .error {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .dest-row { min-width: 0; flex-wrap: wrap; }
  .dest-row > :global(svg) { color: var(--accent); }
  .dest-row strong { min-width: 0; flex: 1 1 160px; font-weight: 560; color: var(--text); }
  .parent-agent { white-space: nowrap; color: var(--text); font-weight: 520; }
  .muted { color: var(--muted); }
  .notice { color: var(--warning); font-size: var(--text-sm); }
  .worktree-meta { color: var(--muted); font-family: var(--font-mono); min-width: 0; }
  .branch { min-width: 0; }
  .label-row { justify-content: space-between; flex-wrap: wrap; }
  .label { font-weight: 580; font-size: var(--text-body); }
  .label-actions { margin-left: auto; }
  .link-btn {
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-sm);
    font-size: var(--text-sm);
    color: var(--muted);
  }
  .link-btn:hover { color: var(--text); background: var(--hover); }
  .distill-status { color: var(--muted); font-size: var(--text-sm); }
  .ui-button.compact { min-height: 28px; padding: 2px 10px; }
  .error {
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 8%, transparent);
    user-select: text;
  }
  textarea {
    width: 100%;
    resize: vertical;
    min-height: 132px;
    max-height: 40dvh;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    background: var(--surface);
    border: 1px solid var(--edge);
    font-size: var(--text-body);
    line-height: 1.5;
  }
  textarea::placeholder { color: var(--muted); }
  .options {
    border-top: 1px solid var(--line);
    padding-top: var(--space-3);
    gap: var(--space-2);
  }
  .option-group {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .option-note {
    margin-left: var(--space-5);
    color: var(--muted);
    font-size: var(--text-sm);
  }
  .check {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    cursor: pointer;
  }
  .check:has(:disabled) { color: var(--muted); cursor: default; }
  .check input { margin: 3px 0 0; flex: none; }
  .check input:enabled { cursor: pointer; }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--space-2);
    padding-top: var(--space-4);
    border-top: 1px solid var(--line);
  }
  .actions button { min-height: 36px; }
</style>
