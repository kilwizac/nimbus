<script lang="ts">
  import { ArrowUpRight, ChevronDown, ChevronUp, CircleCheck, CircleMinus, CircleX, Clock3, GitMerge, Sparkles, TriangleAlert } from '@lucide/svelte'
  import {
    maxAttachments, type AgentId, type Attachment, type CheckRun, type CleanUpResult, type GitStatus, type IssueRef, type MergeMethod,
    type PullComment, type ReviewThread, type Wording
  } from '../../shared/bridge'
  import CommentEditor from './CommentEditor.svelte'
  import Markdown from './Markdown.svelte'
  import { preferences, setPreference } from './preferences.svelte'
  import type { Repository } from './repository.svelte'
  import ReviewThreadView from './ReviewThread.svelte'
  import { checkAttachment, feedbackAttachment, feedbackRequest, withIssue } from './shipping'
  import { agents } from './workspace'

  let { repository, status, locked, working, writer, issue, isolated, run, onsend, oncleaned, ondraft, onstop }: {
    repository: Repository
    status: GitStatus & { state: 'ready' }
    locked?: string
    working: string
    writer?: AgentId
    issue?: IssueRef
    isolated: boolean
    run: (action: string, work: () => Promise<unknown>) => Promise<boolean>
    onsend: (text: string, attachments?: Attachment[]) => void
    oncleaned: (result: CleanUpResult) => void
    ondraft: () => Promise<Wording | undefined>
    onstop: () => void
  } = $props()

  const api = window.nimbus
  const methodNames: Record<MergeMethod, string> = { squash: 'Squash and merge', merge: 'Create a merge commit', rebase: 'Rebase and merge' }
  const states = { open: 'Open', draft: 'Draft', merged: 'Merged' }
  let hub = $derived(repository.pull?.state === 'ready' ? repository.pull : undefined)
  let pull = $derived(hub?.pull)
  let checks = $derived(hub?.checks ?? [])
  let failed = $derived(checks.filter(check => check.state === 'failed'))
  let running = $derived(checks.filter(check => check.state === 'running').length)
  const checkLimit = 5
  const threadLimit = 2
  let allChecks = $state(false)
  let allThreads = $state(false)
  let open = $derived(pull?.threads.filter(thread => !thread.resolved) ?? [])
  let resolved = $derived(pull?.threads.filter(thread => thread.resolved) ?? [])
  // What the person wrote isn't something to act on.
  let feedback = $derived(pull?.comments.filter(comment => comment.text) ?? [])
  let path = $derived(repository.path)
  let onBase = $derived(!!status.branch && status.branch === status.base)
  let drafting = $derived(repository.drafting?.kind === 'pull')
  let bases = $state.raw<string[]>([])
  let chosenMethod = $state<MergeMethod>()
  let method = $derived(chosenMethod && hub?.methods.includes(chosenMethod) ? chosenMethod : hub?.methods[0] ?? 'merge')
  let merging = $state(false)
  let commenting = $state(false)
  let left = $derived([
    status.ahead ? status.ahead + (status.ahead === 1 ? ' commit that isn’t pushed' : ' commits that aren’t pushed') : '',
    status.files.length ? status.files.length + (status.files.length === 1 ? ' file that isn’t committed' : ' files that aren’t committed') : ''
  ].filter(Boolean).join(' and '))
  let blocked = $derived.by(() => {
    if (!pull || pull.state !== 'open') return
    switch (pull.merge) {
      case 'conflicts': return `It conflicts with ${pull.base}.`
      case 'behind': return `It has to be brought up to date with ${pull.base} first.`
      case 'blocked': return pull.review === 'changes' ? 'A reviewer asked for changes.' : pull.review === 'required' ? 'It needs an approving review.'
        : 'GitHub won’t allow it yet. A required check or review may be missing.'
      case 'checking': return 'GitHub is still working out whether it can be merged.'
    }
  })
  const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })

  async function openForm() {
    await run('form', async () => {
      const { title, body, bases: branches } = await api.pullDefaults(path)
      bases = branches
      repository.form ??= { title, body: withIssue(body, issue), base: branches[0], draft: false }
    })
  }

  // The branches aren't kept with the form.
  $effect(() => {
    if (repository.form && !bases.length) void api.pullDefaults(path).then(({ bases: branches }) => bases = branches).catch(() => {})
  })

  async function draft() {
    const wording = await ondraft()
    if (wording && repository.form) Object.assign(repository.form, { title: wording.title, body: withIssue(wording.body, issue) })
  }

  async function create(event: SubmitEvent) {
    event.preventDefault()
    const { form } = repository
    if (!form) return
    if (await run('create', () => api.createPull({ ...$state.snapshot(form), project: path }))) repository.form = undefined
    await repository.ask()
  }

  const change = async (action: string, work: () => Promise<unknown>) => {
    const done = await run(action, work)
    await repository.ask()
    return done
  }

  function sendChecks(chosen: CheckRun[]) {
    void run('checks', async () => {
      const picked = chosen.slice(0, maxAttachments)
      const logs = await Promise.all(picked.map(check => api.readCheck(path, $state.snapshot(check))))
      onsend(picked.length === 1 ? `The check “${picked[0].name}” failed. Find out why and fix it.` : `These ${picked.length} checks failed. Find out why and fix them.`,
        picked.map((check, i) => checkAttachment(check, logs[i])))
    })
  }

  function sendFeedback(threads: ReviewThread[], comments: PullComment[]) {
    if (pull) onsend(feedbackRequest(pull, threads.length + comments.length), [feedbackAttachment(pull, threads, comments)])
  }

  async function cleanUp() {
    await run('clean', async () => oncleaned(await api.cleanUp(path)))
    await repository.ask()
  }

  async function merge() {
    if (!pull) return
    const { number, head } = pull
    merging = false
    const then = preferences.cleanUp && !left
    if (!await run('merge', () => api.mergePull({ project: path, number, head, method }))) return repository.ask()
    await repository.ask()
    // A repository with a merge queue does it later.
    if (then && !locked && repository.pull?.state === 'ready' && repository.pull.pull?.state === 'merged') await cleanUp()
  }
