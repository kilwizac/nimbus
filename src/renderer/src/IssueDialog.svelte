<script lang="ts">
  import { ArrowLeft, ArrowUpRight, CircleAlert, CircleDot, GitBranch, LoaderCircle, Search } from '@lucide/svelte'
  import { trackers, type AgentId, type IssueDetails, type IssueList, type IssueSummary, type Tracker } from '../../shared/bridge'
  import AgentIcon from './AgentIcon.svelte'
  import { agents, errorText } from './workspace'

  let { project, agent, available, canIsolate, onstart, onsettings }: {
    project: string
    agent: AgentId
    // The agent can be started.
    available: boolean
    // The project has a commit to make a worktree from.
    canIsolate: boolean
    // Works in a new worktree on that branch, or in the project without one.
    onstart: (issue: IssueDetails, branch?: string) => Promise<void>
    onsettings: () => void
  } = $props()

  const api = window.nimbus
  const names = Object.keys(trackers) as Tracker[]
  let tracker = $state<Tracker>(names.find(name => name === localStorage.getItem('issue-tracker')) ?? 'github')
  let query = $state('')
  let list = $state.raw<IssueList>()
  let loading = $state(false)
  let error = $state('')
  let chosen = $state.raw<IssueSummary>()
  let issue = $state.raw<IssueDetails>()
  let isolate = $state(true)
  let branch = $state('')
  let starting = $state(false)
  let requests = 0

  async function load(request: number) {
    try {
      const next = await api.issues(project, tracker, query.trim())
      if (request === requests) list = next
    } catch (e) {
      if (request === requests) error = errorText(e)
    } finally {
      if (request === requests) loading = false
    }
  }

  $effect(() => {
    void [tracker, query]
    const request = ++requests
    loading = true
    list = undefined
    error = ''
    // Wait for a pause in typing.
    const timer = setTimeout(() => load(request), query ? 350 : 0)
    return () => clearTimeout(timer)
  })

  function choose(next: Tracker) {
    if (next === tracker) return
    tracker = next
    localStorage.setItem('issue-tracker', next)
  }

  async function open(item: IssueSummary) {
    chosen = item
    issue = undefined
    error = ''
    try {
      const details = await api.issue(project, item.tracker, item.key)
      if (chosen !== item) return
      issue = details
      branch = details.branch
    } catch (e) {
      if (chosen === item) error = errorText(e)
    }
  }

  async function start(event: SubmitEvent) {
    event.preventDefault()
    if (!issue || starting) return
    starting = true
    error = ''
    try {
      await onstart(issue, canIsolate && isolate ? branch.trim() : undefined)
    } catch (e) {
      error = errorText(e)
    } finally {
      starting = false
    }
  }
</script>

