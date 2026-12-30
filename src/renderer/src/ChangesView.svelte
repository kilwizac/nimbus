<script lang="ts">
  import { untrack } from 'svelte'
  import { ChevronDown, ChevronUp, Columns2, LoaderCircle, RefreshCw, Rows2, X } from '@lucide/svelte'
  import type { AgentId, Changes } from '../../shared/bridge'
  import AgentIcon from './AgentIcon.svelte'
  import { countFiles, partsOf, type Note } from './changes'
  import DiffFile from './DiffFile.svelte'
  import LineNote from './LineNote.svelte'
  import { preferences, setPreference } from './preferences.svelte'
  import { startReview, stopReview } from './review'
  import { agents, duration, errorText, type Thread } from './workspace'

  let { thread, reviewers, turn = $bindable(), ontoggle, onreviewed }: {
    thread: Thread
    // Agents that can review, starting with the ones that didn't make the changes.
    reviewers: AgentId[]
    // Shows one turn instead of everything.
    turn?: string
    ontoggle: (turn: string) => Promise<void>
    onreviewed: (agent: AgentId) => void
  } = $props()

  const api = window.nimbus
  let changes = $state.raw<Changes>()
  let loading = $state(false)
  let error = $state('')
  let working = $state(false)
  let rejected = $state<{ id: string; path: string }>()
  let menu = $state<HTMLDivElement>()
  const diffs: Record<string, DiffFile | undefined> = Object.create(null)
  let currentPath: string | undefined
  let requests = 0

  let ready = $derived(changes?.state === 'ready' ? changes : undefined)
  let files = $derived(ready?.files ?? [])
  let added = $derived(files.reduce((sum, file) => sum + file.added, 0))
  let removed = $derived(files.reduce((sum, file) => sum + file.removed, 0))
  let turns = $derived(ready?.turns ?? [])
  let shown = $derived(turns.find(item => item.id === turn))
  let accepted = $derived(new Set(thread.accepted))
  let done = $derived(new Set(files.filter(file => partsOf(file).every(id => accepted.has(id)))))
  let locked = $derived(shown?.undone ? 'This turn was undone' : thread.busy ? 'Wait for the agent to finish' : working ? 'Working…' : undefined)
  let review = $derived(thread.codeReview)
  // A reviewer can find something in a file that didn't change, and a change can be gone by the time its comment is sent.
  let elsewhere = $derived.by(() => {
    const paths = new Set(files.map(file => file.path))
    const notes: Note[] = [...(review?.findings ?? []).map(finding => ({ finding })), ...(thread.comments ?? []).map(comment => ({ comment }))]
    return ready ? notes.filter(note => !paths.has((note.comment ?? note.finding).path)) : []
  })
  let isolated = $derived(!!thread.worktree)
  let shared = $derived(shown ? shown.shared : !isolated && turns.some(item => item.shared && !item.undone))

  async function load() {
    const request = ++requests
    loading = true
    try {
      const next = await api.changes({ threadId: thread.id, project: thread.project.path, turn })
      if (request !== requests) return
      changes = next
      error = ''
      if (turn && next.state === 'ready' && !next.turns.some(item => item.id === turn)) turn = undefined
    } catch (e) {
      if (request === requests) error = 'Couldn’t read the changes. ' + errorText(e)
    } finally {
      if (request === requests) loading = false
    }
  }

  $effect(() => {
    void [thread.id, thread.project.path, thread.busy, turn]
    untrack(() => {
      rejected = undefined
      void load()
    })
  })

  // One at a time, because each depends on what the last one left.
  async function run(action: () => Promise<void>) {
    if (working) return
    working = true
    error = ''
    try {
      await action()
      await load()
    } catch (e) {
      error = errorText(e)
    } finally {
      working = false
    }
  }

  function reject(path: string, hunk?: string) {
    if (!ready) return
    const { from, to } = ready
    void run(async () => {
      const id = await api.rejectChange({ threadId: thread.id, project: thread.project.path, from, to, path, hunk })
      rejected = { id, path }
    })
  }

  function restore() {
    if (!rejected) return
    const { id } = rejected
    void run(async () => {
      await api.toggleTurn(thread.id, id)
      rejected = undefined
    })
  }

  function acceptAll() {
    thread.accepted = [...new Set([...thread.accepted ?? [], ...files.flatMap(partsOf)])]
  }

  function jump(select: HTMLSelectElement) {
    diffs[select.value]?.reveal()
    select.value = ''
  }

  function unreviewed(step: 1 | -1) {
    let index = files.findIndex(file => file.path === currentPath)
    if (index < 0 && step === -1) index = 0
    for (let i = 0; i < files.length; i++) {
      index = (index + step + files.length) % files.length
      const file = files[index]
      if (!done.has(file)) {
        currentPath = file.path
        diffs[file.path]?.reveal()
        return
      }
    }
  }

  async function reviewWith(agent: AgentId) {
    menu?.hidePopover()
    if (ready && await startReview(thread, agent, ready)) onreviewed(agent)
  }

  let now = $state(Date.now())
  $effect(() => {
    if (!review?.running) return
    now = Date.now()
    const timer = setInterval(() => now = Date.now(), 1000)
    return () => clearInterval(timer)
  })
