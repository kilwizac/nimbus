<script lang="ts">
  import { ArrowLeft, ArrowUpRight, CircleAlert, CircleDot, LoaderCircle } from '@lucide/svelte'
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

  async function load() {
    const request = ++requests
    loading = true
    error = ''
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
    // Wait for a pause in typing.
    const timer = setTimeout(load, query ? 350 : 0)
    return () => clearTimeout(timer)
  })

  function choose(next: Tracker) {
    if (next === tracker) return
    tracker = next
    list = undefined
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

{#if error}<p class="problem" role="alert"><CircleAlert size={15} /><span>{error}</span></p>{/if}

{#if chosen}
  <form onsubmit={start}>
    <div class="top">
      <button type="button" class="back" onclick={() => { chosen = undefined; error = '' }}><ArrowLeft size={15} />Issues</button>
      <button type="button" class="back" onclick={() => chosen && api.openPage(chosen.url).catch(() => {})}>Open in {trackers[chosen.tracker]}<ArrowUpRight size={14} /></button>
    </div>
    <h3><span>{chosen.key}</span> {chosen.title}</h3>
    {#if issue}
      <pre>{issue.text}</pre>
      {#if canIsolate}
        <label class="check"><input type="checkbox" bind:checked={isolate} />Work in a new worktree, so your project stays as it is</label>
        {#if isolate}
          <label class="branch">Branch<input aria-label="Branch" maxlength="200" spellcheck="false" bind:value={branch} /></label>
        {/if}
      {/if}
    {:else if !error}
      <p class="none" role="status"><LoaderCircle class="spin" size={15} />Reading the issue…</p>
    {/if}
    <div class="actions">
      {#if !available}<span class="none">{agents[agent].name} is unavailable. Choose another agent in the message box.</span>{/if}
      <button class="primary" disabled={!issue || starting || !available || (canIsolate && isolate && !branch.trim())}>
        <AgentIcon {agent} size={15} />{starting ? 'Starting…' : 'Start with ' + agents[agent].name}
      </button>
    </div>
  </form>
{:else}
  <div class="trackers" role="group" aria-label="Where to look">
    {#each names as name (name)}<button aria-pressed={name === tracker} onclick={() => choose(name)}>{trackers[name]}</button>{/each}
  </div>
  <input type="search" aria-label="Search issues" placeholder={tracker === 'github' ? 'Search open issues, or enter a number' : 'Search issues, or enter a key'} maxlength="300" bind:value={query} />
  <div class="list" aria-busy={loading}>
    {#if list?.state === 'ready'}
      {#each list.issues as item (item.key)}
        <button class="item" onclick={() => open(item)}>
          <CircleDot size={15} />
          <span class="key">{item.key}</span>
          <span class="truncate">{item.title}</span>
          <small>{item.mine ? 'Yours · ' : ''}{item.status}</small>
        </button>
      {:else}
        {#if !loading}<p class="none">{query.trim() ? 'No issues found.' : 'No open issues.'}</p>{/if}
      {/each}
    {:else if list?.state === 'not-connected'}
      <p class="none">Connect {trackers[tracker]} to see its issues here.</p>
      <button class="link" onclick={onsettings}>Open settings</button>
    {:else if list?.state === 'no-cli'}
      <p class="none">Nimbus reads GitHub issues through the GitHub CLI. Install it, then come back.</p>
      <button class="link" onclick={() => api.openPage('https://cli.github.com').catch(() => {})}>Get the GitHub CLI</button>
    {:else if list?.state === 'signed-out'}
      <p class="none">Run <code>gh auth login</code> in a terminal to sign in to GitHub, then come back.</p>
    {:else if list?.state === 'no-repo'}
      <p class="none">This project isn’t on GitHub. Linear and Jira still work.</p>
    {:else if loading}
      <p class="none" role="status"><LoaderCircle class="spin" size={15} />Looking…</p>
    {/if}
  </div>
{/if}

<style>
  .trackers { display: flex; gap: 2px; width: max-content; margin-bottom: 12px; padding: 3px; background: #15171b; border: 1px solid var(--line); border-radius: 9px; }
  .trackers button { height: 26px; padding: 0 12px; font-size: 13px; border-radius: 6px; color: var(--muted); }
  .trackers button:hover { color: var(--text); }
  .trackers [aria-pressed="true"] { color: var(--text); background: #2d3037; }
  input[type="search"], .branch input { width: 100%; padding: 9px 12px; background: var(--surface); border: 1px solid var(--edge); border-radius: 9px; }
  .list { height: 340px; margin-top: 10px; overflow-y: auto; scrollbar-width: thin; }
  .item { width: 100%; gap: 10px; min-height: 38px; padding: 6px 10px; border-radius: 8px; font-size: 13px; text-align: left; }
  .item:hover { background: var(--hover); }
  .item > :global(svg) { color: #7fd1a5; }
  .item .truncate { flex: 1; min-width: 0; }
  .key { flex: none; color: var(--muted); font-variant-numeric: tabular-nums; }
  small { flex: none; max-width: 40%; font-size: 12px; color: var(--muted); }
  p { font-size: 13px; line-height: 1.5; }
  .none { display: flex; align-items: center; gap: 8px; padding: 10px; color: var(--muted); }
  .link { margin-left: 10px; font-size: 13px; color: var(--accent); }
  .link:hover, .back:hover { text-decoration: underline; }
  .problem { display: flex; gap: 8px; margin-bottom: 12px; padding: 10px 12px; color: #ffb8b8; background: #2a1d20; border: 1px solid #5b373c; border-radius: 9px; white-space: pre-wrap; overflow-wrap: anywhere; }
  .top { display: flex; justify-content: space-between; margin-bottom: 12px; }
  .back { gap: 5px; font-size: 13px; color: var(--muted); }
  h3 { margin: 0 0 10px; font-size: 15px; font-weight: 550; line-height: 1.4; overflow-wrap: anywhere; user-select: text; }
  h3 span { color: var(--muted); font-weight: 400; }
  pre { max-height: 300px; margin: 0 0 14px; padding: 10px 14px; overflow-y: auto; font: 12px/1.6 'Cascadia Code', Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; color: #d9dce3; background: #111318; border-radius: 8px; user-select: text; scrollbar-width: thin; }
  .check { display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; }
  .check input { width: 14px; height: 14px; margin: 0; accent-color: var(--accent); }
  .branch { display: flex; align-items: center; gap: 12px; margin-top: 10px; font-size: 13px; color: var(--muted); }
  .branch input { flex: 1; padding: 7px 10px; color: var(--text); font-size: 13px; }
  .actions { display: flex; align-items: center; justify-content: flex-end; gap: 12px; margin-top: 16px; }
  .primary { gap: 8px; padding: 8px 14px; font-size: 13px; font-weight: 580; color: #131824; background: var(--accent); border-radius: 8px; }
  .primary:hover:enabled { background: #bfd0ff; }
  .primary:disabled { opacity: .45; cursor: default; }
  code { font: 12px 'Cascadia Code', Consolas, monospace; color: var(--text); }
</style>
