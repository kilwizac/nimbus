<script lang="ts">
  import { onDestroy, type Snippet } from 'svelte'
  import { CircleAlert, LoaderCircle, Sparkles } from '@lucide/svelte'
  import type { HandoffDistillResult } from '../../shared/bridge'
  import { errorText } from './workspace'

  let {
    lead,
    canReset = false,
    onreset,
    label = 'Distill',
    busyLabel = 'Distilling…',
    ondistill,
    onapply,
    oncancel,
    busy = $bindable(false)
  }: {
    lead: Snippet
    canReset?: boolean
    onreset?: () => void
    label?: string
    busyLabel?: string
    ondistill?: () => Promise<HandoffDistillResult>
    onapply: (result: HandoffDistillResult) => void
    oncancel?: () => void
    busy?: boolean
  } = $props()

  let error = $state('')
  let statusText = $state('')
  let seq = 0

  export function cancel() {
    if (!busy) return
    seq++
    busy = false
    oncancel?.()
  }

  export function reset() {
    cancel()
    error = ''
  }

  async function run() {
    if (!ondistill || busy) return
    const token = ++seq
    busy = true
    statusText = busyLabel
    error = ''
    try {
      const result = await ondistill()
      if (token !== seq) return
      onapply(result)
    } catch (e) {
      if (token === seq) error = errorText(e)
    } finally {
      if (token === seq) busy = false
    }
  }

  onDestroy(cancel)
</script>

<div class="bar">
  {@render lead()}
  {#if canReset || ondistill}
    <div class="controls">
      {#if canReset && onreset}
        <button type="button" class="ui-button compact" onclick={onreset}>Reset</button>
      {/if}
      {#if ondistill}
        {#if busy}
          <span class="status" role="status">
            <LoaderCircle size={14} class="spin" />
            <span>{statusText}</span>
          </span>
          <button type="button" class="ui-button compact" onclick={cancel}>Cancel</button>
        {:else}
          <button type="button" class="ui-button compact" onclick={run}>
            <Sparkles size={14} />{label}
          </button>
        {/if}
      {/if}
    </div>
  {/if}
</div>
{#if error}
  <p class="ui-alert" role="alert"><CircleAlert size={14} /><span>{error}</span></p>
{/if}

<style>
  .bar, .controls, .status {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .bar { flex-wrap: wrap; }
  .controls { margin-left: auto; }
  .status { color: var(--muted); font-size: var(--text-sm); }
</style>
