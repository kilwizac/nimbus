<script lang="ts">
  import { RefreshCw } from '@lucide/svelte'

  let { version, ask, onrestart, onopen }: {
    version: string
    // Whether restarting would interrupt anything.
    ask: boolean
    onrestart: () => void
    onopen: (open: boolean) => void
  } = $props()

  let popover = $state<HTMLDivElement>()
  let trigger = $state<HTMLButtonElement>()
  let keepWorking = $state<HTMLButtonElement>()

  export function restart() {
    if (!ask) return onrestart()
    trigger?.focus()
    popover?.showPopover()
  }
</script>

<button class="update ui-button" bind:this={trigger} title="Restart to update · Nimbus {version} is ready" aria-label="Restart to update"
  popovertarget={ask ? 'update' : undefined} onclick={ask ? undefined : onrestart}>
  <RefreshCw size={14} /><span>Restart<span>{' to update'}</span></span>
</button>
<div id="update" class="confirm ui-popover" popover="auto" role="dialog" aria-label="Restart to update" bind:this={popover}
  onbeforetoggle={event => onopen(event.newState === 'open')}
  ontoggle={event => { if (event.newState === 'open') keepWorking?.focus() }}>
  <strong>Nimbus {version} is ready</strong>
  <p>Restarting stops running agents and closes terminals. Your conversations will be here when Nimbus opens again.</p>
  <p>If you keep working, Nimbus updates when you close it.</p>
  <div class="actions">
    <button class="ui-button" bind:this={keepWorking} popovertarget="update" popovertargetaction="hide">Keep working</button>
    <button class="ui-button primary" onclick={onrestart}>Restart</button>
  </div>
</div>

<style>
  .update {
    anchor-name: --update;
    flex: none;
    color: var(--accent);
    background: var(--accent-soft);
    border-color: color-mix(in srgb, var(--accent) 30%, transparent);
  }
  .update:hover:enabled { border-color: var(--accent); }
  @media (max-width: 1080px) {
    .update { padding-inline: var(--space-2); }
    .update :global(svg) { display: none; }
  }
  @media (max-width: 890px) {
    .update span span { display: none; }
  }
  .confirm {
    position-anchor: --update;
    position-area: bottom span-right;
    position-try-fallbacks: flip-inline;
    inset: auto;
    width: 328px;
    margin: 8px 0 0;
    padding: var(--space-4);
    -webkit-app-region: no-drag;
    transition: opacity var(--fast) var(--ease-out);
  }
  @starting-style { .confirm:popover-open { opacity: 0; } }
  strong { font-weight: 600; }
  p { margin-top: var(--space-2); color: var(--muted); font-size: var(--text-sm); line-height: 1.5; }
  .actions { display: flex; justify-content: end; gap: var(--space-2); margin-top: var(--space-4); }
</style>
