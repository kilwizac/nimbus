<script lang="ts">
  import { ArrowUpRight, Check, Copy, Layers } from '@lucide/svelte'
  import { diffLines } from 'diff'
  import type { Diff } from '@agentclientprotocol/sdk/unstable'
  import type { Tool } from '../../shared/bridge'
  import { blockCopy } from './Markdown.svelte'
  import { isToolRunning, maxOutput, plainOutput } from './workspace'

  let { tool, output = '', onopensession }: {
    tool: Tool
    output?: string
    onopensession?: (sessionId: string) => void
  } = $props()

  let copiedSession = $state<{ id: string; failed?: boolean }>()
  $effect(() => {
    if (!copiedSession) return
    const timer = setTimeout(() => copiedSession = undefined, 2000)
    return () => clearTimeout(timer)
  })

  async function copySessionId(sessionId: string) {
    try {
      await window.nimbus.copyText(sessionId)
      copiedSession = { id: sessionId }
    } catch {
      copiedSession = { id: sessionId, failed: true }
    }
  }

  let printed = $derived(plainOutput(output))
  // Codex sends the full output again if some of it was missed.
  let repeated = $derived(!!printed && tool.content?.some(item =>
    item.type === 'content' && item.content.type === 'text' && item.content.text.includes(printed)))

  function changes({ oldText, newText }: Diff) {
    // Bound diff work, never the preview. For very large rewrites show both
    // versions in full even if the line matching budget runs out.
    return diffLines(oldText ?? '', newText, { timeout: 75, maxEditLength: 1500 }) ?? [
      { value: oldText ?? '', removed: true, added: false },
      { value: newText, removed: false, added: true }
    ]
  }

  function display(value: unknown) {
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  }

  function commandText(text: string) {
    return /[\x1b\r]/.test(text) ? plainOutput(text) : text
  }
</script>

{#snippet outputBlock(text: string, label = 'Output')}
  <div class="result">
    <div class="heading">
      <small>{label}</small>
      <div {@attach node => {
        const button = blockCopy('output', () => text)
        node.append(button)
        return () => button.remove()
      }}></div>
    </div>
    <pre>{text}</pre>
  </div>
{/snippet}

<div class="details">
  {#each tool.locations ?? [] as location (location)}
    {#if location.line != null || !tool.content?.some(item => item.type === 'diff' && item.path === location.path)}
      <div class="path">{location.path}{location.line != null ? ':' + location.line : ''}</div>
    {/if}
  {/each}
  {#each tool.content ?? [] as item (item)}
    {#if item.type === 'diff'}
      <div class="file">
        <div class="path">{item.path}</div>
        <pre aria-label="Proposed changes">{#each changes(item) as chunk (chunk)}<span
          class={{ added: chunk.added, removed: chunk.removed }}
        >{chunk.value.replace(/^(?!$)/gm, chunk.added ? '+ ' : chunk.removed ? '− ' : '  ')}</span>{/each}{#if !item.oldText && !item.newText}(empty){/if}</pre>
      </div>
    {:else if item.type === 'content'}
      {#if item.content.type === 'text'}
        {#if tool.kind === 'execute' || (printed && item.content.text.includes(printed))}
          {@render outputBlock(commandText(item.content.text))}
        {:else}
          <pre>{item.content.text}</pre>
        {/if}
      {:else if item.content.type === 'resource' && 'text' in item.content.resource}
        <div class="path">{item.content.resource.uri}</div>
        <pre>{item.content.resource.text}</pre>
      {:else if item.content.type === 'resource_link'}
        <pre>{item.content.name} · {item.content.uri}</pre>
      {:else}
        <small>Attached {item.content.type}</small>
      {/if}
    {:else if item.type === 'session'}
      {const shortId = $derived(item.sessionId.length > 16 ? item.sessionId.slice(0, 12) + '…' : item.sessionId)}
      <div class="session-row">
        {#if onopensession}
          <button type="button" class="session-chip" title={'Inspect subagent session ' + item.sessionId}
            onclick={() => onopensession(item.sessionId)}>
            <Layers size={13} />
            <span>Subagent session</span>
            <code>{shortId}</code>
            <ArrowUpRight size={13} />
          </button>
        {:else}
          <button type="button" class="session-chip" title={'Copy session ID: ' + item.sessionId}
            onclick={() => copySessionId(item.sessionId)}>
            <Layers size={13} />
            <span>Subagent session</span>
            <code>{shortId}</code>
            {#if copiedSession?.id === item.sessionId}
              {#if copiedSession.failed}<span class="failed">Copy failed</span>{:else}<Check size={12} color="var(--success)" /><span class="copied">Copied</span>{/if}
            {:else}
              <Copy size={12} />
            {/if}
          </button>
        {/if}
      </div>
    {/if}
  {/each}
  {#if tool.rawInput != null}
    <small>Input</small>
    {#if typeof tool.rawInput === 'object' && !Array.isArray(tool.rawInput) && Object.keys(tool.rawInput).length}
      {#each Object.entries(tool.rawInput) as [key, value] (key)}
        <pre><b>{key}</b>{'\n' + display(value)}</pre>
      {/each}
    {:else}
      <pre>{display(tool.rawInput)}</pre>
    {/if}
  {/if}
  {#if tool.rawOutput != null}
    {@render outputBlock(commandText(display(tool.rawOutput)))}
  {/if}
  {#if printed && !repeated}
    {@render outputBlock(printed, output.length < maxOutput ? 'Output' : 'Output (only the end is kept)')}
  {:else if !printed && !isToolRunning(tool) && tool.content?.some(item => item.type === 'terminal')}
    <small>No output</small>
  {/if}
  {#if tool.exitCode}<small class="exit">Exit code {tool.exitCode}</small>{/if}
</div>

<style>
  .details { display: grid; gap: var(--space-2); grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; user-select: text; }
  .path, pre { font: var(--activity-size, var(--text-sm))/1.55 var(--font-mono); white-space: pre-wrap; }
  .path { padding: var(--space-1) 0; color: var(--muted); }
  pre, .result { border-radius: var(--radius-md); background: var(--canvas); }
  pre { margin: 0; padding: var(--space-2) var(--space-3); overflow-x: auto; color: var(--text); tab-size: 2; }
  .result { background: var(--panel); }
  .heading { display: flex; align-items: center; justify-content: space-between; padding-left: var(--space-3); }
  .heading :global(button.block-copy) { margin-block: var(--space-1); min-width: 100px; }
  .result:hover :global(button.block-copy) { opacity: 1; }
  .result pre { background: none; padding-top: 0; }
  small, b { color: var(--muted); font-size: var(--text-sm); font-weight: 500; }
  .exit { color: var(--danger); }
  pre span { display: block; margin-inline: calc(-1 * var(--space-3)); padding-inline: var(--space-3); }
  .added { background: var(--diff-add); color: var(--success); }
  .removed { background: var(--diff-remove); color: var(--danger); }
  .session-row { display: flex; flex-wrap: wrap; gap: var(--space-2); }
  .session-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 28px;
    padding: 2px 9px;
    border-radius: var(--radius-md);
    background: var(--surface);
    border: 1px solid var(--edge);
    color: var(--muted);
    font-size: var(--text-sm);
  }
  .session-chip:hover { color: var(--text); border-color: var(--edge-strong); background: var(--hover); }
  .session-chip code { color: var(--text); font-size: 12px; }
  .session-chip .copied { color: var(--success); }
  .session-chip .failed { color: var(--danger); }
</style>
