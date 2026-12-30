<script lang="ts">
  import { untrack } from 'svelte'
  import { ArrowDown, ArrowUp, CircleCheck, CircleX, Clock3, FileDiff, GitBranch } from '@lucide/svelte'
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
    {#if status.files.length || status.ahead || status.behind || pull?.pull}
      <span class="summary">
        {#if status.files.length}<small><span class="compact"><FileDiff size={13} /></span>{status.files.length}<span class="full">changed</span></small>{/if}
        {#if status.ahead}<small><ArrowUp size={12} />{status.ahead}</small>{/if}
        {#if status.behind}<small><ArrowDown size={12} />{status.behind}</small>{/if}
        {#if pull?.pull}<small>#{pull.pull.number}</small>{/if}
      </span>
    {/if}
    {#if pull?.result === 'passed'}<span class="passed"><CircleCheck size={15} /></span>
    {:else if pull?.result === 'failed'}<span class="failed"><CircleX size={15} /></span>
    {:else if pull?.result === 'running'}<span class="running"><Clock3 size={15} /></span>{/if}
  </button>
{/if}

<style>
  .git-button { flex: 0 1 auto; min-width: 80px; max-width: min(440px, 45%); height: 32px; gap: var(--space-2); padding: 0 10px; border-radius: var(--radius-md); font-size: var(--text-sm); color: var(--muted); }
  .git-button:hover { background: var(--hover); }
  .open, .open:hover { color: var(--accent); background: var(--selected); }
  .truncate { flex: 1 2 auto; min-width: 4ch; color: var(--text); font-weight: 500; }
  .summary { display: flex; flex-wrap: wrap; column-gap: inherit; align-content: start; height: 18px; min-width: min-content; overflow: hidden; }
  small { display: flex; align-items: center; gap: 2px; flex: none; height: 18px; font-size: inherit; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  small:first-of-type { border-left: 1px solid var(--edge-strong); padding-left: var(--space-2); }
  .compact { display: none; }
  .full { margin-left: 1px; }
  .passed, .failed, .running { display: flex; flex: none; }
  .passed { color: var(--success); }
  .failed { color: var(--danger); }
  .running { color: var(--warning); }
  @media (max-width: 1000px) {
    .git-button { gap: 6px; padding-inline: var(--space-2); }
    .compact { display: flex; }
    .full { display: none; }
  }
</style>
