<script lang="ts">
  import { diffLines } from 'diff'
  import type { Diff } from '@agentclientprotocol/sdk/unstable'
  import type { Tool } from '../../shared/bridge'
  import { blockCopy } from './Markdown.svelte'
  import { isToolRunning, maxOutput, plainOutput } from './workspace'

  let { tool, output = '' }: { tool: Tool; output?: string } = $props()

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
      <small>Session {item.sessionId}</small>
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
  pre, .result { border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--canvas); }
  pre { margin: 0; padding: var(--space-2) var(--space-3); overflow-x: auto; color: var(--text); tab-size: 2; }
  .result { background: var(--panel); }
  .heading { display: flex; align-items: center; justify-content: space-between; padding-left: var(--space-3); }
  .heading :global(button.block-copy) { margin-block: var(--space-1); min-width: 100px; }
  .result pre { border: 0; border-radius: 0 0 var(--radius-md) var(--radius-md); border-top: 1px solid var(--line); }
  small, b { color: var(--muted); font-size: var(--text-sm); font-weight: 500; }
  .exit { color: var(--danger); }
  span { display: block; margin-inline: calc(-1 * var(--space-3)); padding-inline: var(--space-3); }
  .added { background: var(--diff-add); color: var(--success); }
  .removed { background: var(--diff-remove); color: var(--danger); }
</style>
