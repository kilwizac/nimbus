<script lang="ts">
  import { tick } from 'svelte'
  import { ArrowUp, Check, ChevronDown, GitCommitHorizontal, ListFilter, LoaderCircle, Sparkles } from '@lucide/svelte'
  import type { AgentId, GitFile, GitStatus, Wording } from '../../shared/bridge'
  import { diffLines } from './attachments'
  import Dialog from './Dialog.svelte'
  import type { Repository } from './repository.svelte'
  import { agents, errorText } from './workspace'

  let { repository, status, locked, working, writer, run, ondraft, onstop }: {
    repository: Repository
    status: GitStatus & { state: 'ready' }
    // Why nothing can be changed right now.
    locked?: string
    working: string
    writer?: AgentId
    run: (action: string, work: () => Promise<unknown>) => Promise<boolean>
    ondraft: (hint: string) => Promise<Wording | undefined>
    onstop: () => void
  } = $props()

  const api = window.nimbus
  const pageSize = 200
  const words = { added: 'Added', modified: 'Modified', deleted: 'Deleted', renamed: 'Renamed', conflicted: 'Conflict' }
  let list = $state<HTMLUListElement>()
  let query = $state('')
  let shown = $state(pageSize)
  let files = $derived(status.files)
  let filter = $derived(query.trim().toLowerCase())
  let matching = $derived(filter ? files.filter(file => file.path.toLowerCase().includes(filter) || file.oldPath?.toLowerCase().includes(filter)) : files)
  let visible = $derived(matching.slice(0, shown))
  let staged = $derived(files.filter(file => file.staged))
  let allStaged = $derived(staged.length === files.length && files.every(file => !file.unstaged))
  let commitCount = $derived(staged.length || files.length)
  let fileCount = $derived(`${commitCount} ${commitCount === 1 ? 'file' : 'files'}`)
  let hidden = $derived(commitCount - (staged.length ? visible.filter(file => file.staged).length : visible.length))
  let scopeId = $derived(files.length && (staged.length || filter || matching.length > shown) ? 'commit-scope' : undefined)
  let conflicts = $derived(files.some(file => file.unstaged === 'conflicted'))
  let drafting = $derived(repository.drafting?.kind === 'commit')
  let label = $derived(staged.length ? `Commit ${fileCount}` : 'Commit all')
  let canCommit = $derived(!!repository.message.trim() && (files.length > 0 || status.operation === 'merge') && !conflicts && !locked && !drafting)
  let viewed = $state.raw<{ path: string; diff?: string; error?: string }>()

  $effect(() => {
    if (files.length) return
    query = ''
    shown = pageSize
  })

  async function showMore() {
    const next = shown
    shown += pageSize
    await tick()
    list?.children[next]?.querySelector('button')?.focus()
  }

  // The box shows what Git says, so it changes once Git has.
  function toggle(event: MouseEvent, chosen: GitFile[], on: boolean) {
    event.preventDefault()
    // Git has nothing left to add for a file that's already staged.
    const paths = on ? chosen.filter(file => file.unstaged).map(file => file.path)
      : chosen.flatMap(file => [file.path, ...(file.oldPath ? [file.oldPath] : [])])
    void run('stage', () => api.stageFiles(repository.path, paths, on)).then(() => repository.read())
  }

  async function show(file: GitFile) {
    const { path } = file
    viewed = { path }
    const next = await api.fileDiff(repository.path, $state.snapshot(file)).then(diff => ({ path, diff }), e => ({ path, error: errorText(e) }))
    if (viewed?.path === path) viewed = next
  }

  async function commit(push = false) {
    if (!canCommit) return
    const paths = staged.length || !files.length ? undefined : files.map(file => file.path)
    const done = await run('commit', () => api.commit(repository.path, repository.message.trim(), paths))
    if (!done) return
    repository.message = ''
    if (push) await run('push', () => api.push(repository.path))
  }

  async function draft() {
    const wording = await ondraft(repository.message)
    if (wording) repository.message = [wording.title, wording.body].filter(Boolean).join('\n\n')
  }
</script>

