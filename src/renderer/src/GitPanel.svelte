<script lang="ts">
  import { ArrowDown, ArrowUp, GitBranch, GitBranchPlus, RefreshCw, X } from '@lucide/svelte'
  import type { AgentId, Attachment, CleanUpResult, DraftRequest, IssueRef, Wording } from '../../shared/bridge'
  import GitChanges from './GitChanges.svelte'
  import PullRequestView from './PullRequestView.svelte'
  import type { Repository } from './repository.svelte'
  import { errorText } from './workspace'

  let { repository, busy, writer, about, issue, branchHint, isolated, onsend, oncleaned, onclose }: {
    repository: Repository
    // An agent is working in the folder.
    busy: boolean
    // The agent that drafts messages.
    writer?: AgentId
    // What the open thread is about.
    about?: string
    issue?: IssueRef
    branchHint?: string
    // The folder is a worktree that Nimbus made.
    isolated: boolean
    onsend: (text: string, attachments?: Attachment[]) => void
    oncleaned: (result: CleanUpResult) => void
    onclose: () => void
  } = $props()

  const api = window.nimbus
  let working = $state('')
  let error = $state('')
  let naming = $state(false)
  let name = $state('')
  let closeButton: HTMLButtonElement
  let status = $derived(repository.status?.state === 'ready' ? repository.status : undefined)
  let locked = $derived(busy ? 'Wait for the agent to finish' : working ? 'Working…' : undefined)

  // One thing at a time, because each changes what the next one starts from.
  async function run(action: string, work: () => Promise<unknown>) {
    if (working) return false
    working = action
    error = ''
    try {
      await work()
      return true
    } catch (e) {
      error = errorText(e)
      return false
    } finally {
      working = ''
      void repository.read()
    }
  }

  async function draft(kind: DraftRequest['kind'], hint?: string): Promise<Wording | undefined> {
    if (!writer || repository.drafting) return
    const id = crypto.randomUUID()
    repository.drafting = { id, kind }
    error = ''
    try {
      const wording = await api.writeDraft({ id, kind, project: repository.path, agent: writer, about: [about, hint].filter(Boolean).join('\n\n').slice(0, 20_000) || undefined })
      return repository.drafting?.id === id ? wording : undefined
    } catch (e) {
      if (repository.drafting?.id === id) error = errorText(e)
    } finally {
      if (repository.drafting?.id === id) repository.drafting = undefined
    }
  }

  function stopDraft() {
    if (!repository.drafting) return
    void api.cancelDraft(repository.drafting.id).catch(() => {})
    repository.drafting = undefined
  }

  async function createBranch(event: SubmitEvent) {
    event.preventDefault()
    if (await run('branch', () => api.createBranch(repository.path, name))) naming = false
  }

  export function focus() {
    closeButton.focus()
  }

  function key(event: KeyboardEvent) {
    // Esc would also stop the agent.
    if (event.key !== 'Escape' || event.isComposing) return
    event.stopPropagation()
    if (naming || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) {
      naming = false
      focus()
    } else onclose()
  }

  const commits = (count: number) => count + (count === 1 ? ' commit' : ' commits')
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<aside class="git" aria-label="Git" onkeydown={key}>
  <header>
    <GitBranch size={15} />
    <h2 class="truncate" title={status?.branch}>{status ? status.branch ?? 'No branch checked out' : 'Git'}</h2>
    {#if status?.head}
      <button class="icon" aria-label="New branch" title="New branch" disabled={!!locked} onclick={() => {
        name = branchHint ?? ''
        naming = !naming
      }}><GitBranchPlus size={16} /></button>
    {/if}
    <button class="icon" aria-label="Refresh" title="Refresh" disabled={repository.asking}
      onclick={() => { void repository.fetch(true); void repository.ask() }}><RefreshCw size={15} class={repository.asking ? 'spin' : ''} /></button>
    <button class="icon" aria-label="Close Git panel" title="Close" bind:this={closeButton} onclick={onclose}><X size={16} /></button>
  </header>

  <div class="body">
    {#if error}<p class="problem" role="alert">{error}</p>{/if}
    {#if naming}
      <form onsubmit={createBranch}>
        <!-- svelte-ignore a11y_autofocus -->
        <input autofocus aria-label="Branch name" placeholder="Name of the new branch" maxlength="200" spellcheck="false" bind:value={name} />
        <button class="act primary" disabled={!name.trim() || !!locked}>Create branch</button>
      </form>
    {/if}

    {#if status}
      {#if status.operation}
        <p class="hint">A {status.operation} is in progress. {status.operation === 'rebase' ? 'Finish it in a terminal, or ask the agent to.' : 'Resolve any conflicts, stage the files and commit to finish it.'}</p>
      {:else if !status.remote}
        <p class="hint">This repository has no remote, so there’s nowhere to push to yet.</p>
      {:else if status.branch && (status.ahead || status.behind)}
        <div class="sync">
          <span>
            {#if status.ahead}{commits(status.ahead)} to push{/if}{#if status.ahead && status.behind}, {/if}{#if status.behind}{commits(status.behind)} to pull{/if}
          </span>
          {#if status.behind}
            <button class="act" disabled={!!locked} title={locked} onclick={() => run('pull', () => api.pull(repository.path))}><ArrowDown size={13} />{working === 'pull' ? 'Pulling…' : 'Pull'}</button>
          {/if}
          {#if status.ahead}
            <button class="act" disabled={!!working} onclick={() => run('push', () => api.push(repository.path))}><ArrowUp size={13} />{working === 'push' ? 'Pushing…' : 'Push'}</button>
          {/if}
        </div>
      {/if}
      <GitChanges {repository} {status} {locked} {working} {writer} {run} ondraft={hint => draft('commit', hint)} onstop={stopDraft} />
      <PullRequestView {repository} {status} {locked} {working} {writer} {issue} {isolated} {run} {onsend} {oncleaned}
        ondraft={() => draft('pull')} onstop={stopDraft} />
    {/if}
  </div>
</aside>

<style>
  .git { display: flex; flex-direction: column; flex: none; width: 390px; min-height: 0; background: #14161a; border-left: 1px solid var(--line); font-size: 13px; }
  header { display: flex; align-items: center; gap: 4px; flex: none; height: 62px; padding: 0 12px 0 18px; }
  header > :global(svg) { margin-right: 6px; color: var(--muted); }
  h2 { flex: 1; font-size: 14px; font-weight: 550; user-select: text; }
  .body { flex: 1; min-height: 0; overflow-y: auto; scrollbar-gutter: stable; padding: 0 8px 20px 18px; }
  .sync { display: flex; align-items: center; gap: 6px; margin-bottom: 14px; color: var(--muted); }
  .sync span { flex: 1; }
  form { display: flex; gap: 6px; margin-bottom: 14px; }
  form input { flex: 1; min-width: 0; }
  button:disabled { opacity: .45; cursor: default; }
  /* Shared with the parts of the panel. */
  .git :global(section) { padding: 14px 0; border-top: 1px solid var(--line); }
  .git :global(h3) { display: flex; align-items: center; gap: 8px; min-height: 24px; margin: 0 0 6px; font-size: 13px; font-weight: 550; }
  .git :global(h3 small) { font-size: 12px; font-weight: 400; color: var(--muted); font-variant-numeric: tabular-nums; }
  .git :global(p) { font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
  .git :global(.hint) { margin-bottom: 12px; color: var(--muted); }
  .git :global(.problem) { max-height: 220px; margin-bottom: 12px; padding: 8px 11px; overflow-y: auto; white-space: pre-wrap; user-select: text; color: #ffb8b8; background: #2a1d20; border: 1px solid #5b373c; border-radius: 9px; }
  .git :global(:where(textarea, input:not([type="checkbox"]), select)) {
    padding: 7px 10px;
    font: inherit;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--edge);
    border-radius: 8px;
  }
  .git :global(textarea) { display: block; width: 100%; field-sizing: content; min-height: 62px; max-height: 260px; line-height: 1.5; resize: none; scrollbar-width: thin; }
  .git :global(form textarea) { min-height: 120px; }
  .git :global(select) { min-width: 0; max-width: 220px; height: 28px; padding: 0 6px; }
  .git :global(:is(textarea, input:not([type="checkbox"])):focus-visible) { outline: none; border-color: #798bb6; }
  .git :global(input[type="checkbox"]) { flex: none; width: 14px; height: 14px; margin: 0; accent-color: var(--accent); cursor: pointer; }
  .git :global(.act) { flex: none; gap: 5px; height: 28px; padding: 0 10px; border-radius: 7px; font-size: 13px; white-space: nowrap; background: var(--surface); border: 1px solid var(--edge); }
  .git :global(.act:hover:enabled) { background: #2a2d34; border-color: #4a4f5a; }
  .git :global(.act.plain) { color: var(--muted); background: none; border-color: transparent; }
  .git :global(.act.plain:hover:enabled) { color: var(--text); background: #ffffff0f; }
  .git :global(.act.primary) { font-weight: 550; color: #131824; background: var(--accent); border-color: transparent; }
  .git :global(.act.primary:hover:enabled) { background: #bfd0ff; }
  .git :global(.act:disabled) { opacity: .45; cursor: default; }
  .git :global(.actions) { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
  .git :global(.actions .end) { margin-left: auto; }
  @media (max-width: 900px) {
    .git { position: absolute; z-index: 2; inset: 0 0 0 auto; box-shadow: -12px 0 40px #0007; }
  }
  @media (max-height: 720px) {
    header { height: 50px; }
  }
</style>
