<script lang="ts">
  import { Archive, ArchiveRestore, History, LoaderCircle, Pin, PinOff, X } from '@lucide/svelte'
  import { agents, canArchive, isSettledForArchive, threadParticipants, threadState, threadStatusLabel, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import { preferences, setPreference } from './preferences.svelte'

  let { threads, active, query = $bindable(), hasOther, onselect, onclose, onarchive, onunarchive, onimport }: {
    threads: Thread[]
    active?: Thread
    query: string
    // Something else also matches the search.
    hasOther: boolean
    onselect: (thread: Thread) => void
    onclose: (thread: Thread) => void
    onarchive: (threads: Thread[]) => void
    onunarchive: (thread: Thread) => void
    onimport: () => void
  } = $props()

  let current = $derived(threads.filter(t => !t.archived))
  let archived = $derived(threads.filter(t => t.archived))
  let pinned = $derived(current.filter(t => t.pinned))
  let others = $derived(current.filter(t => !t.pinned))
  let settled = $derived(others.filter(isSettledForArchive))
  let q = $derived(query.trim().toLowerCase())
  let matching = $derived([...pinned, ...others, ...archived].map(match).filter(item => item !== undefined))
  let tags = $derived([...new Set(threads.flatMap(t => t.tags ?? []))].sort((a, b) => a.localeCompare(b)))
  let projects = $derived(new Set(others.map(t => t.project.path)).size)
  let groups = $derived.by(() => {
    const byProject = new Map<string, { name: string; path: string; threads: Thread[] }>()
    for (const thread of others) {
      const { name, path } = thread.project
      const group = byProject.get(path) ?? { name, path, threads: [] }
      group.threads.push(thread)
      byProject.set(path, group)
    }
    return [...byProject.values()]
  })
  let grouped = $derived(preferences.groupThreads && projects > 1)
  let archiveGroup = $state<HTMLDetailsElement>()
  let ordered = $derived(q ? matching.map(item => item.thread)
    : [...pinned, ...(grouped ? groups.flatMap(group => group.threads) : others)])
  let focused = $state(false)
  let choice = $state<Thread>()
  let highlighted = $derived.by(() => {
    if (!focused) return
    if (choice && visibleThreads().includes(choice)) return choice
    if (q) return ordered[0]
  })

  function visibleThreads() {
    return !q && archiveGroup?.open ? [...ordered, ...archived] : ordered
  }

  function navigate(event: KeyboardEvent) {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    if (event.key === 'Enter' && highlighted) {
      event.preventDefault()
      onselect(highlighted)
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const visible = visibleThreads()
      if (!visible.length) return
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const index = highlighted ? visible.indexOf(highlighted) : step > 0 ? -1 : 0
      choice = visible[(index + step + visible.length) % visible.length]
    }
  }

  function reveal(node: HTMLElement) {
    node.scrollIntoView({ block: 'nearest' })
  }

  type Excerpt = { before: string; hit: string; after: string }

  function match(thread: Thread): { thread: Thread; excerpt?: Excerpt } | undefined {
    if (q.startsWith('#')) return thread.tags?.some(tag => tag.toLowerCase().startsWith(q.slice(1))) ? { thread } : undefined
    if (thread.title.toLowerCase().includes(q) || thread.project.name.toLowerCase().includes(q) ||
      thread.tags?.some(tag => tag.toLowerCase().includes(q))) return { thread }
    if (thread.terminal) return
    if (threadParticipants(thread).some(a => agents[a].name.toLowerCase().includes(q) || a.includes(q))) return { thread }
    for (const { text, tool } of thread.messages) {
      const start = text.toLowerCase().indexOf(q)
      if (start >= 0) {
        const end = start + q.length
        const before = text.slice(Math.max(0, start - 24), start)
        const after = text.slice(end, end + 48)
        return { thread, excerpt: {
          before: start > 24 ? '…' + before.replace(/^\S*\s+/, '') : before,
          hit: text.slice(start, end),
          after: text.length > end + 48 ? after.replace(/\s+\S*$/, '') + '…' : after
        } }
      }
      if (tool?.locations?.some(l => l.path.toLowerCase().includes(q))) return { thread }
    }
  }
</script>

{#snippet row(thread: Thread, showProject = true, excerpt?: Excerpt)}
  {const state = $derived(threadState(thread))}
  {const status = $derived(threadStatusLabel(thread))}
  {const title = $derived(thread.title + (status ? ' · ' + status : ''))}
  <div class="row">
    <button class={['item', { archived: thread.archived, highlighted: highlighted === thread }]}
      id="thread-{thread.id}" aria-labelledby="label-{thread.id}"
      title={excerpt ? title + '\n' + excerpt.before + excerpt.hit + excerpt.after : title}
      {@attach highlighted === thread ? reveal : undefined}
      onclick={() => onselect(thread)} aria-current={active === thread}>
      {#if thread.busy && !thread.reviews?.length}<LoaderCircle class="spin" size={17} />{:else}<AgentIcon agent={thread.agent} />{/if}
      <span class="details truncate">
        <span class="line" id="label-{thread.id}">
          <span class="truncate">{thread.title}</span>
          {#if thread.archived}
            <span class="tag">Archived</span>
          {:else if status && status !== 'Running'}
            <span class={['tag', state]}>{status}</span>
          {/if}
          {#each thread.tags?.slice(0, 2) ?? [] as tag (tag)}<span class="tag label truncate">{tag}</span>{/each}
          {#if (thread.tags?.length ?? 0) > 2}<span class="tag label" title={thread.tags?.slice(2).join(', ')}>+{thread.tags!.length - 2}</span>{/if}
          {#if showProject}<small class="truncate">{thread.project.name}</small>{/if}
        </span>
        {#if excerpt}
          {excerpt.before}<mark>{excerpt.hit}</mark>{excerpt.after}
        {/if}
      </span>
    </button>
    {#if !thread.archived}
      <button class="icon" title={thread.pinned ? 'Unpin session' : 'Pin session'} aria-label={thread.pinned ? 'Unpin session' : 'Pin session'}
        onclick={() => thread.pinned = !thread.pinned}>{#if thread.pinned}<PinOff size={16} />{:else}<Pin size={16} />{/if}</button>
    {/if}
    {#if thread.archived}
      <button class="icon" title="Unarchive session" aria-label="Unarchive session"
        onclick={() => onunarchive(thread)}><ArchiveRestore size={16} /></button>
    {:else if canArchive(thread)}
      <button class="icon" title="Archive session" aria-label="Archive session"
        onclick={() => onarchive([thread])}><Archive size={16} /></button>
    {:else}
      <span class="slot"></span>
    {/if}
    <button class="icon" title={thread.archived ? 'Delete session' : 'Close session'} aria-label="Close session"
      onclick={() => onclose(thread)}><X size={16} /></button>
  </div>
{/snippet}

<div class="search">
  <input type="search" aria-label="Search threads" placeholder="Search threads and messages…" bind:value={query}
    aria-controls="thread-results" aria-activedescendant={highlighted && 'thread-' + highlighted.id}
    onfocus={() => focused = true} onblur={() => { focused = false; choice = undefined }}
    oninput={() => choice = undefined} onkeydown={navigate} />
</div>
{#if tags.length}
  <div class="tags" role="group" aria-label="Filter by tag">
    {#each tags as tag (tag)}
      {const on = $derived(q === '#' + tag.toLowerCase())}
      <button aria-pressed={on} onclick={() => query = on ? '' : '#' + tag}>{tag}</button>
    {/each}
  </div>
{/if}
<div class="results" id="thread-results">
  {#if q}
    {#each matching as { thread, excerpt } (thread.id)}
      {@render row(thread, true, excerpt)}
    {:else}
      {#if !hasOther}<p>{threads.length ? 'No matching threads.' : 'Your threads will appear here after you send a message.'}</p>{/if}
    {/each}
  {:else}
    {#if pinned.length}
      <h3>Pinned</h3>
      {#each pinned as thread (thread.id)}{@render row(thread)}{/each}
      {#if others.length && !grouped}<h3>Threads</h3>{/if}
    {/if}
    {#if grouped}
      {#each groups as group (group.path)}
        <h3 title={group.path}>{group.name}</h3>
        {#each group.threads as thread (thread.id)}{@render row(thread, false)}{/each}
      {/each}
    {:else}
      {#each others as thread (thread.id)}{@render row(thread)}{/each}
    {/if}
    {#if !current.length}
      <p>{archived.length ? 'No active threads.' : 'Your threads will appear here after you send a message.'}</p>
    {/if}
    <div class="actions">
      {#if settled.length}
        <button onclick={() => onarchive(settled)}>Archive settled ({settled.length})</button>
      {/if}
      {#if projects > 1}
        <button aria-pressed={preferences.groupThreads}
          onclick={() => setPreference('groupThreads', !preferences.groupThreads)}>{preferences.groupThreads ? 'Show as one list' : 'Group by project'}</button>
      {/if}
      <button onclick={onimport}><History size={14} />Open a past session…</button>
    </div>
    {#if archived.length}
      <details class="archived-group" bind:this={archiveGroup} open={!current.length}>
        <summary>Archived ({archived.length})</summary>
        {#each archived as thread (thread.id)}{@render row(thread)}{/each}
      </details>
    {/if}
  {/if}
</div>

<style>
  .search { position: sticky; top: -19px; z-index: 1; margin: -10px; padding: 10px; background: #1b1d22; }
  button, summary { scroll-margin-block: 60px 10px; }
  input { width: 100%; background: var(--surface); border: 1px solid var(--edge); border-radius: 7px; padding: 8px 10px; }
  input::placeholder { color: var(--muted); }
  .tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
  .tags button { padding: 1px 9px; font-size: 12px; line-height: 20px; color: var(--muted); background: var(--surface); border: 1px solid var(--edge); border-radius: 999px; }
  .tags button:hover { color: var(--text); }
  .tags [aria-pressed="true"] { color: #c7d6ff; background: #293653; border-color: #4a5c87; }
  .results { margin-top: 14px; }
  h3 { margin: 14px 0 4px; font-size: 12px; font-weight: 500; color: var(--muted); }
  h3:first-child { margin-top: 0; }
  .row { display: flex; align-items: center; gap: 3px; }
  /* Holds the archive button's place, so project names stay in one column. */
  .slot { flex: 0 0 30px; }
  /* Hover fills extend past the text so icons line up with the dialog title. */
  .item { width: calc(100% + 20px); min-width: 0; min-height: 40px; margin-left: -10px; padding: 10px; border-radius: 8px; gap: 10px; }
  .item:hover { background: var(--hover); }
  .item[aria-current="true"] { background: var(--selected); }
  .item.highlighted { background: #29354d; box-shadow: inset 0 0 0 1px var(--accent); }
  .item.archived .line { color: var(--muted); }
  .item small { max-width: 36%; margin-left: auto; font-size: 12px; color: var(--muted); }
  .details { flex: 1; color: var(--muted); font-size: 12px; text-align: left; }
  .line { display: flex; align-items: center; gap: 10px; color: var(--text); font-size: 14px; }
  .details:has(mark) .line { margin-bottom: 3px; }
  mark { background: #5b4a1e; color: #fff3d6; border-radius: 2px; }
  .tag {
    flex: none;
    font-size: 11px;
    line-height: 16px;
    padding: 1px 6px;
    border-radius: 999px;
    color: var(--muted);
    background: var(--surface);
    border: 1px solid var(--edge);
    white-space: nowrap;
  }
  .tag.waiting { color: #f6c676; border-color: #5b4929; background: #2a2318; }
  .tag.problem { color: #ffacac; border-color: #5b373c; background: #2a1d20; }
  .tag.ready { color: #7fd1a5; border-color: #2c5240; background: #182820; }
  .tag.label { max-width: 90px; color: #c7d6ff; background: #222b40; border-color: #394868; }
  p { color: var(--muted); font-size: 13px; line-height: 1.6; }
  .actions { display: flex; flex-wrap: wrap; gap: 4px 18px; margin-top: 6px; }
  .actions button { gap: 6px; padding: 6px 0; color: var(--accent); font-size: 13px; font-weight: 500; white-space: nowrap; }
  .actions button:hover { text-decoration: underline; }
  .archived-group { margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--line); }
  .archived-group summary {
    cursor: pointer;
    font-size: 12px;
    color: var(--muted);
    padding: 4px 0 8px;
    list-style: none;
  }
  .archived-group summary::before { content: '▸ '; }
  .archived-group[open] summary::before { content: '▾ '; }
</style>
