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
  let opening = $state('')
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

  // Agents don't agree on the drive letter's case or a trailing slash.
  function same(path: string, other = '') {
    const plain = (value: string) => {
      const slashes = value.replace(/\\/g, '/').replace(/\/+$/, '')
      return /^[a-z]:/i.test(slashes) ? slashes.toLowerCase() : slashes
    }
    return plain(path) === plain(other)
  }

  function load() {
    results = {}
    error = ''
    for (const agent of available) {
      window.nimbus.pastSessions(agent).then(result => results[agent] = result, () => results[agent] = { state: 'failed' })
    }
  }

  async function open(agent: AgentId, session: PastSession) {
    if (opening) return
    if (session.openAs) return onopen(session.openAs)
    opening = session.id
    error = ''
    try {
      await onimport(agent, session)
    } catch (e) {
      error = errorText(e)
    } finally {
      opening = ''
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

<div class="bar">
  <input type="search" aria-label="Search past sessions" placeholder="Search past sessions…" bind:value={query} oninput={() => shown = pageSize} />
  <button class="icon" aria-label="Refresh" title="Refresh" disabled={!!loading.length} onclick={load}><RotateCw size={16} /></button>
</div>
{#if project}
  <label><input type="checkbox" bind:checked={everywhere} />Show sessions from every folder</label>
{/if}
{#if error}<p class="error" role="alert">{error}</p>{/if}

<div class="results">
  {#each matching.slice(0, shown) as { agent, session } (agent + session.id)}
    <button class="item" disabled={!!opening} title={session.title + ' · ' + session.project.path} onclick={() => open(agent, session)}>
      {#if opening === session.id}<LoaderCircle class="spin" size={17} />{:else}<AgentIcon {agent} />{/if}
      <span class="truncate">{session.title}</span>
      {#if session.openAs}<span class="tag">In Nimbus</span>{/if}
      <small class="truncate">{everywhere || !project ? session.project.name + (session.updatedAt ? ' · ' : '') : ''}{when(session.updatedAt)}</small>
    </button>
  {/each}
  {#if matching.length > shown}
    <button class="more" onclick={() => shown += pageSize}>Show more ({matching.length - shown})</button>
  {/if}
  {#if loading.length}
    <p role="status"><LoaderCircle class="spin" size={14} />Looking in {loading.map(agent => agents[agent].name).join(' and ')}…</p>
  {:else if !matching.length}
    <p role="status">{query.trim() ? 'No matching sessions.' : project && !everywhere && all.length ? 'No past sessions in this folder.' : 'No past sessions found.'}</p>
  {/if}
  {#each available as agent (agent)}
    {const state = $derived(results[agent]?.state)}
    {#if state === 'setup'}
      <p>{agents[agent].name} needs you to sign in. <button class="link" onclick={() => onsetup(agent)}>Open agent settings</button></p>
    {:else if state === 'failed'}
      <p>{agents[agent].name} couldn’t list its sessions.</p>
    {:else if state === 'unsupported'}
      <p>{agents[agent].name} doesn’t share its past sessions with other apps.</p>
    {/if}
  {/each}
</div>

<style>
  .bar { display: flex; align-items: center; gap: 6px; }
  .bar input { flex: 1; min-width: 0; background: var(--surface); border: 1px solid var(--edge); border-radius: 7px; padding: 8px 10px; }
  input::placeholder { color: var(--muted); }
  label { display: flex; align-items: center; gap: 8px; width: fit-content; margin-top: 12px; font-size: 13px; color: var(--muted); cursor: pointer; }
  label input { margin: 0; accent-color: var(--accent); }
  .results { margin-top: 12px; }
  .item { width: calc(100% + 20px); min-width: 0; min-height: 40px; margin-inline: -10px; padding: 10px; border-radius: 8px; gap: 10px; }
  .item:hover:enabled { background: var(--hover); }
  .item:disabled { cursor: default; }
  .item small { margin-left: auto; max-width: 40%; font-size: 12px; color: var(--muted); }
  .tag { flex: none; font-size: 11px; line-height: 16px; padding: 1px 6px; border-radius: 999px; color: var(--muted); background: var(--surface); border: 1px solid var(--edge); }
  p { display: flex; align-items: center; gap: 7px; padding: 6px 0; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .error { margin-top: 10px; color: #ffb8b8; }
  .more, .link { font-size: 13px; font-weight: 500; color: var(--accent); }
  .more { padding: 8px 0; }
  .more:hover, .link:hover { text-decoration: underline; }
</style>