{#if chosen}
  <form onsubmit={start}>
    <div class="top">
      <button type="button" class="back" disabled={starting} onclick={() => { chosen = undefined; error = '' }}><ArrowLeft size={15} />Issues</button>
      <button type="button" class="back" onclick={() => chosen && api.openPage(chosen.url).catch(() => {})}>Open in {trackers[chosen.tracker]}<ArrowUpRight size={14} /></button>
    </div>
    <h3><span>{chosen.key}</span> {chosen.title}</h3>
    {#if error}<p class="problem" role="alert"><CircleAlert size={16} />{error}</p>{/if}
    {#if issue}
      <pre>{issue.text}</pre>
      {#if canIsolate}
        <div class="location">
          <label class="check"><input type="checkbox" bind:checked={isolate} disabled={starting} />
            <span>Work in a new worktree<span class="hint">, so your project stays as it is</span></span>
          </label>
          {#if isolate}
            <label class="branch"><GitBranch size={15} />Branch<input aria-label="Branch" maxlength="200" spellcheck="false" disabled={starting} bind:value={branch} /></label>
          {:else}
            <p class="local">The agent will edit this project directly.</p>
          {/if}
        </div>
      {/if}
    {:else if !error}
      <p class="ui-empty busy" role="status"><LoaderCircle class="spin" size={16} />Reading the issue…</p>
    {/if}
    <div class="actions">
      {#if !available}<p>{agents[agent].name} is unavailable. Choose another agent in the message box.</p>{/if}
      <button class="ui-button primary" disabled={!issue || starting || !available || (canIsolate && isolate && !branch.trim())}>
        <AgentIcon {agent} size={15} />{starting ? 'Starting…' : 'Start with ' + agents[agent].name}
      </button>
    </div>
  </form>
{:else}
  <div class="trackers" role="group" aria-label="Where to look">
    {#each names as name (name)}<button aria-pressed={name === tracker} onclick={() => choose(name)}>{trackers[name]}</button>{/each}
  </div>
  <div class="search">
    <Search size={16} />
    <input type="search" aria-label="Search issues" placeholder={tracker === 'github' ? 'Search open issues, or enter a number' : 'Search issues, or enter a key'} maxlength="300" bind:value={query} />
  </div>
  <div class="list" aria-busy={loading}>
    {#if error}
      <p class="problem" role="alert"><CircleAlert size={16} />{error}</p>
    {:else if list?.state === 'ready'}
      {#each list.issues as item (item.key)}
        <button class="item" title={item.title} onclick={() => open(item)}>
          <CircleDot size={16} />
          <span class="key truncate">{item.key}</span>
          <span class="title">{item.title}</span>
          <small class="truncate">{item.mine ? 'Yours · ' : ''}{item.status}</small>
        </button>
      {:else}
        <p class="ui-empty" role="status">{query.trim() ? 'No issues found.' : 'No open issues.'}</p>
      {/each}
    {:else if list?.state === 'not-connected'}
      <p class="ui-empty">Connect {trackers[tracker]} to see its issues here.</p>
      <button class="ui-button" onclick={onsettings}>Open settings</button>
    {:else if list?.state === 'no-cli'}
      <p class="ui-empty">Nimbus reads GitHub issues through the GitHub CLI. Install it, then come back.</p>
      <button class="ui-button" onclick={() => api.openPage('https://cli.github.com').catch(() => {})}>Get the GitHub CLI<ArrowUpRight size={14} /></button>
    {:else if list?.state === 'signed-out'}
      <p class="ui-empty">Run <code>gh auth login</code> in a terminal to sign in to GitHub, then come back.</p>
    {:else if list?.state === 'no-repo'}
      <p class="ui-empty">This project isn’t on GitHub. Linear and Jira still work.</p>
    {:else if loading}
      <p class="ui-empty busy" role="status"><LoaderCircle class="spin" size={16} />Looking…</p>
    {/if}
  </div>
{/if}

<style>
  .trackers {
    display: flex;
    gap: 2px;
    width: max-content;
    margin-bottom: var(--space-3);
    padding: 3px;
    background: var(--canvas);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
  }
  .trackers button { height: 30px; padding: 0 var(--space-4); font-size: var(--text-sm); font-weight: 530; border-radius: var(--radius-sm); color: var(--muted); }
  .trackers button:hover { color: var(--text); }
  .trackers [aria-pressed="true"] { color: var(--text); background: var(--selected); box-shadow: var(--shadow-card); }
  .search { position: relative; display: flex; align-items: center; }
  .search > :global(svg) { position: absolute; left: var(--space-3); color: var(--muted); pointer-events: none; }
  input[type="search"], .branch input { width: 100%; padding: 9px 12px 9px 36px; background: var(--surface); border: 1px solid var(--edge); border-radius: var(--radius-md); }
  input::placeholder { color: var(--muted); }
  .list { height: min(340px, 95vh - var(--top) - 210px); margin-top: var(--space-3); overflow-y: auto; }
  .list .ui-button { margin: auto; }
  .item { width: 100%; gap: 10px; min-height: 44px; padding: 6px 10px; border-radius: var(--radius-md); text-align: left; }
  .item:hover { background: var(--hover); }
  .item > :global(svg) { color: var(--success); }
  .title {
    flex: 1;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
    line-height: 1.45;
  }
  .key { flex: none; max-width: 25%; color: var(--accent); font-variant-numeric: tabular-nums; font-weight: 520; }
  small { flex: none; max-width: 28%; font-size: var(--text-sm); color: var(--muted); }
  p { font-size: var(--text-sm); line-height: 1.5; color: var(--muted); }
  .busy { display: flex; align-items: center; justify-content: center; gap: var(--space-2); }
  .problem {
    display: flex;
    gap: var(--space-2);
    margin-bottom: var(--space-3);
    padding: 10px 12px;
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 8%, transparent);
    border-radius: var(--radius-md);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .problem > :global(svg) { margin-top: 2px; }
  .top { display: flex; justify-content: space-between; margin-bottom: var(--space-3); }
  .back { gap: 5px; min-height: 26px; font-size: var(--text-sm); color: var(--accent); }
  .back:hover:enabled { text-decoration: underline; }
  h3 { margin: 0 0 var(--space-3); font-size: var(--text-heading); font-weight: 570; line-height: 1.4; overflow-wrap: anywhere; user-select: text; }
  h3 span { color: var(--muted); font-weight: 480; }
  pre {
    max-height: min(300px, 30vh);
    margin: 0 0 var(--space-4);
    padding: var(--space-3) var(--space-4);
    overflow-y: auto;
    font-size: var(--text-sm);
    line-height: 1.6;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    background: var(--canvas);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    user-select: text;
  }
  .location { padding: 12px 14px; background: var(--surface); border-radius: var(--radius-lg); }
  .check { display: flex; align-items: center; gap: var(--space-2); font-weight: 530; cursor: pointer; }
  .check input { width: 16px; height: 16px; margin: 0; }
  .hint { color: var(--muted); font-weight: 400; }
  .local { margin: var(--space-1) 0 0 var(--space-6); color: var(--warning); }
  .branch { display: flex; align-items: center; gap: var(--space-2); margin-top: var(--space-3); font-size: var(--text-sm); color: var(--muted); }
  .branch input { flex: 1; min-width: 0; padding: 7px 10px; background: var(--panel); color: var(--text); font-family: var(--font-mono); }
  .actions { display: flex; align-items: center; justify-content: flex-end; gap: var(--space-3); margin-top: var(--space-4); }
  .actions button { flex: none; min-height: 36px; }
  code { color: var(--text); }
</style>
