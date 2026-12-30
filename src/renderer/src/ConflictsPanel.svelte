<script lang="ts">
  import { untrack } from 'svelte'
  import type { ApplyResult, Conflict, Resolution } from '../../shared/bridge'

  let { result, busy, onapply, oncancel }: {
    result: ApplyResult
    busy: boolean
    onapply: (resolution: Resolution) => void
    oncancel: () => void
  } = $props()

  type Side = 'project' | 'worktree'
  const sides: Side[] = ['project', 'worktree']
  const names = { project: 'In your project', worktree: 'In the worktree' }

  let conflicts = $derived(result.conflicts ?? [])
  // One text for each conflict in a file, or a side for a file that can't be merged.
  let choices = $state<Record<string, Side | (string | undefined)[]>>({})
  let editing = $state<string>()

  // The files are different if this comes back a second time, so earlier choices no longer apply.
  $effect.pre(() => {
    void result
    untrack(() => {
      editing = undefined
      choices = Object.fromEntries(conflicts.flatMap(({ path, parts }) =>
        parts ? [[path, parts.filter(part => typeof part !== 'string').map(() => undefined)]] : []))
    })
  })

  const total = (conflict: Conflict) => conflict.parts?.filter(part => typeof part !== 'string').length ?? 1
  function settled({ path }: Conflict) {
    const choice = choices[path]
    return Array.isArray(choice) ? choice.filter(text => text !== undefined).length : choice ? 1 : 0
  }
  let all = $derived(conflicts.reduce((sum, conflict) => sum + total(conflict), 0))
  let resolved = $derived(conflicts.reduce((sum, conflict) => sum + settled(conflict), 0))

  // A conflict and the lines around it, which are the same on both sides.
  function sections({ parts = [] }: Conflict) {
    return parts.flatMap((part, i) => {
      if (typeof part === 'string') return []
      const [before, after] = [parts[i - 1], parts[i + 1]]
      return [{
        part,
        before: typeof before === 'string' ? before.split('\n').slice(0, -1).slice(-2).join('\n') : '',
        after: typeof after === 'string' ? after.split('\n').slice(0, 2).join('\n').trimEnd() : ''
      }]
    })
  }

  function choose(path: string, index: number, text: string) {
    const list = choices[path]
    if (Array.isArray(list)) list[index] = text
    editing = undefined
  }

  function edit(path: string, index: number, text: string) {
    const list = choices[path]
    if (Array.isArray(list)) list[index] ??= text
    editing = path + '\n' + index
  }

  function apply() {
    if (resolved < all || busy) return
    // Everything is chosen by now, so there's a text for each conflict.
    onapply({ version: result.version!, files: $state.snapshot(choices) as Resolution['files'] })
  }
</script>

