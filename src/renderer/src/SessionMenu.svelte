<script lang="ts">
  import {
    Archive, ArchiveRestore, ArrowRightFromLine, Bot, Copy, CornerUpLeft, Download, Ellipsis,
    FolderOpen, Layers, Pencil, Pin, PinOff, Search, Tag
  } from '@lucide/svelte'
  import { canArchive, threadParticipants, type Thread } from './workspace'

  let {
    thread, modifier, revealLabel, onopen, onrename, ontags, onfind, oncopy, onexport, onhandoff,
    onoverview, onarchive, onunarchive, onreveal, onspawnsubagent, onreturn, hasParent = false, showOverview
  }: {
    thread: Thread
    modifier: string
    revealLabel: string
    onopen: (open: boolean) => void
    onrename: () => void
    ontags: () => void
    onfind: () => void
    oncopy: () => void
    onexport: () => void
    onhandoff: () => void
    onoverview: () => void
    onarchive: () => void
    onunarchive: () => void
    onreveal: () => void
    onspawnsubagent?: () => void
    onreturn?: () => void
    hasParent?: boolean
    showOverview?: boolean
  } = $props()

  let menu = $state<HTMLDivElement>()
  let open = $state(false)
  let overviewVisible = $derived(!thread.terminal && (showOverview ?? threadParticipants(thread).length > 1))

  const items = () => [...menu?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []]

  function toggled(event: ToggleEvent) {
    open = event.newState === 'open'
    if (open) items()[0]?.focus()
  }

  function key(event: KeyboardEvent) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const list = items()
    const index = list.findIndex(item => item === document.activeElement)
    list[(index + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus()
  }

  function run(action: () => void) {
    menu?.hidePopover()
    action()
  }
</script>

<button class="icon trigger" aria-label="Session menu" title="More actions" aria-expanded={open}
  popovertarget="session-menu"><Ellipsis size={18} /></button>
<div id="session-menu" class="menu ui-popover" popover="auto" role="toolbar" aria-orientation="vertical" aria-label="Session actions" tabindex="-1"
  bind:this={menu} onbeforetoggle={event => onopen(event.newState === 'open')} ontoggle={toggled} onkeydown={key}>
  <button onclick={() => run(onrename)}><Pencil size={15} />Rename session<kbd class="keycap">F2</kbd></button>
  {#if !thread.archived}
    <button onclick={() => run(() => thread.pinned = !thread.pinned)}>
      {#if thread.pinned}<PinOff size={15} />Unpin session{:else}<Pin size={15} />Pin session{/if}
    </button>
  {/if}
  <button onclick={() => run(ontags)}><Tag size={15} />Edit tags…</button>
  {#if !thread.terminal}
    <hr />
    <button onclick={() => run(onfind)}><Search size={15} />Find in conversation<kbd class="keycap">{modifier} F</kbd></button>
    <button onclick={() => run(oncopy)}><Copy size={15} />Copy transcript</button>
    <button onclick={() => run(onexport)}><Download size={15} />Export transcript…</button>
  {/if}
  <hr />
  <button onclick={() => run(onhandoff)}>
    <ArrowRightFromLine size={15} />Hand off session<kbd class="keycap">{modifier} Shift H</kbd>
  </button>
  {#if !thread.terminal && onspawnsubagent}
    <button onclick={() => run(onspawnsubagent)}><Bot size={15} />Spawn subagent…</button>
  {/if}
  {#if hasParent && onreturn}
    <button onclick={() => run(onreturn)}><CornerUpLeft size={15} />Return to parent…</button>
  {/if}
  {#if overviewVisible}
    <button onclick={() => run(onoverview)}><Layers size={15} />Thread overview</button>
  {/if}
  {#if thread.archived}
    <button onclick={() => run(onunarchive)}><ArchiveRestore size={15} />Unarchive session</button>
  {:else if !thread.terminal}
    <button disabled={!canArchive(thread)} onclick={() => run(onarchive)}>
      <Archive size={15} />Archive session<kbd class="keycap">{modifier} Shift A</kbd>
    </button>
  {/if}
  <button onclick={() => run(onreveal)}><FolderOpen size={15} />{revealLabel}</button>
  {#if thread.usage && (thread.usage.size > 0 || thread.usage.cost)}
    <div class="usage" title="Latest context and cost reported by the agent">
      {#if thread.usage.size > 0}
        <span>Context {thread.usage.used.toLocaleString()} / {thread.usage.size.toLocaleString()}</span>
      {/if}
      {#if thread.usage.cost}
        <span>{thread.usage.cost.amount.toLocaleString(undefined, { maximumSignificantDigits: 6 })} {thread.usage.cost.currency}</span>
      {/if}
    </div>
  {/if}
</div>

<style>
  .trigger { anchor-name: --session-menu; }
  .trigger[aria-expanded="true"] { background: var(--pressed); color: var(--text); }
  .menu {
    inset: auto;
    position-anchor: --session-menu;
    position-area: bottom span-left;
    width: max-content;
    min-width: 278px;
    margin: 6px 0;
    padding: var(--space-1);
    font-size: var(--text-sm);
    transition: opacity var(--fast) var(--ease-out);
  }
  @starting-style { .menu:popover-open { opacity: 0; } }
  .menu button { width: 100%; min-height: 34px; gap: 10px; padding: 4px 10px; border-radius: var(--radius-sm); }
  .menu button:hover:enabled, .menu button:focus-visible { background: var(--selected); }
  .menu button:disabled { opacity: .45; cursor: default; }
  .menu button :global(svg) { color: var(--muted); }
  hr { margin: var(--space-1) 10px; border: 0; border-top: 1px solid var(--edge); }
  kbd { margin-left: auto; color: var(--muted); }
  .usage {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    margin-top: 4px;
    padding: 8px 8px 6px;
    border-top: 1px solid var(--edge);
    font-size: var(--text-sm);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
</style>
