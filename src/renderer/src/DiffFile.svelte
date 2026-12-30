<script lang="ts">
  import { Check, ChevronDown, MessageSquarePlus } from '@lucide/svelte'
  import type { FileChange, Hunk } from '../../shared/bridge'
  import { locate, pairsOf, partsOf, rowsOf, type Anchor, type Note, type Row } from './changes'
  import CommentEditor from './CommentEditor.svelte'
  import { highlight } from './highlight'
  import LineNote from './LineNote.svelte'
  import type { Thread } from './workspace'

  let { file, thread, from, to, split, locked, onreject }: {
    file: FileChange
    thread: Thread
    from: string
    to: string
    split: boolean
    // Why nothing can be accepted or rejected right now.
    locked?: string
    onreject: (hunk?: string) => void
  } = $props()

  let accepted = $derived(new Set(thread.accepted))
  let parts = $derived(partsOf(file))
  let done = $derived(parts.every(id => accepted.has(id)))
  let chosen = $state<boolean>()
  let writing = $state<{ side: Anchor['side']; line: number; code: string }>()
  let section = $state<HTMLElement>()
  let toggle = $state<HTMLButtonElement>()
  // A long file is there when it's wanted, without filling the page.
  let open = $derived(chosen ?? (!!writing || (!done && file.added + file.removed <= 500)))
  // Files are drawn as they come near the window, so a change to hundreds of them opens right away.
  let visible = $state(false)
  let height = $derived(file.hunks.reduce((sum, hunk) => sum + 34 + hunk.lines.length * 22, 0))
  let hunks = $derived(open && visible ? file.hunks.map(hunk => {
    const rows = rowsOf(hunk)
    return { hunk, rows, pairs: split ? pairsOf(rows) : [] }
  }) : [])
  let slash = $derived(file.path.lastIndexOf('/') + 1)
  let label = $derived(file.status === 'renamed' ? 'renamed from ' + file.oldPath : file.status === 'modified' ? '' : file.status)

  let notes = $derived.by(() => {
    const lines = new Map<string, Note[]>()
    const loose: Note[] = []
    const all: Note[] = [
      ...(thread.codeReview?.findings ?? []).map(finding => ({ finding })), ...(thread.comments ?? []).map(comment => ({ comment }))
    ]
    for (const note of all) {
      const anchor = note.comment ?? note.finding
      if (anchor.path !== file.path) continue
      const found = locate(file, anchor)
      if (!found) loose.push(note)
      else {
        const key = anchor.side + found.row[anchor.side]
        lines.set(key, [...lines.get(key) ?? [], note])
      }
    }
    return { lines, loose }
  })

  const notesAt = (row?: Row) => row ? [
    ...(row.type !== 'added' ? notes.lines.get('old' + row.old) ?? [] : []), ...(row.type !== 'removed' ? notes.lines.get('new' + row.new) ?? [] : [])
  ] : []

  function setAccepted(ids: string[], on: boolean) {
    const next = new Set(thread.accepted)
    for (const id of ids) on ? next.add(id) : next.delete(id)
    thread.accepted = [...next]
    chosen = undefined
  }

  function watch(node: HTMLElement) {
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) visible = true }, { rootMargin: '600px' })
    observer.observe(node)
    return () => observer.disconnect()
  }

  export function reveal() {
    if (!open) chosen = true
    requestAnimationFrame(() => {
      toggle?.focus({ preventScroll: true })
      section?.scrollIntoView({ block: 'start', container: 'nearest' } as ScrollIntoViewOptions)
    })
  }

  type Colored = { text: string; html: string }[]
  let colors = $state.raw<{ id: string; old: Colored; new: Colored }>()
  $effect(() => {
    const { id, path, oldPath, hunks } = file
    if (!open || !visible || !hunks.length || colors?.id === id) return
    let stale = false
    window.nimbus.changedFile({ threadId: thread.id, project: thread.project.path, from, to, path, oldPath }).then(versions => {
      if (stale) return
      const read = (code: string, name: string) => {
        const html = highlight(code, name)
        return html ? code.replaceAll('\r\n', '\n').split('\n').map((text, i) => ({ text, html: html[i] })) : []
      }
      colors = { id, old: read(versions.old, oldPath ?? path), new: read(versions.new, path) }
    }).catch(() => {
      // It's still readable without colors.
    })
    return () => { stale = true }
  })

  function colored(row: Row) {
    const side = row.type === 'removed' ? 'old' : 'new'
    const line = colors?.[side][row[side]! - 1]
    return line?.text === row.text ? line.html : undefined
  }

  function write(row: Row) {
    const side = row.type === 'removed' ? 'old' : 'new'
    if (writing?.side !== side || writing.line !== row[side]) writing = { side, line: row[side]!, code: row.text }
  }

  function writeOnHunk(rows: Row[]) {
    write(rows.find(row => row.type === 'added') ?? rows.find(row => row.type === 'removed') ?? rows[0])
  }

  const isWriting = (row?: Row) => !!row && !!writing && row[writing.side] === writing.line && (row.type !== 'same' || writing.side === 'new')

  function comment(text: string) {
    if (writing) thread.comments = [...thread.comments ?? [], { id: crypto.randomUUID(), path: file.path, ...writing, text }]
    writing = undefined
  }

  const heading = (hunk: Hunk) => 'Line ' + (hunk.newLines ? hunk.newStart : hunk.oldStart) + (hunk.heading ? ' · ' + hunk.heading : '')