</script>

<svelte:window onfocus={() => { if (!working) void load() }} />

<div class={['changes', { isolated }]} role="region" aria-label="Changes">
  <div class="toolbar">
    <select aria-label="Show changes from" value={turn ?? ''} onchange={event => { currentPath = undefined; turn = event.currentTarget.value || undefined }}>
      <option value="">All changes</option>
      {#each turns.toReversed() as item (item.id)}
        <option value={item.id}>{(item.undone ? 'Undone: ' : '') + (item.label || 'Message with attachments')}</option>
      {/each}
    </select>
    {#if files.length}
      <span class="counts">
        {#if files.length > 1}
          <select class="jump" aria-label="Jump to file" title="Jump to file" value="" onchange={event => jump(event.currentTarget)}
            onkeydown={event => { if (event.key === 'Escape' && event.currentTarget.matches(':open')) event.stopPropagation() }}>
            <option value="" disabled hidden>{countFiles(files.length)}</option>
            {#each files as file (file.path)}
              <option value={file.path}>{file.path}{done.has(file) ? ' · Accepted' : ''}</option>
            {/each}
          </select>
        {:else}
          {countFiles(files.length)}
        {/if}
        {#if added || !removed}<ins>+{added.toLocaleString()}</ins>{/if}
        {#if removed}<del>−{removed.toLocaleString()}</del>{/if}
        {#if done.size}<span class="accepted">{done.size === files.length ? 'All' : done.size} accepted</span>{/if}
        {#if files.length > 1}
          <span class="navigate">
            <button type="button" class="icon" disabled={done.size === files.length} aria-label="Previous unreviewed file" title="Previous unreviewed file" onclick={() => unreviewed(-1)}><ChevronUp size={17} /></button>
            <button type="button" class="icon" disabled={done.size === files.length} aria-label="Next unreviewed file" title="Next unreviewed file" onclick={() => unreviewed(1)}><ChevronDown size={17} /></button>
          </span>
        {/if}
      </span>
    {/if}
    <div class="buttons">
      {#if shown}
        <button type="button" class="act" disabled={thread.busy || working} title={thread.busy ? 'Wait for the agent to finish' : undefined}
          onclick={() => run(() => ontoggle(shown.id))}>{shown.undone ? 'Redo turn' : 'Undo turn'}</button>
      {/if}
      {#if done.size < files.length}
        <button type="button" class="act" disabled={!!locked} title={locked} onclick={acceptAll}>Accept all</button>
      {/if}
      {#if files.length && reviewers.length}
        <button type="button" class="ui-button reviewer" disabled={review?.running || thread.busy} title={thread.busy ? 'Wait for the agent to finish' : 'Ask an agent to look for problems'}
          popovertarget={reviewers.length > 1 ? 'review-menu' : undefined}
          onclick={() => { if (reviewers.length === 1) void reviewWith(reviewers[0]) }}>
          {reviewers.length === 1 ? 'Review with ' + agents[reviewers[0]].name : 'Review with…'}
        </button>
        <div id="review-menu" class="menu ui-popover" popover="auto" role="group" aria-label="Review with" bind:this={menu}>
          {#each reviewers as agent (agent)}
            <button type="button" onclick={() => reviewWith(agent)}><AgentIcon {agent} size={15} />{agents[agent].name}
              {#if agent === thread.agent}<small>New session</small>{/if}</button>
          {/each}
        </div>
      {/if}
      <button type="button" class="icon" aria-label="Side by side" title="Side by side" aria-pressed={preferences.splitDiff}
        onclick={() => setPreference('splitDiff', !preferences.splitDiff)}>
        {#if preferences.splitDiff}<Columns2 size={16} />{:else}<Rows2 size={16} />{/if}
      </button>
      <button type="button" class="icon" aria-label="Refresh" title="Refresh" disabled={loading} onclick={load}><RefreshCw size={15} class={loading ? 'spin' : ''} /></button>
    </div>
  </div>

  {#if error || rejected || review}
    <div class="status">
      {#if error}<p class="problem" role="alert">{error}</p>{/if}
      {#if rejected}
        <p class="strip" role="status">Rejected a change in {rejected.path}. <button type="button" disabled={working || thread.busy} onclick={restore}>Undo</button></p>
      {/if}
      {#if review}
        <div class="review" role="group" aria-label={'Review by ' + agents[review.agent].name}>
          {#if review.running}
            <LoaderCircle class="spin" size={16} />
            <p>{agents[review.agent].name} is reviewing these changes…</p>
            <span class="duration">{duration(Math.max(0, now - review.at))}</span>
            <button type="button" class="act stop" onclick={() => stopReview(thread)}>Stop</button>
          {:else}
            <AgentIcon agent={review.agent} size={17} />
            <div aria-live="polite">
              {#if review.error}<p class="problem" role="alert">{review.error}</p>
              {:else}
                <p><strong class="ui-badge" data-tone={review.findings.length ? 'warning' : 'success'}>{review.findings.length ? review.findings.length + (review.findings.length === 1 ? ' finding' : ' findings') : 'No open findings'}</strong>{review.summary ? ' · ' + review.summary : ''}</p>
              {/if}
            </div>
            <button type="button" class="icon" aria-label="Close review" title="Close review" onclick={() => thread.codeReview = undefined}><X size={14} /></button>
          {/if}
        </div>
      {/if}
    </div>
  {/if}

  <div class="list" onfocusin={event => { if (event.target instanceof Element) currentPath = event.target.closest<HTMLElement>('[data-path]')?.dataset.path }}>
    {#if elsewhere.length}
      <section aria-label="In other files">
        {#each elsewhere as note ((note.comment ?? note.finding).id)}<LineNote {note} {thread} where="file" />{/each}
      </section>
    {/if}
    {#if changes?.state === 'none'}
      <div class="nothing ui-empty">
        <h2>This folder isn’t in a Git repository</h2>
        <p>Nimbus uses Git to keep track of what each turn changes. Run <code>git init</code> here, and changes from your next message will show up.</p>
      </div>
    {:else if ready && !files.length}
      <div class="nothing ui-empty">
        <h2>{shown ? 'Nothing to show for this turn' : 'No changes'}</h2>
        <p>{thread.busy ? 'The agent hasn’t changed any files yet.' : 'When an agent edits files in this thread, the changes show up here.'}</p>
      </div>
    {/if}
    {#if ready}
      {#each files as file (file.path)}
        <DiffFile bind:this={diffs[file.path]} {file} {thread} from={ready.from} to={ready.to} split={preferences.splitDiff} {locked} onreject={hunk => reject(file.path, hunk)} />
      {/each}
      {#if files.length || ready.skipped.length}
        <div class="about">
          {#if thread.busy}<p>The agent is still working. Refresh to see its latest changes.</p>{/if}
          {#if shared}<p>Another thread was working in this folder at the same time, so some of these changes may be its own.</p>
          {:else if !isolated && files.length}<p>Edits you made to these files while the agent was working are included.</p>{/if}
          {#if ready.skipped.length}<p>New files over 10 MB aren’t tracked: {ready.skipped.slice(0, 5).join(', ')}{ready.skipped.length > 5 ? ` and ${ready.skipped.length - 5} more` : ''}</p>{/if}
        </div>
      {/if}
    {/if}
  </div>
</div>

<style>
  .changes { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .toolbar { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; padding: 0 18px 10px; }
  .isolated .toolbar { padding-top: 10px; }
  .status { flex: none; display: grid; gap: 8px; max-height: 35%; overflow-y: auto; padding: 0 18px 10px; }
  select {
    min-width: 0;
    max-width: 260px;
    height: 32px;
    padding: 0 6px;
    font-size: var(--text-sm);
    background: var(--surface);
    border: 1px solid var(--edge);
    border-radius: var(--radius-md);
    text-overflow: ellipsis;
  }
  .toolbar > select { flex: 1 1 110px; }
  .counts { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: var(--text-sm); color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .accepted { margin-left: var(--space-1); color: var(--success); }
  .navigate { display: flex; border-left: 1px solid var(--line); margin-left: var(--space-1); padding-left: var(--space-1); }
  .jump, .jump::picker(select) { appearance: base-select; }
  .jump { field-sizing: content; align-items: center; padding: 0 4px; gap: 4px; font: inherit; background: none; border-color: transparent; }
  .jump:hover, .jump:open { color: var(--text); background: var(--hover); }
  .jump::picker(select) {
    position-area: bottom span-right;
    max-width: min(520px, 100% - 16px);
    max-height: min(320px, 100% - 16px);
    overscroll-behavior: contain;
  }
  .jump option::checkmark { display: none; }
  .jump option:not([hidden]) { min-height: 28px; padding: 4px 8px; border-radius: 6px; white-space: normal; overflow-wrap: anywhere; cursor: pointer; }
  .jump option:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  ins, del { text-decoration: none; font-weight: 550; }
  ins { color: var(--success); }
  del { color: var(--danger); }
  .buttons { display: flex; align-items: center; flex-wrap: wrap; justify-content: flex-end; gap: var(--space-1); margin-left: auto; }
  .act { flex: none; height: 30px; padding: 0 9px; border-radius: var(--radius-md); font-size: var(--text-sm); white-space: nowrap; }
  .act:hover:enabled { background: var(--hover); }
  .stop { color: var(--danger); }
  .act:disabled, .icon:disabled { opacity: .45; cursor: default; }
  .icon[aria-pressed="true"] { color: var(--accent); background: var(--selected); }
  .reviewer { anchor-name: --review-menu; }
  .menu {
    inset: auto;
    position-anchor: --review-menu;
    position-area: bottom span-left;
  }
  .menu, .jump::picker(select) {
    min-width: 190px;
    margin: 6px 0;
    padding: 4px;
    font-size: var(--text-sm);
  }
  .jump::picker(select) {
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--edge);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-popover);
  }
  .menu button { width: 100%; min-height: 32px; gap: 10px; padding: 4px 8px; border-radius: 6px; }
  .menu button:hover, .jump option:hover { background: var(--hover); }
  .menu small { margin-left: auto; font-size: var(--text-sm); color: var(--muted); }
  .list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: var(--space-3); padding: 0 18px 16px; scrollbar-gutter: stable; }
  .list > :global(*) { flex: none; }
  .list:focus-within > :global(:not(:focus-within)) { overflow-anchor: none; }
  p { font-size: var(--text-sm); line-height: 1.5; }
  .problem { color: var(--danger); overflow-wrap: anywhere; user-select: text; }
  .strip { color: var(--muted); overflow-wrap: anywhere; }
  .strip button { display: inline; color: var(--accent); }
  .strip button:hover:enabled { text-decoration: underline; }
  .review { display: flex; align-items: center; gap: 10px; padding: 6px 8px 6px 12px; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius-md); }
  .review > div, .review > p { flex: 1; min-width: 0; user-select: text; overflow-wrap: anywhere; }
  .duration { font-size: var(--text-sm); color: var(--muted); font-variant-numeric: tabular-nums; }
  section { margin: -6px -12px 0; }
  .nothing { max-width: 420px; margin: auto; }
  .nothing h2 { margin-bottom: 6px; font-size: var(--text-heading); font-weight: 550; color: var(--text); }
  code { color: var(--text); }
  .about { color: var(--muted); overflow-wrap: anywhere; }
</style>
