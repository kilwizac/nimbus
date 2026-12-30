<script lang="ts">
  import { untrack } from 'svelte'
  import { Check, CornerDownRight } from '@lucide/svelte'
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
  let panel: HTMLDivElement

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
    return Array.isArray(choice) ? choice.filter(text => text !== undefined).length : choice === 'project' || choice === 'worktree' ? 1 : 0
  }
  let all = $derived(conflicts.reduce((sum, conflict) => sum + total(conflict), 0))
  let resolved = $derived(conflicts.reduce((sum, conflict) => sum + settled(conflict), 0))

  function firstUnresolved() {
    const group = panel.querySelector<HTMLElement>('[data-unresolved]')
    group?.focus({ preventScroll: true })
    group?.scrollIntoView({ block: 'center' })
  }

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

<div class="conflicts" bind:this={panel}>
  <p>{result.message}</p>
  {#each conflicts as conflict (conflict.path)}
    {const { path } = $derived(conflict)}
    <section aria-label={path}>
      <h3>
        <span class="truncate" title={path}>{path}</span>
        <small class="ui-badge" data-tone={settled(conflict) === total(conflict) ? 'success' : 'warning'}>{settled(conflict)} of {total(conflict)} resolved</small>
      </h3>
      {#if conflict.parts}
        {#each sections(conflict) as { part, before, after }, i (i)}
          {const chosen = $derived(choices[path]?.[i])}
          {const both = $derived(part.project + part.worktree)}
          <div class="conflict" role="group" tabindex="-1" aria-label={`Conflict ${i + 1} in ${path}`} data-unresolved={chosen === undefined || undefined}>
            {#if before}<pre class="around">{before}</pre>{/if}
            {#if editing === path + '\n' + i && Array.isArray(choices[path])}
              <textarea aria-label={`Text for conflict ${i + 1} in ${path}`} spellcheck="false" bind:value={choices[path][i]}
                {@attach node => node.focus()}></textarea>
            {:else}
              <div class="sides">
                {#each sides as side (side)}
                  <button type="button" class={['side', { selected: chosen === part[side] }]} aria-pressed={chosen === part[side]}
                    aria-label={`${names[side]}: ${part[side].trim() || 'nothing'}`} onclick={() => choose(path, i, part[side])}>
                    <small>{names[side]}{#if chosen === part[side]}<Check size={16} />{/if}</small>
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
        <div class="sides" role="group" tabindex="-1" aria-label={`Conflict in ${path}`} data-unresolved={!settled(conflict) || undefined}>
          {#each sides as side (side)}
            <button type="button" class={['side', { selected: choices[path] === side, deletion: conflict[side] === 'deleted' }]} aria-pressed={choices[path] === side} onclick={() => choices[path] = side}>
              <small>{names[side]}{#if choices[path] === side}<Check size={16} />{/if}</small>
              <span>{conflict[side] === 'deleted' ? (side === 'project' ? 'Leave it deleted' : 'Delete the file') : side === 'project' ? 'Keep this version' : 'Use this version'}</span>
            </button>
          {/each}
        </div>
      {/if}
    </section>
  {/each}
  <div class="actions">
    <div class="progress">
      <small role="status">{resolved} of {all} resolved</small>
      <progress value={resolved} max={all} aria-label="Conflicts resolved"></progress>
    </div>
    {#if resolved < all}
      <button type="button" class="jump" onclick={firstUnresolved}><CornerDownRight size={15} />First unresolved</button>
    {/if}
    <button type="button" class="ui-button cancel" onclick={oncancel}>Cancel</button>
    <button type="button" class="ui-button primary" disabled={resolved < all || busy} onclick={apply}>Apply to project</button>
  </div>
</div>

<style>
  .conflicts { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-4); font-size: var(--text-sm); }
  .conflicts > p { margin-top: -10px; color: var(--muted); line-height: 1.5; }
  section { border: 1px solid var(--edge); border-radius: var(--radius-lg); background: var(--canvas); }
  h3 { display: flex; align-items: center; gap: 12px; margin: 0; padding: 9px 12px; font-size: var(--text-body); font-weight: 600; border-bottom: 1px solid var(--line); background: var(--surface); border-radius: var(--radius-lg) var(--radius-lg) 0 0; }
  small { font-size: var(--text-sm); white-space: nowrap; }
  h3 small { margin-left: auto; }
  .conflict { padding: 10px 12px 6px; }
  .conflict + .conflict { border-top: 1px solid var(--edge); }
  section > .sides { padding: 12px; }
  [data-unresolved]:focus { outline: 2px solid var(--focus); outline-offset: -2px; border-radius: var(--radius-md); }
  .sides { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--space-2); }
  .side { flex-direction: column; align-items: stretch; gap: 6px; padding: 10px 12px; text-align: left; background: var(--panel); border: 1px solid var(--edge); border-radius: var(--radius-md); }
  .side small { display: flex; justify-content: space-between; align-items: center; color: var(--muted); font-weight: 550; }
  .side:hover { background: var(--surface); border-color: var(--edge-strong); }
  .side.selected { background: var(--selected); border-color: var(--edge-strong); }
  .selected small { color: var(--text); }
  .deletion span { color: var(--danger); }
  .deletion.selected { border-color: var(--danger); background: var(--diff-remove); }
  pre { margin: 0; font: var(--text-sm)/1.55 var(--font-mono); white-space: pre-wrap; overflow-wrap: anywhere; tab-size: 2; }
  .side pre { max-height: 32vh; overflow: auto; }
  .around { padding: 4px 12px; color: var(--muted); }
  .custom { margin-top: 8px; padding: 8px 12px; background: var(--selected); border-left: 2px solid var(--edge-strong); }
  textarea {
    display: block;
    width: 100%;
    min-height: 80px;
    max-height: 40vh;
    field-sizing: content;
    padding: 8px 12px;
    font: var(--text-sm)/1.55 var(--font-mono);
    color: var(--text);
    background: var(--panel);
    border: 1px solid var(--edge-strong);
    border-radius: var(--radius-md);
    resize: vertical;
    tab-size: 2;
  }
  .more { display: flex; justify-content: flex-end; gap: var(--space-1); margin-top: 4px; }
  .more button, .jump { min-height: 28px; gap: 6px; padding: 0 9px; border-radius: var(--radius-sm); }
  .more button:hover, .jump:hover { background: var(--hover); }
  .more button[aria-pressed="true"] { color: var(--accent); background: var(--selected); }
  .actions { position: sticky; bottom: -22px; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: -22px; padding: 12px 0 18px; background: var(--panel); border-top: 1px solid var(--edge); }
  .progress { display: grid; gap: 4px; font-variant-numeric: tabular-nums; }
  progress { width: 100%; height: 6px; accent-color: var(--success); }
  .jump { color: var(--accent); }
  .cancel { margin-left: auto; }
</style>
