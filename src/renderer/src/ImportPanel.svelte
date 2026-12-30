<script lang="ts">
  import { onMount } from 'svelte'
  import { LoaderCircle, RotateCw } from '@lucide/svelte'
  import type { AgentId, PastSession, PastSessions } from '../../shared/bridge'
  import { agents, errorText } from './workspace'
  import AgentIcon from './AgentIcon.svelte'

  let { available, project, onopen, onimport, onsetup }: {
    available: AgentId[]
    project?: string
    // Shows a session Nimbus already has.
    onopen: (sessionId: string) => void
    onimport: (agent: AgentId, session: PastSession) => Promise<void>
    onsetup: (agent: AgentId) => void
  } = $props()

  const pageSize = 60
  let results = $state<Partial<Record<AgentId, PastSessions>>>({})
  let query = $state('')
  let everywhere = $state(false)
  let shown = $state(pageSize)
  let filterHeight = $state(0)
  let search: HTMLInputElement
  let focused = $state(false)
  let choice = $state<PastSession>()
  let opening = $state<PastSession>()
  let error = $state('')

  let loading = $derived(available.filter(agent => !results[agent]))
  let all = $derived(available.flatMap(agent => {
    const result = results[agent]
    return result?.state === 'ready' ? result.sessions.map(session => ({ agent, session })) : []
  }).sort((a, b) => (b.session.updatedAt ?? 0) - (a.session.updatedAt ?? 0)))
  let here = $derived(all.filter(item => same(item.session.project.path, project)))
  let matching = $derived((everywhere || !project ? all : here).filter(({ agent, session }) => {
    const words = query.trim().toLowerCase()
    return !words || [session.title, session.project.name, agents[agent].name].some(text => text.toLowerCase().includes(words))
  }))
  let selected = $derived(choice ? matching.findIndex(item => item.session === choice) : -1)
  let visible = $derived(matching.slice(0, Math.max(shown, selected + 1)))
  let highlighted = $derived(!focused || !visible.length ? -1 : selected < 0 && query.trim() ? 0 : selected)

  $effect(() => {
    if (highlighted >= 0) document.getElementById('past-' + highlighted)?.scrollIntoView({ block: 'nearest' })
  })

  function reset() {
    choice = undefined
    shown = pageSize
  }

  function navigate(event: KeyboardEvent) {
    if (opening || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    if (event.key === 'Enter' && highlighted >= 0) {
      event.preventDefault()
      const { agent, session } = visible[highlighted]
      void open(agent, session)
    } else if (visible.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      const down = event.key === 'ArrowDown'
      const index = highlighted < 0 && !down ? 0 : highlighted
      if (down && index + 1 === visible.length && visible.length < matching.length) shown = visible.length + pageSize
      choice = visible[(index + (down ? 1 : -1) + visible.length) % visible.length].session
    }
  }

  // Agents don't agree on the drive letter's case or a trailing slash.
  function same(path: string, other = '') {
    const plain = (value: string) => {
      const slashes = value.replace(/\\/g, '/').replace(/\/+$/, '')
      return /^[a-z]:/i.test(slashes) ? slashes.toLowerCase() : slashes
    }
    return plain(path) === plain(other)
  }

  function load() {
    reset()
    search.focus()
    results = {}
    error = ''
    for (const agent of available) {
      window.nimbus.pastSessions(agent).then(result => results[agent] = result, () => results[agent] = { state: 'failed' })
    }
  }

  async function open(agent: AgentId, session: PastSession) {
    if (opening) return
    if (session.openAs) return onopen(session.openAs)
    opening = session
    error = ''
    try {
      await onimport(agent, session)
    } catch (e) {
      error = errorText(e)
    } finally {
      opening = undefined
    }
  }

  const day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
  const older = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
  function when(time?: number) {
    if (!time) return ''
    const date = new Date(time)
    const now = new Date()
    if (date.toDateString() === now.toDateString()) return 'Today'
    return (date.getFullYear() === now.getFullYear() ? day : older).format(date)
  }

  onMount(load)
</script>

<div class="filters" bind:clientHeight={filterHeight}>
  <div class="bar">
    <input type="search" aria-label="Search past sessions" placeholder="Search past sessions…" bind:this={search} bind:value={query}
      aria-controls="past-results" aria-activedescendant={highlighted >= 0 ? 'past-' + highlighted : undefined}
      oninput={reset} onkeydown={navigate} onfocus={() => focused = true} onblur={() => focused = false} />
    <button class="icon" aria-label="Refresh" title="Refresh" disabled={!!loading.length || !!opening} onclick={load}><RotateCw size={16} /></button>
  </div>
  <div class="scope">
    {#if project}
      <label><input type="checkbox" bind:checked={everywhere} onchange={reset} />Show sessions from every folder</label>
    {/if}
    {#if visible.length}
      <span class="hint"><kbd class="keycap">↑</kbd><kbd class="keycap">↓</kbd> Select <kbd class="keycap">Enter</kbd> Open</span>
    {/if}
  </div>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
</div>

<div class="results" id="past-results" style:--filters="{filterHeight}px">
  {#each visible as { agent, session }, i (agent + session.id)}
    <button class={['item', { highlighted: highlighted === i }]} id="past-{i}"
      disabled={!!opening} title={session.title + ' · ' + session.project.path} onclick={() => open(agent, session)}>
      {#if opening === session}<LoaderCircle class="spin" size={17} />{:else}<AgentIcon {agent} />{/if}
      <span class="details">
        <span class="truncate">{session.title}</span>
        {#if everywhere || !project}<small class="truncate">{session.project.name}</small>{/if}
      </span>
      {#if session.openAs}<span class="ui-badge">In Nimbus</span>{/if}
      <small class="date">{when(session.updatedAt)}</small>
    </button>
  {/each}
  {#if matching.length > visible.length}
    <button class="ui-button" onclick={() => shown = visible.length + pageSize}>Show more ({matching.length - visible.length})</button>
  {/if}
  {#if loading.length}
    <p role="status"><LoaderCircle class="spin" size={14} />Looking in {loading.map(agent => agents[agent].name).join(' and ')}…</p>
  {:else if !matching.length}
    <div class="ui-empty" role="status">{query.trim() ? 'No matching sessions.' : project && !everywhere && all.length ? 'No past sessions in this folder.' : 'No past sessions found.'}</div>
  {/if}
  {#each available as agent (agent)}
    {const state = $derived(results[agent]?.state)}
    {#if state === 'setup'}
      <p>{agents[agent].name} needs you to sign in. <button class="link" onclick={() => onsetup(agent)}>Open agent settings</button></p>
    {:else if state === 'failed'}
      <p class="error">{agents[agent].name} couldn’t list its sessions.</p>
    {:else if state === 'unsupported'}
      <p>{agents[agent].name} doesn’t share its past sessions with other apps.</p>
    {/if}
  {/each}
</div>

<style>
  .filters { position: sticky; top: -19px; z-index: 1; margin: -10px; padding: 10px; background: var(--panel); }
  .bar, .scope, label, .hint { display: flex; align-items: center; gap: var(--space-2); }
  .bar input { flex: 1; min-width: 0; background: var(--surface); border: 1px solid var(--edge); border-radius: var(--radius-md); padding: 9px var(--space-3); }
  input::placeholder { color: var(--muted); }
  .scope { flex-wrap: wrap; margin-top: var(--space-3); color: var(--muted); font-size: var(--text-sm); min-height: 24px; }
  .hint { margin-left: auto; gap: 5px; }
  .hint kbd:last-child { margin-left: var(--space-2); }
  label { cursor: pointer; }
  label:hover { color: var(--text); }
  label input { margin: 0; }
  .results { margin-top: var(--space-3); border-top: 1px solid var(--line); padding-top: var(--space-2); }
  .results button { scroll-margin-block: var(--filters) 10px; }
  .item { width: calc(100% + 20px); min-height: 44px; margin-inline: -10px; padding: 10px; border-radius: var(--radius-md); gap: 10px; }
  .item:hover:enabled { background: var(--hover); }
  .item.highlighted { background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent); }
  .details { display: grid; min-width: 0; flex: 1; text-align: left; gap: 2px; }
  .ui-badge, .date { flex: none; }
  .date { min-width: 7ch; text-align: right; font-variant-numeric: tabular-nums; }
  small { font-size: var(--text-sm); color: var(--muted); }
  p { display: flex; align-items: center; gap: var(--space-2); padding: 6px 0; color: var(--muted); font-size: var(--text-sm); line-height: 1.6; overflow-wrap: anywhere; }
  .error { color: var(--danger); }
  .filters .error { display: block; max-height: 20vh; overflow: auto; }
  .link { font-weight: 500; color: var(--accent); }
  .link:hover { text-decoration: underline; }
</style>
