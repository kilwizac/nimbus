<script lang="ts">
  import { Archive, ArchiveRestore, ArrowRightFromLine, Ellipsis, FolderOpen, Layers } from '@lucide/svelte'
  import { canArchive, threadParticipants, type Thread } from './workspace'

  let { thread, modifier, revealLabel, onopen, onhandoff, onoverview, onarchive, onunarchive, onreveal }: {
    thread: Thread
    modifier: string
    revealLabel: string
    onopen: (open: boolean) => void
    onhandoff: () => void
    onoverview: () => void
    onarchive: () => void
    onunarchive: () => void
    onreveal: () => void
  } = $props()

  let menu = $state<HTMLDivElement>()
  let open = $state(false)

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
<div id="session-menu" class="menu" popover="auto" role="toolbar" aria-orientation="vertical" aria-label="Session actions" tabindex="-1"
  bind:this={menu} onbeforetoggle={event => onopen(event.newState === 'open')} ontoggle={toggled} onkeydown={key}>
  <button disabled={thread.busy} onclick={() => run(onhandoff)}>
    <ArrowRightFromLine size={15} />Hand off session<kbd>{modifier} Shift H</kbd>
  </button>
  {#if !thread.terminal && threadParticipants(thread).length > 1}
    <button onclick={() => run(onoverview)}><Layers size={15} />Thread overview</button>
  {/if}
  {#if thread.archived}
    <button onclick={() => run(onunarchive)}><ArchiveRestore size={15} />Unarchive session</button>
  {:else if !thread.terminal}
    <button disabled={!canArchive(thread)} onclick={() => run(onarchive)}>
      <Archive size={15} />Archive session<kbd>{modifier} Shift A</kbd>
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
  .trigger[aria-expanded="true"] { background: #ffffff0f; color: var(--text); }
  .menu {
    inset: auto;
    position-anchor: --session-menu;
    position-area: bottom span-left;
    width: max-content;
    min-width: 236px;
    margin: 6px 0;
    padding: 4px;
    font-size: 13px;
    color: var(--text);
    background: #1c1f26;
    border: 1px solid var(--edge);
    border-radius: 10px;
    box-shadow: 0 8px 24px #0005;
    transition: opacity 120ms;
  }
  @starting-style { .menu:popover-open { opacity: 0; } }
  .menu button { width: 100%; min-height: 32px; gap: 10px; padding: 4px 8px; border-radius: 6px; }
  .menu button:hover:enabled { background: #ffffff14; }
  .menu button:disabled { opacity: .45; cursor: default; }
  .menu button :global(svg) { color: var(--muted); }
  kbd { margin-left: auto; padding-left: 20px; font-size: 12px; color: var(--muted); }
  .usage {
    display: flex;
    justify-content: space-between;
    gap: 16px;
    margin-top: 4px;
    padding: 8px 8px 6px;
    border-top: 1px solid var(--line);
    font-size: 12px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
</style>