<div class="conflicts">
  <p>{result.message}</p>
  {#each conflicts as conflict (conflict.path)}
    {const { path } = $derived(conflict)}
    <section aria-label={path}>
      <h3><span class="truncate" title={path}>{path}</span><small>{settled(conflict)} of {total(conflict)} resolved</small></h3>
      {#if conflict.parts}
        {#each sections(conflict) as { part, before, after }, i (i)}
          {const chosen = $derived(choices[path]?.[i])}
          {const both = $derived(part.project + part.worktree)}
          <div class="conflict" role="group" aria-label={`Conflict ${i + 1} in ${path}`}>
            {#if before}<pre class="around">{before}</pre>{/if}
            {#if editing === path + '\n' + i && Array.isArray(choices[path])}
              <textarea aria-label={`Text for conflict ${i + 1} in ${path}`} spellcheck="false" bind:value={choices[path][i]}
                {@attach node => node.focus()}></textarea>
            {:else}
              <div class="sides">
                {#each sides as side (side)}
                  <button type="button" class={['side', { selected: chosen === part[side] }]} aria-pressed={chosen === part[side]}
                    aria-label={`${names[side]}: ${part[side].trim() || 'nothing'}`} onclick={() => choose(path, i, part[side])}>
                    <small>{names[side]}</small>
                    <pre>{part[side].replace(/\r?\n$/, '') || '(nothing)'}</pre>
                  </button>
                {/each}
              </div>
              {#if chosen !== undefined && chosen !== part.project && chosen !== part.worktree && chosen !== both}<pre class="custom">{chosen.trimEnd() || '(nothing)'}</pre>{/if}
            {/if}
            {#if after}<pre class="around">{after}</pre>{/if}
            <div class="more">
              {#if editing === path + '\n' + i}
                <button type="button" onclick={() => editing = undefined}>Done</button>
              {:else}
                <button type="button" aria-pressed={chosen === both} onclick={() => choose(path, i, both)}>Keep both</button>
                <button type="button" onclick={() => edit(path, i, part.project)}>Edit</button>
              {/if}
            </div>
          </div>
        {/each}
      {:else}
        <div class="sides">
          {#each sides as side (side)}
            <button type="button" class={['side', { selected: choices[path] === side }]} aria-pressed={choices[path] === side} onclick={() => choices[path] = side}>
              <small>{names[side]}</small>
              <span>{conflict[side] === 'deleted' ? (side === 'project' ? 'Leave it deleted' : 'Delete the file') : side === 'project' ? 'Keep this version' : 'Use this version'}</span>
            </button>
          {/each}
        </div>
      {/if}
    </section>
  {/each}
  <div class="actions">
    <small role="status">{resolved} of {all} resolved</small>
    <button type="button" onclick={oncancel}>Cancel</button>
    <button type="button" class="primary" disabled={resolved < all || busy} onclick={apply}>Apply to project</button>
  </div>
</div>

<style>
  .conflicts { display: grid; gap: 14px; font-size: 13px; }
  .conflicts > p { margin-top: -10px; color: var(--muted); line-height: 1.5; }
  section { min-width: 0; border: 1px solid var(--line); border-radius: 10px; }
  h3 { display: flex; align-items: center; gap: 12px; margin: 0; padding: 9px 12px; font-size: 13px; font-weight: 500; border-bottom: 1px solid var(--line); }
  small { font-size: 12px; color: var(--muted); white-space: nowrap; }
  h3 small { margin-left: auto; }
  .conflict { padding: 10px 12px 6px; }
  .conflict + .conflict { border-top: 1px solid var(--line); }
  section > .sides { padding: 12px; }
  .sides { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .side { flex-direction: column; align-items: stretch; gap: 4px; padding: 8px 10px; text-align: left; border: 1px solid var(--edge); border-radius: 8px; }
  .side:hover { background: var(--hover); border-color: #50545d; }
  .side.selected { background: #262f42; border-color: var(--accent); }
  pre { margin: 0; font: 12px/1.55 'Cascadia Code', Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 2; color: #d9dce3; }
  .side pre { max-height: 32vh; overflow: auto; scrollbar-width: thin; }
  .around { padding: 4px 11px; color: #7d838d; }
  .custom { margin-top: 8px; padding: 8px 10px; border: 1px solid var(--accent); border-radius: 8px; }
  textarea {
    display: block;
    width: 100%;
    min-height: 80px;
    max-height: 40vh;
    field-sizing: content;
    padding: 8px 10px;
    font: 12px/1.55 'Cascadia Code', Consolas, monospace;
    color: var(--text);
    background: #111318;
    border: 1px solid var(--accent);
    border-radius: 8px;
    outline: none;
    resize: vertical;
    tab-size: 2;
  }
  .more { display: flex; justify-content: flex-end; gap: 2px; margin-top: 4px; }
  .more button { height: 26px; padding: 0 9px; border-radius: 6px; font-size: 12px; color: var(--muted); }
  .more button:hover { color: var(--text); background: #ffffff12; }
  .more button[aria-pressed="true"] { color: var(--accent); }
  .actions { position: sticky; bottom: -22px; display: flex; align-items: center; gap: 8px; margin-bottom: -22px; padding: 12px 0 18px; background: #1b1d22; border-top: 1px solid var(--line); }
  .actions small { margin-right: auto; }
  .actions button { padding: 7px 12px; border: 1px solid var(--edge); border-radius: 8px; background: var(--surface); }
  .actions .primary { color: #131824; background: var(--accent); border-color: transparent; font-weight: 550; }
  .actions .primary:hover:enabled { background: #bfd0ff; }
  .actions button:disabled { opacity: .45; cursor: default; }
</style>
