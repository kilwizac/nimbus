<script lang="ts" module>
  export interface ReturnHandoffOptions {
    summary: string
    applyWorktree: boolean
    archiveChild: boolean
    sendNow: boolean
  }
</script>

<script lang="ts">
  import { Clock3, CornerUpLeft, GitBranch } from '@lucide/svelte'
  import type { AgentId, HandoffCapsule, HandoffDistillResult } from '../../shared/bridge'
  import { agents, anyRunning, seedReturnSummary, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import Dialog from './Dialog.svelte'
  import DistillControls from './DistillControls.svelte'

  let {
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
  let distillControls = $state<DistillControls>()
  let seededKey = ''

  let parentBusy = $derived(anyRunning(parent))
  let canApplyWorktree = $derived(hasUnappliedWorktree && !parentBusy)
  let canSubmit = $derived(!!summary.trim() && !distilling)

  $effect(() => {
    const key = `${thread.id}:${parent.id}`
    if (seededKey !== key) {
      seededKey = key
      summary = seedReturnSummary(thread, capsule)
      summaryEdited = false
      applyWorktree = canApplyWorktree
      applyTouched = false
      archiveChild = canArchiveSource
      archiveTouched = false
      distillControls?.reset()
    } else {
      if (capsule && !summaryEdited) summary = seedReturnSummary(thread, capsule)
      if (!applyTouched) applyWorktree = canApplyWorktree
      if (!archiveTouched) archiveChild = canArchiveSource
    }
  })

  function applyDistill(result: HandoffDistillResult) {
    const next = result.brief.trim() || result.objective.trim()
    if (next) {
      summary = next
      summaryEdited = true
    }
  }

  function resetSummary() {
    summary = seedReturnSummary(thread, capsule)
    summaryEdited = false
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
</script>

<Dialog title="Return to parent" {onclose} --dialog-width="600px">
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
      <DistillControls
        bind:this={distillControls}
        bind:busy={distilling}
        canReset={summaryEdited}
        onreset={resetSummary}
        ondistill={ondistill ? () => ondistill(
          `Summarize completed work, key findings, and next steps to return to parent thread “${parent.title}”`,
          thread.agent
        ) : undefined}
        onapply={applyDistill}
        oncancel={oncanceldistill}
      >
        {#snippet lead()}
          <label class="label" for={`${uid}-summary`}>Summary for parent</label>
        {/snippet}
      </DistillControls>
      <textarea id={`${uid}-summary`} class="ui-field" rows="8"
        placeholder="What did this thread find or change?"
        bind:value={summary}
        oninput={() => summaryEdited = true}></textarea>
    </section>

    {#if hasUnappliedWorktree || canArchiveSource}
      <div class="options">
        {#if hasUnappliedWorktree}
          <div class="option-group">
            <label class="ui-check">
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
          <label class="ui-check">
            <input type="checkbox" bind:checked={archiveChild} onchange={() => archiveTouched = true} />
            <span>Archive this thread after returning</span>
          </label>
        {/if}
      </div>
    {/if}

    <div class="ui-dialog-actions">
      <button type="button" class="ui-button" disabled={!canSubmit} onclick={() => submit(false)}>
        Open in parent composer
      </button>
      <button type="button" class="ui-button primary" disabled={!canSubmit} onclick={() => submit(true)}>
        Return &amp; send
      </button>
    </div>
  </div>
</Dialog>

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
  }
  .dest-row, .parent-agent, .notice, .worktree-meta {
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
  .label { font-weight: 580; font-size: var(--text-body); }
  textarea { resize: vertical; min-height: 132px; max-height: 40dvh; font-size: var(--text-body); line-height: 1.5; }
  .options { border-top: 1px solid var(--line); padding-top: var(--space-3); }
  .option-group { display: flex; flex-direction: column; gap: var(--space-1); }
  .option-note { margin-left: var(--space-5); color: var(--muted); font-size: var(--text-sm); }
</style>
