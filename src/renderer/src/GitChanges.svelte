<script lang="ts">
  import { ArrowUp, Sparkles } from '@lucide/svelte'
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
  const shownFiles = 200
  const words = { added: 'Added', modified: 'Modified', deleted: 'Deleted', renamed: 'Renamed', conflicted: 'Conflict' }
  let files = $derived(status.files)
  let staged = $derived(files.filter(file => file.staged))
  let conflicts = $derived(files.some(file => file.unstaged === 'conflicted'))
  let drafting = $derived(repository.drafting?.kind === 'commit')
  let label = $derived(staged.length ? `Commit ${staged.length} ${staged.length === 1 ? 'file' : 'files'}` : 'Commit all')
  let canCommit = $derived(!!repository.message.trim() && (files.length > 0 || status.operation === 'merge') && !conflicts && !locked && !drafting)
  let viewed = $state.raw<{ path: string; diff?: string; error?: string }>()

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
  <h3>
    {#if files.length}
      <input type="checkbox" aria-label="Stage everything" checked={staged.length === files.length && files.every(file => !file.unstaged)}
        indeterminate={staged.length > 0 && !(staged.length === files.length && files.every(file => !file.unstaged))} disabled={!!locked}
        onclick={event => toggle(event, files, files.some(file => file.unstaged))} />
    {/if}
    Changes{#if files.length}<small>{files.length}</small>{/if}
  </h3>
  {#if files.length}
    <ul>
      {#each files.slice(0, shownFiles) as file (file.path)}
        {const kind = $derived(file.unstaged === 'conflicted' ? 'conflicted' : file.staged ?? file.unstaged!)}
        {const slash = $derived(file.path.lastIndexOf('/') + 1)}
        <li>
          <input type="checkbox" aria-label={'Stage ' + file.path} checked={!file.unstaged} indeterminate={!!file.staged && !!file.unstaged} disabled={!!locked}
            onclick={event => toggle(event, [file], !!file.unstaged)} />
          <button class="name" title={file.oldPath ? file.oldPath + ' → ' + file.path : file.path} onclick={() => show(file)}>
            <span class="file">{file.path.slice(slash)}</span>{#if slash}<span class="folder truncate">{file.path.slice(0, slash - 1)}</span>{/if}
          </button>
          <span class={['kind', kind]} title={words[kind]}>{words[kind][0]}<span class="spoken">{words[kind].slice(1)}</span></span>
        </li>
      {/each}
    </ul>
    {#if files.length > shownFiles}<p class="hint">And {files.length - shownFiles} more. Committing everything includes them.</p>{/if}
    {#if conflicts}<p class="hint">Resolve the conflicts, then check those files to mark them as done.</p>{/if}
  {:else}
    <p class="none">Nothing to commit.</p>
  {/if}
  {#if files.length || status.operation === 'merge'}
    <textarea aria-label="Commit message" placeholder="What changed, and why?" maxlength="100000" bind:value={repository.message} readonly={drafting}
      onkeydown={event => {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return
        event.preventDefault()
        event.stopPropagation()
        void commit()
      }}></textarea>
    <div class="actions">
      {#if drafting}
        <button class="act plain" onclick={onstop}><Sparkles size={13} />Writing… Stop</button>
      {:else if writer}
        <button class="act plain" disabled={!!repository.drafting} title={`${agents[writer].name} reads the changes and suggests a message`} onclick={draft}><Sparkles size={13} />Draft</button>
      {/if}
      <button class="act end" disabled={!canCommit} title={locked} onclick={() => commit()}>{working === 'commit' ? 'Committing…' : label}</button>
      {#if status.remote && status.branch}
        <button class="act primary" disabled={!canCommit} title={locked ?? `Commit, then push to ${status.remote}/${status.target}`} onclick={() => commit(true)}><ArrowUp size={13} />Commit and push</button>
      {/if}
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
  h3 { gap: 10px; }
  ul { max-height: 260px; margin: 0 0 10px; padding: 0; overflow-y: auto; list-style: none; scrollbar-width: thin; }
  li { display: flex; align-items: center; gap: 10px; min-height: 26px; padding-right: 6px; }
  .name { flex: 1; min-width: 0; gap: 8px; height: 26px; text-align: left; }
  .name:hover .file { text-decoration: underline; }
  .file { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .folder { flex: 1 1e6 0; min-width: 0; font-size: 12px; color: var(--muted); }
  .kind { flex: none; width: 12px; font-size: 12px; font-weight: 550; text-align: center; }
  .added { color: #7fd1a5; }
  .modified, .renamed { color: #f6c676; }
  .deleted, .conflicted { color: #f08d95; }
  .spoken { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .none { color: var(--muted); }
  pre { margin: 0; padding: 10px 14px; font: 12px/1.6 'Cascadia Code', Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 2; color: #d9dce3; background: #111318; border-radius: 8px; user-select: text; }
  pre span { display: block; margin-inline: -14px; padding-inline: 14px; }
  pre .header { color: #7d838d; }
  pre .added { background: #21403380; color: #a0edc0; }
  pre .removed { background: #49293280; color: #ffb4ba; }
</style>