</script>

{#snippet code(row?: Row)}
  {const html = $derived(row && colored(row))}
  <td class={['code', row?.type ?? 'blank']}>{#if html !== undefined}{@html html}{:else}{row?.text}{/if}{#if row?.open}<small> (no line break at the end)</small>{/if}</td>
{/snippet}

{#snippet number(row: Row | undefined, sides: ('old' | 'new')[])}
  <td class={['number', row?.type ?? 'blank']}>
    {#if row}
      <!-- Out of the tab order, because there's one on every line. Each part has a Comment button. -->
      <button type="button" tabindex="-1" aria-label={'Comment on line ' + (row.new ?? row.old)} title="Comment" onclick={() => write(row)}>
        {#each sides as side (side)}<span>{row[side]}</span>{/each}
      </button>
    {/if}
  </td>
{/snippet}

{#snippet notesRow(rows: (Row | undefined)[], columns: number)}
  {const found = $derived([...new Set(rows.flatMap(notesAt))])}
  {const here = $derived(rows.some(isWriting))}
  {#if found.length || here}
    <tr><td colspan={columns}><div class="notes">
      {#each found as note ((note.comment ?? note.finding).id)}<LineNote {note} {thread} />{/each}
      {#if here && writing}
        {#key writing}<CommentEditor label={`Comment on ${file.path} line ${writing.line}`} action="Add comment" onsave={comment} oncancel={() => writing = undefined} />{/key}
      {/if}
    </div></td></tr>
  {/if}
{/snippet}

<section aria-label={file.path} data-path={file.path} bind:this={section} {@attach watch}>
  <header>
    <button type="button" class="name" aria-expanded={open} title={file.path} bind:this={toggle} onclick={() => chosen = !open}>
      <ChevronDown size={16} />
      <span class="path"><span class="folder">{file.path.slice(0, slash)}</span>{file.path.slice(slash)}</span>
      {#if label}<small class="truncate" title={label}>{label}</small>{/if}
    </button>
    <span class="counts">{#if file.added || !file.removed}<ins>+{file.added}</ins>{/if} {#if file.removed}<del>−{file.removed}</del>{/if}</span>
    {#if done}
      <button type="button" class="act done" disabled={!!locked} title={locked ?? 'Needs review again'} aria-label={'Accepted ' + file.path}
        aria-pressed="true" onclick={() => setAccepted(parts, false)}><Check size={13} />Accepted</button>
    {:else}
      <button type="button" class="act reject" disabled={!!locked} title={locked ?? 'Take these changes out of the file'} aria-label={'Reject ' + file.path}
        onclick={() => onreject()}>Reject</button>
      <button type="button" class="act accept" disabled={!!locked} title={locked ?? 'Keep these changes and mark them as reviewed'} aria-label={'Accept ' + file.path}
        onclick={() => setAccepted(parts, true)}><Check size={14} />Accept</button>
    {/if}
  </header>
  {#if open}
    {#each notes.loose as note ((note.comment ?? note.finding).id)}<LineNote {note} {thread} where="line" />{/each}
    {#if !file.hunks.length}
      <p class="empty">{file.binary ? 'Nimbus can’t show this kind of file.' : file.large ? 'This change is too long to show here.'
        : file.added || file.removed ? '' : file.status === 'modified' ? 'Only the file’s permissions changed.' : file.status === 'renamed' ? 'Renamed without other changes.' : 'The file is empty.'}</p>
    {/if}
    {#if !visible && file.hunks.length}<div style:height={height + 'px'}></div>{/if}
    {#each hunks as { hunk, rows, pairs } (hunk.id)}
      {const kept = $derived(accepted.has(hunk.id))}
      <div class={['hunk', { kept }]} role="group" aria-label={heading(hunk)}>
        <div class="bar">
          <span class="truncate" title={heading(hunk)}>{heading(hunk)}</span>
          <button type="button" class="act" onclick={() => writeOnHunk(rows)}><MessageSquarePlus size={14} />Comment</button>
          {#if file.hunks.length > 1}
            {#if kept}
              <button type="button" class="act done" disabled={!!locked} aria-pressed="true" title={locked ?? 'Needs review again'}
                onclick={() => setAccepted([hunk.id], false)}><Check size={13} />Accepted</button>
            {:else}
              <button type="button" class="act reject" disabled={!!locked} title={locked ?? 'Take only this part out of the file'}
                onclick={() => onreject(hunk.id)}>Reject</button>
              <button type="button" class="act" disabled={!!locked} title={locked ?? 'Keep this part and mark it as reviewed'}
                onclick={() => setAccepted([hunk.id], true)}>Accept</button>
            {/if}
          {/if}
        </div>
        <div class="lines">
          <table class={{ split }}>
            <tbody>
              {#if split}
                {#each pairs as { left, right }, i (i)}
                  <tr>{@render number(left, ['old'])}{@render code(left)}{@render number(right, ['new'])}{@render code(right)}</tr>
                  {@render notesRow(left === right ? [left] : [left, right], 4)}
                {/each}
              {:else}
                {#each rows as row, i (i)}
                  <tr>{@render number(row, ['old', 'new'])}{@render code(row)}</tr>
                  {@render notesRow([row], 2)}
                {/each}
              {/if}
            </tbody>
          </table>
        </div>
      </div>
    {/each}
  {/if}
</section>

<style>
  section { border: 1px solid var(--edge); border-radius: var(--radius-lg); background: var(--canvas); }
  header {
    position: sticky;
    z-index: 1;
    top: 0;
    display: flex;
    align-items: center;
    gap: var(--space-1);
    min-height: 42px;
    padding: 0 8px 0 4px;
    background: var(--surface);
    border-radius: inherit;
  }
  header:not(:last-child) { border-radius: var(--radius-lg) var(--radius-lg) 0 0; border-bottom: 1px solid var(--line); }
  header:has(.name:focus) { background: var(--selected); }
  .name { flex: 1; min-width: 0; gap: 8px; height: 34px; padding: 0 6px; border-radius: var(--radius-sm); text-align: left; font-weight: 600; }
  .name > :global(svg) { color: var(--muted); }
  .name[aria-expanded="false"] > :global(svg) { rotate: -90deg; }
  .name small { max-width: 40%; }
  /* Cuts a long folder from the start, so the file's name stays. */
  .path { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; direction: rtl; unicode-bidi: plaintext; }
  .folder, small { color: var(--muted); font-weight: 400; }
  small { font-size: var(--text-sm); }
  .counts { flex: none; display: flex; gap: 6px; margin-right: 6px; font-size: var(--text-sm); font-variant-numeric: tabular-nums; font-weight: 550; }
  ins, del { text-decoration: none; }
  ins, .act.done { color: var(--success); }
  del, .act.reject { color: var(--danger); }
  .act { flex: none; gap: 5px; height: 28px; padding: 0 9px; border-radius: var(--radius-sm); font-size: var(--text-sm); color: var(--muted); }
  .act:hover:enabled { color: var(--text); background: var(--hover); }
  .act.reject:hover:enabled { color: var(--danger); background: var(--diff-remove); }
  .accept { color: var(--text); font-weight: 550; background: var(--raised); border: 1px solid var(--edge); }
  .accept:hover:enabled { background: var(--selected); border-color: var(--edge-strong); }
  .act:disabled { opacity: .5; }
  .empty { padding: 12px 16px; font-size: var(--text-sm); color: var(--muted); }
  .hunk { content-visibility: auto; contain-intrinsic-size: auto 240px; scroll-margin-top: 44px; }
  .hunk:last-child { border-radius: 0 0 var(--radius-lg) var(--radius-lg); overflow: clip; }
  .hunk + .hunk { border-top: 1px solid var(--edge); }
  .bar { display: flex; align-items: center; gap: 2px; height: 34px; padding: 0 8px 0 14px; font-size: var(--text-sm); color: var(--accent); background: var(--panel); }
  .bar .truncate { flex: 1; min-width: 0; }
  .kept .bar { color: var(--success); }
  .lines { overflow-x: auto; container-type: inline-size; }
  table { width: 100%; border-spacing: 0; font: var(--text-sm)/22px var(--font-mono); font-variant-ligatures: none; tab-size: 2; }
  td { padding: 0; vertical-align: top; }
  .number { width: 1px; user-select: none; background: var(--panel); }
  .number button { width: 100%; justify-content: flex-end; gap: 8px; padding: 0 10px 0 6px; color: var(--muted); }
  .number span { min-width: 4ch; min-height: 22px; text-align: right; }
  .number button:hover { color: var(--text); background: var(--selection); }
  .code { position: relative; padding: 0 12px 0 22px; white-space: pre; user-select: text; }
  .code::before { position: absolute; left: 6px; font-weight: bold; user-select: none; }
  .code small { user-select: none; }
  .added { background: var(--diff-add); }
  .removed { background: var(--diff-remove); }
  .number.added { background: color-mix(in srgb, var(--success) 12%, var(--diff-add)); }
  .number.removed { background: color-mix(in srgb, var(--danger) 12%, var(--diff-remove)); }
  .number.added button { color: var(--success); }
  .number.removed button { color: var(--danger); }
  .code.added::before { content: '+'; color: var(--success); }
  .code.removed::before { content: '−'; color: var(--danger); }
  .blank { background: var(--panel); }
  .split .number { min-width: calc(4ch + 16px); }
  .split .code { min-width: calc(50cqi - 4ch - 16px); }
  .split .code:not(:last-child) { border-right: 1px solid var(--edge); }
  .notes { position: sticky; left: 0; width: 100cqi; display: flow-root; font: var(--text-sm)/1.5 var(--font-ui); }
  /* Quiet colors, so what was added and removed still stands out. */
  .code :global(:is(.hljs-comment, .hljs-quote)) { color: var(--muted); font-style: italic; }
  .code :global(:is(.hljs-keyword, .hljs-selector-tag, .hljs-literal, .hljs-doctag, .hljs-meta .hljs-keyword)) { color: #d7bbff; }
  .code :global(:is(.hljs-string, .hljs-regexp, .hljs-char.escape_, .hljs-meta .hljs-string)) { color: #b3e8b9; }
  .code :global(:is(.hljs-number, .hljs-symbol, .hljs-bullet, .hljs-link, .hljs-variable.constant_)) { color: var(--warning); }
  .code :global(:is(.hljs-title, .hljs-section, .hljs-name)) { color: var(--accent); }
  .code :global(:is(.hljs-type, .hljs-built_in, .hljs-title.class_, .hljs-attr, .hljs-attribute, .hljs-property)) { color: #95dfe7; }
  .code :global(:is(.hljs-variable, .hljs-template-variable, .hljs-selector-class, .hljs-selector-id, .hljs-meta)) { color: #e0c38c; }
  .code :global(.hljs-subst) { color: var(--text); }
</style>