<section aria-label="Uncommitted changes">
  <div class="heading">
    <h3>
      {#if filter}
        <ListFilter size={14} />
      {:else if files.length}
        <input type="checkbox" aria-label="Stage everything" title={locked ?? (allStaged ? 'Unstage everything' : 'Stage everything')}
          checked={allStaged} indeterminate={staged.length > 0 && !allStaged} disabled={!!locked}
          onclick={event => toggle(event, files, files.some(file => file.unstaged))} />
      {/if}
      Changes{#if files.length}<small role="status">{filter ? `${matching.length} of ` : ''}{files.length}</small>{/if}
    </h3>
    {#if files.length > 10 || query}
      <input type="search" aria-label="Filter changed files" placeholder="Filter by path…" spellcheck="false" bind:value={query}
        oninput={() => { shown = pageSize; list?.scrollTo(0, 0) }}
        onkeydown={event => { if (event.key === 'Escape' && query) event.stopPropagation() }} />
    {/if}
  </div>
  {#if matching.length}
    <ul bind:this={list}>
      {#each visible as file (file.path)}
        {const kind = $derived(file.unstaged === 'conflicted' ? 'conflicted' : file.staged ?? file.unstaged!)}
        {const slash = $derived(file.path.lastIndexOf('/') + 1)}
        <li class={{ staged: !!file.staged }}>
          <input type="checkbox" aria-label={'Stage ' + file.path} checked={!file.unstaged} indeterminate={!!file.staged && !!file.unstaged} disabled={!!locked}
            onclick={event => toggle(event, [file], !!file.unstaged)} />
          <button class="name" title={file.oldPath ? file.oldPath + ' → ' + file.path : file.path} onclick={() => show(file)}>
            <span class="file">{file.path.slice(slash)}</span>{#if slash}<span class="folder truncate">{file.path.slice(0, slash - 1)}</span>{/if}
          </button>
          <span class={['kind', kind]} title={words[kind]}>{words[kind][0]}<span class="spoken">{words[kind].slice(1)}</span></span>
        </li>
      {/each}
    </ul>
    {#if matching.length > shown}
      <button class="more" onclick={showMore}><ChevronDown size={15} />Show more ({matching.length - shown})</button>
    {/if}
  {:else if files.length}
    <p class="ui-empty">No matching files.</p>
  {:else}
    <p class="none clean"><Check size={15} />Nothing to commit.</p>
  {/if}
  {#if conflicts}<p class="hint">Resolve the conflicts, then check those files to mark them as done.</p>{/if}
  {#if scopeId}
    <p class="scope" id={scopeId}>
      <GitCommitHorizontal size={16} />
      <span>Next commit: <strong>{staged.length ? 'staged' : 'all'} changes in {fileCount}</strong>{#if hidden}<span class="hidden">{` (${hidden} hidden)`}</span>{/if}.</span>
    </p>
  {/if}
  {#if files.length || status.operation === 'merge'}
    <textarea aria-label="Commit message" aria-describedby={scopeId} placeholder="What changed, and why?" maxlength="100000" bind:value={repository.message} readonly={drafting}
      onkeydown={event => {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
        event.preventDefault()
        event.stopPropagation()
        void commit()
      }}></textarea>
    <div class="actions">
      {#if drafting}
        <button class="ui-button plain" aria-label="Writing… Stop" title="Stop writing" onclick={onstop}><LoaderCircle class="spin" size={14} />Stop</button>
      {:else if writer}
        <button class="ui-button plain" disabled={!!repository.drafting} title={`${agents[writer].name} reads the changes and suggests a message`} onclick={draft}><Sparkles size={13} />Draft</button>
      {/if}
      <div class="end">
        <button class="ui-button" disabled={!canCommit} aria-describedby={scopeId} title={locked} onclick={() => commit()}>{working === 'commit' ? 'Committing…' : label}</button>
        {#if status.remote && status.branch}
          <button class="ui-button primary" disabled={!canCommit} aria-describedby={scopeId} title={locked ?? `Commit, then push to ${status.remote}/${status.target}`} onclick={() => commit(true)}><ArrowUp size={13} />Commit and push</button>
        {/if}
      </div>
    </div>
  {/if}
</section>

{#if viewed}
  <div role="presentation" onkeydown={event => event.stopPropagation()}>
    <Dialog title={viewed.path} onclose={() => viewed = undefined} --dialog-width="860px">
      {#if viewed.error}<p class="problem">{viewed.error}</p>
      {:else if viewed.diff === undefined}<p class="none" role="status">Reading…</p>
      {:else if !viewed.diff.trim()}<p class="none">Nothing to show for this file.</p>
      {:else}<pre>{#each diffLines(viewed.diff.trimEnd()).runs as run (run)}<span class={run.type}>{run.text}</span>{/each}</pre>{/if}
    </Dialog>
  </div>
{/if}

<style>
  .heading { display: flex; justify-content: space-between; gap: 10px; }
  h3 { gap: 10px; white-space: nowrap; min-height: 30px; }
  input[type="search"] { width: 164px; min-width: 0; height: 30px; }
  .more { gap: var(--space-1); padding: var(--space-1) 0; margin-bottom: var(--space-2); font-weight: 500; color: var(--accent); }
  .more:hover { text-decoration: underline; }
  ul { max-height: 256px; margin: 0 0 var(--space-2) -6px; padding: 0; overflow-y: auto; list-style: none; }
  li { display: flex; align-items: center; gap: 10px; min-height: 32px; padding-inline: 6px; border-radius: var(--radius-sm); }
  li:hover { background: var(--hover); }
  li.staged { background: var(--selected); }
  .name { flex: 1; min-width: 0; gap: var(--space-2); height: 30px; text-align: left; }
  .name:hover .file { text-decoration: underline; }
  .file { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-weight: 500; }
  .folder { flex: 1 1 0; min-width: 0; color: var(--muted); }
  .kind { flex: none; width: 16px; font-weight: 600; text-align: center; }
  .added, .clean :global(svg) { color: var(--success); }
  .modified, .renamed, .hidden { color: var(--warning); }
  .deleted, .conflicted { color: var(--danger); }
  .spoken { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .none { color: var(--muted); }
  .clean, .scope { display: flex; align-items: center; gap: var(--space-2); }
  .scope { margin-bottom: var(--space-3); color: var(--muted); font-variant-numeric: tabular-nums; }
  .scope :global(svg) { color: var(--accent); }
  .end { display: flex; gap: 6px; }
  strong { font-weight: 500; color: var(--text); }
  pre { margin: 0; padding: 10px 14px; font: var(--text-sm)/1.6 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 2; color: var(--text); background: var(--canvas); border-radius: var(--radius-md); user-select: text; }
  pre span { display: block; margin-inline: -14px; padding-inline: 14px; }
  pre .header { color: var(--muted); }
  pre .added { background: var(--diff-add); }
  pre .removed { background: var(--diff-remove); color: var(--danger); }
</style>
