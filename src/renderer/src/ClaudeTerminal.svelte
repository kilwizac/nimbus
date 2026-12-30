<script lang="ts">
  import { onMount } from 'svelte'
  import { CircleAlert, LoaderCircle, Terminal as TerminalIcon } from '@lucide/svelte'
  import '@xterm/xterm/css/xterm.css'
  import type { Terminal } from '@xterm/xterm'
  import type { FitAddon } from '@xterm/addon-fit'
  import { preferences } from './preferences.svelte'
  import { errorText } from './workspace'

  let { id, project, visible, onattention, onexit, onnew }: {
    id: string
    project: string
    visible: boolean
    onattention?: () => void
    onexit: () => void
    onnew: () => void
  } = $props()

  let host: HTMLDivElement
  let ended = $state(false)
  let error = $state('')
  let opening = $state(true)
  let view = $state.raw<{ terminal: Terminal; fit: FitAddon }>()

  // Only read when the user attaches this terminal's output to a message.
  export function output() {
    const buffer = view?.terminal.buffer.active
    const lines: string[] = []
    for (let i = 0; i < (buffer?.length ?? 0); i++) {
      const line = buffer!.getLine(i)
      const text = line?.translateToString(true) ?? ''
      if (line?.isWrapped && lines.length) lines[lines.length - 1] += text
      else lines.push(text)
    }
    return lines.join('\n').trim()
  }

  $effect(() => {
    const fontSize = preferences.terminalSize
    if (!view || view.terminal.options.fontSize === fontSize) return
    view.terminal.options.fontSize = fontSize
    // A hidden terminal fits itself when it is shown again.
    if (host.clientWidth) view.fit.fit()
  })

  onMount(() => {
    const api = window.nimbus
    let disposed = false
    let cleanup: (() => void) | undefined

    function finish(reason?: unknown) {
      if (disposed || ended) return
      ended = true
      opening = false
      if (reason) error = errorText(reason)
      onexit()
    }

    async function open() {
      const [{ Terminal }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'), import('@xterm/addon-fit')
      ])
      if (disposed) return
      const ink = getComputedStyle(host)
      const terminal = new Terminal({
        fontFamily: '"Cascadia Mono", Consolas, Menlo, monospace', fontSize: preferences.terminalSize,
        cursorBlink: true, scrollback: 1500,
        theme: {
          background: ink.getPropertyValue('--canvas').trim(),
          foreground: ink.getPropertyValue('--text').trim(),
          selectionBackground: ink.getPropertyValue('--selection').trim()
        }
      })
      const fit = new FitAddon()
      terminal.loadAddon(fit)
      terminal.open(host)
      fit.fit()
      view = { terminal, fit }

      // The emulator owns the screen. No terminal data enters conversation history.
      // Only explicit attention signals (BEL / OSC 9 / OSC 777) surface to the workspace.
      const bell = terminal.onBell(() => { if (!ended) onattention?.() })
      const osc9 = terminal.parser.registerOscHandler(9, () => {
        if (!ended) onattention?.()
        return true
      })
      const osc777 = terminal.parser.registerOscHandler(777, () => {
        if (!ended) onattention?.()
        return true
      })
      const unsubscribe = api.onClaudeTerminal(id, data => {
        if (data === null) {
          terminal.options.disableStdin = true
          finish()
        } else terminal.write(data)
      })
      terminal.onData(data => {
        if (!ended) void api.writeClaudeTerminal(id, data).catch(finish)
      })
      terminal.onResize(size => {
        if (!ended && !opening) void api.resizeClaudeTerminal(id, size).catch(finish)
      })
      let hidden = true
      const observer = new ResizeObserver(() => {
        if (!host.clientWidth || !host.clientHeight) {
          hidden = true
          return
        }
        fit.fit()
        if (hidden && !ended) terminal.focus()
        hidden = false
      })
      observer.observe(host)
      cleanup = () => {
        view = undefined
        observer.disconnect()
        bell.dispose()
        osc9.dispose()
        osc777.dispose()
        unsubscribe()
        terminal.dispose()
      }
      const { cols, rows } = terminal
      await api.openClaudeTerminal({ id, project, cols, rows })
      if (disposed || ended) return
      opening = false
      if (terminal.cols !== cols || terminal.rows !== rows) {
        await api.resizeClaudeTerminal(id, { cols: terminal.cols, rows: terminal.rows })
      }
      if (visible && !disposed) terminal.focus()
    }

    void open().catch(finish)
    return () => {
      disposed = true
      cleanup?.()
    }
  })
</script>

<section hidden={!visible} aria-label="Claude Code terminal">
  <div class="screen" bind:this={host}></div>
  {#if opening}
    <p role="status" class="opening"><LoaderCircle size={17} class="spin" />Opening Claude Code…</p>
  {:else if ended}
    <div class={['ended', { error }]} role="status">
      {#if error}<CircleAlert size={18} />{:else}<TerminalIcon size={18} />{/if}
      <span>{error || 'Terminal session ended'}</span>
      <button class="ui-button" onclick={onnew}>New session</button>
    </div>
  {/if}
</section>

<style>
  section:not([hidden]) { position: relative; display: flex; min-height: 0; flex: 1; flex-direction: column; padding: 4px 16px 14px; }
  .screen { flex: 1; min-height: 0; overflow: hidden; user-select: text; }
  .screen :global(.xterm) { height: 100%; }
  .opening, .ended {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    line-height: 1.5;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
  }
  .opening {
    position: absolute;
    inset: 0;
    margin: auto;
    width: fit-content;
    height: fit-content;
    color: var(--muted);
    pointer-events: none;
  }
  .error { color: var(--danger); border-color: color-mix(in srgb, currentColor 35%, transparent); }
  .ended span { flex: 1; max-height: 28vh; overflow: auto; overflow-wrap: anywhere; user-select: text; }
</style>
