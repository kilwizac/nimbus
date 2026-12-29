<script lang="ts">
  import { Blocks, Clock3, Folder, LoaderCircle, Plus, Search, Settings } from '@lucide/svelte'

  let { modifier, running, inSession, onnew, ondialog }: {
    modifier: string
    running: number
    inSession: boolean
    onnew: () => void
    ondialog: (name: 'Search' | 'Projects' | 'Recent sessions' | 'Agents' | 'Settings') => void
  } = $props()
</script>

<nav aria-label="Workspace">
  <button aria-label="New session" title="New session ({modifier}+N)"
    class={{ selected: !inSession }} onclick={onnew}>
    <Plus size={22} />
  </button>
  <button aria-label="Search" title="Search ({modifier}+K)" onclick={() => ondialog('Search')}>
    <Search size={19} />
  </button>
  <button aria-label="Projects" title="Projects" onclick={() => ondialog('Projects')}>
    <Folder size={19} />
  </button>
  <button aria-label="Recent sessions" title="Recent sessions · {running} running"
    class={{ selected: inSession }} onclick={() => ondialog('Recent sessions')}>
    {#if running}
      <LoaderCircle class="spin" size={19} />
    {:else}
      <Clock3 size={19} />
    {/if}
  </button>
  <button aria-label="Agents" title="Agents" onclick={() => ondialog('Agents')}>
    <Blocks size={19} />
  </button>
  <button aria-label="Settings" title="Settings ({modifier}+,)" onclick={() => ondialog('Settings')}>
    <Settings size={19} />
  </button>
</nav>

<style>
  nav {
    display: flex;
    flex-direction: column;
    align-items: center;
    flex: none;
    gap: 10px;
    padding-block: 18px;
    width: 68px;
    border-right: 1px solid var(--line);
  }
  button {
    width: 40px;
    height: 40px;
    border-radius: 12px;
    justify-content: center;
    color: #c3c8cf;
  }
  button:last-child { margin-top: auto; }
  button:hover { color: var(--text); background: var(--hover); }
  .selected { color: var(--text); background: #272a2e; }
  .selected:hover { background: var(--edge); }
</style>