</script>

{#snippet comment(item: PullComment)}
  <div class="comment" role="group" aria-label={'Comment from ' + item.author}>
    <p class="who"><strong>{item.author}</strong>{#if item.verdict}<span class={item.verdict}>{item.verdict === 'approved' ? 'Approved' : 'Asked for changes'}</span>{/if}<small>{day(item.at)}</small></p>
    {#if item.text}
      <div class="text"><Markdown text={item.text} /></div>
      <button class="ui-button plain" disabled={!!working} onclick={() => sendFeedback([], [item])}>Send to agent</button>
    {/if}
  </div>
{/snippet}

{#snippet page(url: string, label: string)}
  <button class="icon" aria-label={label} title={label} onclick={() => api.openPage(url).catch(() => {})}><ArrowUpRight size={16} /></button>
{/snippet}

{#snippet reveal(expanded: boolean, count: number, label: string, toggle: () => void)}
  <button class="reveal" aria-expanded={expanded} onclick={toggle}>
    {#if expanded}<ChevronUp size={14} />Show fewer {label}
    {:else}<ChevronDown size={14} />Show all {count} {label}{/if}
  </button>
{/snippet}

{#if status.remote}
  <section aria-label="Pull request">
    {#if !repository.pull}
      <h3>Pull request</h3>
      <p class={repository.problem ? 'problem' : 'none'} role="status">{repository.problem || (repository.asking ? 'Asking GitHub…' : '')}</p>
    {:else if repository.pull.state === 'no-cli'}
      <h3>Pull request</h3>
      <p class="hint">Install the GitHub CLI to open pull requests and see checks and reviews here. Then refresh.</p>
      <button class="ui-button" onclick={() => api.openPage('https://cli.github.com').catch(() => {})}>Get the GitHub CLI</button>
    {:else if repository.pull.state === 'signed-out'}
      <h3>Pull request</h3>
      <p class="hint">Sign in to the GitHub CLI to use pull requests here. Run <code>gh auth login</code> in a terminal, then refresh.</p>
    {:else if repository.pull.state === 'no-repo'}
      <h3>Pull request</h3>
      <p class="hint">Pull requests, checks and reviews work with repositories on GitHub.</p>
    {:else if pull}
      <h3><span class="ui-badge" data-tone={pull.state === 'merged' ? 'accent' : pull.state === 'open' ? 'success' : undefined}>{states[pull.state]}</span><small>#{pull.number} into {pull.base}</small>{@render page(pull.url, 'Open on GitHub')}</h3>
      <p class="title">{pull.title}</p>
      {#if pull.state === 'draft'}
        <button class="ui-button" disabled={!!working} onclick={() => change('ready', () => api.markReady(path, pull!.number))}>Mark as ready for review</button>
      {/if}
    {:else if repository.form}
      <h3>New pull request</h3>
      <form onsubmit={create}>
        <input aria-label="Title" placeholder="Title" maxlength="256" bind:value={repository.form.title} readonly={drafting} />
        <textarea aria-label="Description" placeholder="Description" maxlength="65000" bind:value={repository.form.body} readonly={drafting}></textarea>
        <label class="row">Merge into
          <select bind:value={repository.form.base}>
            {#each bases.length ? bases : [repository.form.base] as name (name)}<option>{name}</option>{/each}
          </select>
        </label>
        <label class="row"><input type="checkbox" bind:checked={repository.form.draft} />Open as a draft</label>
        <div class="actions">
          {#if drafting}
            <button type="button" class="ui-button plain" onclick={onstop}><Sparkles size={13} />Writing… Stop</button>
          {:else if writer}
            <button type="button" class="ui-button plain" disabled={!!repository.drafting} title={`${agents[writer].name} reads the changes and suggests a title and description`} onclick={draft}><Sparkles size={13} />Draft</button>
          {/if}
          <button type="button" class="ui-button end" onclick={() => { onstop(); repository.form = undefined }}>Cancel</button>
          <button class="ui-button primary" disabled={!repository.form.title.trim() || !!working || drafting}>{working === 'create' ? 'Opening…' : status.ahead || !status.published ? 'Push and open' : 'Open pull request'}</button>
        </div>
      </form>
    {:else}
      <h3>Pull request</h3>
      {#if onBase || !status.branch}
        <p class="none">Create a branch to open a pull request.</p>
      {:else if !status.commits}
        <p class="none">Commit something on this branch to open a pull request.</p>
      {:else}
        <button class="ui-button primary" disabled={!!working} onclick={openForm}>Create pull request</button>
      {/if}
    {/if}
    {#if repository.problem && repository.pull}<p class="problem" role="status">{repository.problem}</p>{/if}
  </section>

  {#if checks.length}
    <section aria-label="Checks">
      <h3>Checks <small>{checks.length}</small>
        {#if failed.length > 1}
          <button class="ui-button end" disabled={!!working} onclick={() => sendChecks(failed)}>{failed.length > maxAttachments ? `Send first ${maxAttachments} to agent` : 'Send all to agent'}</button>
        {/if}
      </h3>
      {#if failed.length || running || checks.length > checkLimit}
        <div class="counts">
          {#if failed.length}<span class="failed">{failed.length} failed</span>{/if}
          {#if running}<span class="running">{running} running</span>{/if}
          {#if checks.length > checkLimit}
            {@render reveal(allChecks, checks.length, 'checks', () => allChecks = !allChecks)}
          {/if}
        </div>
      {/if}
      <ul>
        {#each allChecks ? checks : checks.slice(0, checkLimit) as check (check.id)}
          <li>
            <span class={check.state} title={check.state}>
              {#if check.state === 'passed'}<CircleCheck size={16} />{:else if check.state === 'failed'}<CircleX size={16} />{:else if check.state === 'running'}<Clock3 size={16} />{:else}<CircleMinus size={16} />{/if}
            </span>
            <span class="name truncate" title={[check.name, check.detail].filter(Boolean).join(' · ')}>{check.name}<span class="spoken"> {check.state}</span></span>
            {#if check.state === 'failed'}<button class="ui-button" disabled={!!working} aria-label={'Send ' + check.name + ' to agent'} onclick={() => sendChecks([check])}>{working === 'checks' ? 'Reading…' : 'Send to agent'}</button>{/if}
            {#if check.url?.startsWith('https://')}{@render page(check.url, 'Open ' + check.name)}{/if}
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  {#if pull}
    <section aria-label="Review">
      <h3>Review
        {#if open.length}<small><span class="running">{open.length} open</span></small>{/if}
        {#if open.length > 1}<button class="ui-button end" disabled={!!working} onclick={() => sendFeedback(open, [])}>Send all to agent</button>{/if}
      </h3>
      {#if !pull.threads.length && !pull.comments.length}<p class="none">No comments yet.</p>{/if}
      {#if open.length > threadLimit}
        {@render reveal(allThreads, open.length, 'open threads', () => allThreads = !allThreads)}
      {/if}
      {#each open as thread, index (thread.id)}
        <div hidden={!allThreads && index >= threadLimit}>
          <ReviewThreadView {thread} busy={!!working} onreply={text => change('reply', () => api.replyToThread(path, thread.id, text))}
            onresolve={() => change('resolve', () => api.resolveThread(path, thread.id, true))} onsend={() => sendFeedback([thread], [])} />
        </div>
      {/each}
      {#each pull.comments.filter(item => item.verdict || feedback.includes(item)) as item (item.id)}{@render comment(item)}{/each}
      {#if resolved.length}
        <details>
          <summary><CircleCheck size={15} />{resolved.length} resolved</summary>
          {#each resolved as thread (thread.id)}
            <ReviewThreadView {thread} busy={!!working} onreply={text => change('reply', () => api.replyToThread(path, thread.id, text))}
              onresolve={() => change('resolve', () => api.resolveThread(path, thread.id, false))} onsend={() => sendFeedback([thread], [])} />
          {/each}
        </details>
      {/if}
      {#if commenting}
        <CommentEditor label="Comment on the pull request" placeholder="Write a comment…" action="Comment" oncancel={() => commenting = false}
          onsave={async text => { if (await change('comment', () => api.commentOnPull(path, pull!.id, text))) commenting = false }} />
      {:else}
        <div class="actions"><button class="ui-button plain" disabled={!!working} onclick={() => commenting = true}>Add a comment</button></div>
      {/if}
    </section>
  {/if}

  {#if pull?.state === 'open'}
    <section aria-label="Merge">
      <h3><GitMerge size={16} />Merge</h3>
      {#if blocked}
        <p class="warning">{blocked}</p>
        {#if pull.merge === 'conflicts' || pull.merge === 'behind'}
          <button class="ui-button" disabled={!!working} onclick={() => onsend(`Bring this branch up to date: fetch, merge ${status.remote}/${pull!.base} into it and resolve any conflicts, keeping what both sides meant to do. Commit the merge, but don’t push it.`)}>Ask the agent to fix it</button>
        {/if}
      {:else}
        {#if pull.merge === 'unstable' || hub?.result === 'failed' || hub?.result === 'running'}
          <p class="warning"><TriangleAlert size={15} />Some checks haven’t passed.{pull.merge === 'unstable' ? ' GitHub allows the merge anyway.' : ''}</p>
        {/if}
        {#if left}<p class="warning">This folder has {left}. {status.ahead + status.files.length === 1 ? 'It won’t' : 'They won’t'} be part of the merge.</p>{/if}
        <label class="row">
          <input type="checkbox" checked={preferences.cleanUp} disabled={!!left} onchange={event => setPreference('cleanUp', event.currentTarget.checked)} />
          Then delete the branch{isolated ? ' and its worktree' : ''}
        </label>
        {#if merging}
          <div class="actions" role="group" aria-label="Confirm merge">
            <span class="ask">Merge #{pull.number} into {pull.base}?</span>
            <button class="ui-button end" onclick={() => merging = false}>Cancel</button>
            <button class="ui-button primary" disabled={!!working} onclick={merge}>Merge</button>
          </div>
        {:else}
          <div class="actions">
            {#if hub && hub.methods.length > 1}
              <select aria-label="How to merge" value={method} onchange={event => chosenMethod = event.currentTarget.value as MergeMethod}>
                {#each hub.methods as item (item)}<option value={item}>{methodNames[item]}</option>{/each}
              </select>
            {/if}
            <button class="ui-button primary end" disabled={!!working} onclick={() => merging = true}>{working === 'merge' ? 'Merging…' : hub && hub.methods.length > 1 ? 'Merge' : methodNames[method]}</button>
          </div>
        {/if}
      {/if}
    </section>
  {:else if pull?.state === 'merged'}
    <section aria-label="Clean up">
      <h3><CircleCheck size={16} color="var(--success)" />Clean up</h3>
      <p class="hint">{isolated ? 'Deletes this worktree and its branch, here and on GitHub. The thread carries on in the project.' : `Switches to ${pull.base}, brings it up to date and deletes this branch, here and on GitHub.`}</p>
      <button class="ui-button" disabled={!!locked} title={locked} onclick={cleanUp}>{working === 'clean' ? 'Cleaning up…' : 'Clean up'}</button>
    </section>
  {/if}
{/if}

<style>
  .counts { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-3); font-variant-numeric: tabular-nums; margin-bottom: var(--space-1); }
  .reveal { min-height: 28px; padding-inline: 6px; margin-inline: -6px 0; border-radius: var(--radius-sm); gap: var(--space-1); font-weight: 500; color: var(--accent); }
  .counts span + .reveal { margin-left: auto; }
  .reveal:hover { background: var(--hover); }
  ul { max-height: 288px; overflow-y: auto; margin: 0; padding: 0; list-style: none; }
  li { display: flex; align-items: center; gap: var(--space-2); min-height: 36px; }
  li > span:first-child { display: flex; }
  .name { flex: 1; min-width: 0; }
  .passed, .approved, summary :global(svg) { color: var(--success); }
  .failed { color: var(--danger); }
  .running, .changes, .warning { color: var(--warning); }
  .skipped, .none { color: var(--muted); }
  .spoken { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  h3 .icon, h3 .end { margin-left: auto; }
  .title { font-size: var(--text-body); font-weight: 550; user-select: text; }
  .title + button { margin-top: var(--space-2); }
  form { display: grid; gap: var(--space-2); grid-template-columns: minmax(0, 1fr); }
  .row { display: flex; align-items: center; gap: var(--space-2); min-height: 26px; cursor: pointer; }
  .warning { display: flex; align-items: baseline; gap: var(--space-2); margin-bottom: var(--space-2); }
  .warning :global(svg) { align-self: start; margin-top: 2px; }
  .ask { flex: 1 1 140px; font-weight: 600; overflow-wrap: anywhere; }
  .comment { margin-top: var(--space-3); padding-left: var(--space-3); border-left: 2px solid var(--edge); }
  .comment .ui-button { margin: 4px 0 0 -9px; }
  .who { display: flex; align-items: center; flex-wrap: wrap; gap: var(--space-2); }
  .who small { margin-left: auto; font-size: var(--text-sm); color: var(--muted); }
  .who strong { font-weight: 600; }
  .text { max-height: 260px; overflow-y: auto; user-select: text; }
  .text :global(.markdown) { font-size: var(--text-sm); line-height: 1.5; }
  summary { padding: var(--space-2) 0; color: var(--muted); cursor: pointer; }
  summary:hover { color: var(--text); }
  summary :global(svg) { margin-right: 6px; vertical-align: -3px; }
  code { color: var(--text); }
  section :global(.note) { max-width: none; margin: 8px 0 0; }
</style>
