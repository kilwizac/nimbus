<script lang="ts">
  import { untrack } from 'svelte'
  import { ArrowDown, ArrowUp, CircleCheck, CircleDot, CircleX, GitBranch } from '@lucide/svelte'
  import type { Repository } from './repository.svelte'

  let { repository, busy, open, modifier, onclick }: {
    repository: Repository
    // An agent is working in the folder.
    busy: boolean
    open: boolean
    modifier: string
    onclick: () => void
  } = $props()

  let status = $derived(repository.status?.state === 'ready' ? repository.status : undefined)
  let pull = $derived(repository.pull?.state === 'ready' ? repository.pull : undefined)
  let name = $derived(status?.branch ?? status?.head?.slice(0, 7) ?? 'No branch')
  let checks = $derived(pull?.result && { passed: 'Checks passed', failed: 'Checks failed', running: 'Checks running' }[pull.result])
  let label = $derived(status ? [
    name,
    status.files.length ? status.files.length + (status.files.length === 1 ? ' changed file' : ' changed files') : 'no changes',
    status.ahead ? status.ahead + ' to push' : '', status.behind ? status.behind + ' to pull' : '',
    pull?.pull ? 'pull request #' + pull.pull.number : '', checks?.toLowerCase()
  ].filter(Boolean).join(', ') : '')

  $effect(() => {
    if (busy) return
    const target = repository
    untrack(() => void target.read().then(() => target.fetch()))
  })

  // Only while someone could be looking.
  $effect(() => {
    const target = repository
    const timer = setInterval(() => {
      if (!document.hasFocus()) return
      const now = Date.now()
      if (now - target.readAt > (busy || open ? 4_000 : 15_000)) void target.read()
      const { pull } = target
      if (pull?.state !== 'ready') return
      const deciding = open && pull.pull?.state === 'open' && pull.pull.merge === 'checking'
      if (now - target.askedAt > (deciding ? 5_000 : pull.result === 'running' ? 15_000 : 60_000)) void target.ask()
      void target.fetch()
    }, 2_000)
    return () => clearInterval(timer)
  })
</script>

<svelte:window onfocus={() => {
  void repository.read()
  if (Date.now() - repository.askedAt > 20_000) void repository.ask()
}} />

{#if status}
  <button class={['git-button', { open }]} aria-label={'Git: ' + label} aria-expanded={open} title={label + ` (${modifier}+Shift+G)`} {onclick}>
    <GitBranch size={15} />
    <span class="truncate">{name}</span>
    {#if status.files.length}<small>{status.files.length} changed</small>{/if}
    {#if status.ahead}<small><ArrowUp size={12} />{status.ahead}</small>{/if}
    {#if status.behind}<small><ArrowDown size={12} />{status.behind}</small>{/if}
    {#if pull?.pull}<small>#{pull.pull.number}</small>{/if}
    {#if pull?.result === 'passed'}<span class="passed"><CircleCheck size={15} /></span>
    {:else if pull?.result === 'failed'}<span class="failed"><CircleX size={15} /></span>
    {:else if pull?.result === 'running'}<span class="running"><CircleDot size={15} /></span>{/if}
  </button>
{/if}

<style>
  .git-button { flex: 0 1 auto; min-width: 60px; max-width: min(460px, 45%); height: 32px; gap: 9px; padding: 0 9px; border-radius: 8px; font-size: 13px; color: #c3c8cf; }
  .git-button:hover { background: var(--hover); }
  .open, .open:hover { color: var(--text); background: #32353b; }
  .git-button > :global(svg) { color: var(--muted); }
  small { display: flex; align-items: center; gap: 2px; flex: none; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .passed, .failed, .running { display: flex; flex: none; }
  .passed { color: #7fd1a5; }
  .failed { color: #f08d95; }
  .running { color: #f6c676; }
</style>
