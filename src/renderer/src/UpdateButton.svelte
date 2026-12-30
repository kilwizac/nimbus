<script lang="ts">
  let { version, ask, onrestart, onopen }: {
    version: string
    // Whether restarting would interrupt anything.
    ask: boolean
    onrestart: () => void
    onopen: (open: boolean) => void
  } = $props()

  let popover = $state<HTMLDivElement>()

  export function restart() {
    if (ask) popover?.showPopover()
    else onrestart()
  }
</script>

<button class="update" title="Nimbus {version} is ready" popovertarget={ask ? 'update' : undefined}
  onclick={ask ? undefined : onrestart}>Restart to update</button>
<div id="update" class="confirm" popover="auto" role="dialog" aria-label="Restart to update" bind:this={popover}
  ontoggle={event => onopen(event.newState === 'open')}>
  <p>Restarting stops running agents and closes terminals. Your conversations will be here when Nimbus opens again. Or keep working, and Nimbus updates when you close it.</p>
  <button onclick={onrestart}>Restart</button>
</div>

<style>
  .update {
    anchor-name: --update;
    flex: none;
    padding: 4px 11px;
    border-radius: 999px;
    font-size: 12.5px;
    font-weight: 500;
    color: #b7caff;
    background: #242c40;
    border: 1px solid #394868;
  }
  .update:hover { border-color: var(--accent); }
  .confirm {
    position-anchor: --update;
    position-area: bottom span-right;
    inset: auto;
    width: 280px;
    margin: 8px 0 0;
    padding: 13px 16px 11px;
    color: var(--text);
    background: #1c1f26;
    border: 1px solid var(--edge);
    border-radius: 12px;
    box-shadow: 0 12px 32px #00000059;
    -webkit-app-region: no-drag;
    transition: opacity 120ms;
  }
  @starting-style { .confirm:popover-open { opacity: 0; } }
  p { color: var(--muted); font-size: 13px; line-height: 1.5; }
  .confirm button { margin: 8px 0 0 auto; font-size: 13px; font-weight: 500; color: var(--accent); }
  .confirm button:hover { text-decoration: underline; }
</style>
