<script lang="ts">
  import { diffLines } from 'diff'
  import type { Diff } from '@agentclientprotocol/sdk/unstable'
  import type { Tool } from '../../shared/bridge'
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
</script>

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
        <pre>{item.content.text}</pre>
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
    <small>Output</small>
    <pre>{display(tool.rawOutput)}</pre>
  {/if}
  {#if printed && !repeated}
    <small>{output.length < maxOutput ? 'Output' : 'Output (only the end is kept)'}</small>
    <pre>{printed}</pre>
  {:else if !printed && !isToolRunning(tool) && tool.content?.some(item => item.type === 'terminal')}
    <small>No output</small>
  {/if}
  {#if tool.exitCode}<small>Exit code {tool.exitCode}</small>{/if}
</div>

<style>
  .details { display: grid; gap: 6px; grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; }
  .path, pre { font: var(--activity-size, 13px)/1.55 'Cascadia Code', Consolas, monospace; white-space: pre-wrap; }
  .path { padding: 4px 0; color: #d3d9e3; }
  pre { margin: 0; padding: 8px 12px; background: #111318; border-radius: 8px; color: #d9dce3; tab-size: 2; }
  small, b { color: var(--muted); font-size: 12px; font-weight: 500; }
  small { margin-top: 4px; }
  span { display: block; margin-inline: -12px; padding-inline: 12px; }
  .added { background: #214033; color: #a0edc0; }
  .removed { background: #492932; color: #ffb4ba; }
</style>
