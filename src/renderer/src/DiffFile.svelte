<script lang="ts">
  import { Check, ChevronDown } from '@lucide/svelte'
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
  let section = $state<HTMLElement>()
  let toggle = $state<HTMLButtonElement>()
  // A long file is there when it's wanted, without filling the page.
  let open = $derived(chosen ?? (!done && file.added + file.removed <= 500))
  // Files are drawn as they come near the window, so a change to hundreds of them opens right away.
  let visible = $state(false)
  let height = $derived(file.hunks.reduce((sum, hunk) => sum + 28 + hunk.lines.length * 19.2, 0))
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

  let writing = $state<{ side: Anchor['side']; line: number; code: string }>()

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
    <tr><td colspan={columns} class="notes">
      {#each found as note ((note.comment ?? note.finding).id)}<LineNote {note} {thread} />{/each}
      {#if here && writing}
        {#key writing}<CommentEditor label={`Comment on ${file.path} line ${writing.line}`} action="Add comment" onsave={comment} oncancel={() => writing = undefined} />{/key}
      {/if}
    </td></tr>
  {/if}
{/snippet}

<section aria-label={file.path} bind:this={section} {@attach watch}>
  <header>
    <button type="button" class="name" aria-expanded={open} title={file.path} bind:this={toggle} onclick={() => chosen = !open}>
      <ChevronDown size={14} />
      <span class="path"><span class="folder">{file.path.slice(0, slash)}</span>{file.path.slice(slash)}</span>
      {#if label}<small class="truncate">{label}</small>{/if}
    </button>
    <span class="counts">{#if file.added || !file.removed}<ins>+{file.added}</ins>{/if} {#if file.removed}<del>−{file.removed}</del>{/if}</span>
    {#if done}
      <button type="button" class="act done" disabled={!!locked} title={locked ?? 'Needs review again'} aria-label={'Accepted ' + file.path}
        aria-pressed="true" onclick={() => setAccepted(parts, false)}><Check size={13} />Accepted</button>
    {:else}
      <button type="button" class="act reject" disabled={!!locked} title={locked ?? 'Take these changes out of the file'} aria-label={'Reject ' + file.path}
        onclick={() => onreject()}>Reject</button>
      <button type="button" class="act" disabled={!!locked} title={locked ?? 'Keep these changes and mark them as reviewed'} aria-label={'Accept ' + file.path}
        onclick={() => setAccepted(parts, true)}>Accept</button>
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
          <span class="truncate">{heading(hunk)}</span>
          <button type="button" class="act quiet" onclick={() => writeOnHunk(rows)}>Comment</button>
          {#if file.hunks.length > 1}
            {#if kept}
              <button type="button" class="act done" disabled={!!locked} aria-pressed="true" title={locked ?? 'Needs review again'}
                onclick={() => setAccepted([hunk.id], false)}><Check size={13} />Accepted</button>
            {:else}
              <button type="button" class="act quiet reject" disabled={!!locked} title={locked ?? 'Take only this part out of the file'}
                onclick={() => onreject(hunk.id)}>Reject</button>
              <button type="button" class="act quiet" disabled={!!locked} title={locked ?? 'Keep this part and mark it as reviewed'}
                onclick={() => setAccepted([hunk.id], true)}>Accept</button>
            {/if}
          {/if}
        </div>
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
    {/each}
  {/if}
</section>

<style>
  section { border: 1px solid var(--line); border-radius: 10px; background: #14161a; }
  header {
    position: sticky;
    z-index: 1;
    top: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 36px;
    padding: 0 8px 0 4px;
    background: #191b20;
    border-radius: 10px;
  }
  header:not(:last-child) { border-radius: 10px 10px 0 0; border-bottom: 1px solid var(--line); }
  .name { flex: 1; min-width: 0; gap: 7px; height: 34px; padding: 0 6px; border-radius: 6px; text-align: left; font-size: 13px; }
  .name > :global(svg) { color: var(--muted); }
  .name[aria-expanded="false"] > :global(svg) { rotate: -90deg; }
  .name small { flex: 0 1 auto; }
  /* Cuts a long folder from the start, so the file's name stays. */
  .path { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; direction: rtl; unicode-bidi: plaintext; }
  .folder { color: var(--muted); }
  small { font-size: 12px; color: var(--muted); }
  .counts { flex: none; margin-right: 6px; font-size: 12px; font-variant-numeric: tabular-nums; }
  ins, del { text-decoration: none; }
  ins { color: #7fd1a5; }
  del { color: #f08d95; }
  .act { flex: none; gap: 5px; height: 24px; padding: 0 8px; border-radius: 6px; font-size: 12px; color: var(--muted); }
  .act:hover:enabled { color: var(--text); background: #ffffff12; }
  .act.reject:hover:enabled { color: #ffb4ba; }
  .act.done { color: #7fd1a5; }
  .act:disabled { opacity: .45; cursor: default; }
  .empty { padding: 12px 16px; font-size: 13px; color: var(--muted); }
  .hunk { content-visibility: auto; contain-intrinsic-size: auto 240px; }
  .hunk + .hunk { border-top: 1px solid var(--line); }
  .bar { display: flex; align-items: center; gap: 2px; height: 28px; padding: 0 8px 0 14px; font-size: 12px; color: #7d838d; }
  .bar .truncate { flex: 1; min-width: 0; }
  .quiet { opacity: 0; }
  .hunk:hover .quiet, .hunk:focus-within .quiet { opacity: 1; }
  .hunk .quiet:disabled { opacity: 0; }
  .hunk:hover .quiet:disabled { opacity: .45; }
  .kept table { opacity: .5; }
  table { width: 100%; table-layout: fixed; border-spacing: 0; font: 12px/1.6 'Cascadia Code', Consolas, monospace; font-variant-ligatures: none; tab-size: 2; }
  td { padding: 0; vertical-align: top; }
  .number { width: 88px; user-select: none; }
  .split .number { width: 48px; }
  .number button { width: 100%; justify-content: flex-end; gap: 8px; padding-right: 10px; font-variant-numeric: tabular-nums; color: #686e78; }
  .number span { min-width: 32px; min-height: 1.6em; text-align: right; }
  .split .number span { min-width: 0; }
  .number button:hover { color: var(--accent); background: #a6bcff1f; }
  .code { position: relative; padding: 0 12px 0 18px; white-space: pre-wrap; overflow-wrap: anywhere; color: #d9dce3; user-select: text; }
  .code::before { position: absolute; left: 4px; color: inherit; opacity: .8; user-select: none; }
  .code small { user-select: none; }
  .added { background: #21403370; }
  .removed { background: #49293270; }
  .code.added::before { content: '+'; color: #7fd1a5; }
  .code.removed::before { content: '−'; color: #f08d95; }
  .blank { background: #ffffff05; }
  .split .code { border-right: 1px solid var(--line); }
  .split .code:last-child { border-right: 0; }
  .notes { font: 13px/1.5 'Geist Variable', 'Segoe UI', system-ui, sans-serif; }
  /* Quiet colors, so what was added and removed still stands out. */
  .code :global(:is(.hljs-comment, .hljs-quote)) { color: #8b929d; font-style: italic; }
  .code :global(:is(.hljs-keyword, .hljs-selector-tag, .hljs-literal, .hljs-doctag, .hljs-meta .hljs-keyword)) { color: #c4a7f2; }
  .code :global(:is(.hljs-string, .hljs-regexp, .hljs-char.escape_, .hljs-meta .hljs-string)) { color: #a5d6a7; }
  .code :global(:is(.hljs-number, .hljs-symbol, .hljs-bullet, .hljs-link, .hljs-variable.constant_)) { color: #f2b98a; }
  .code :global(:is(.hljs-title, .hljs-section, .hljs-name)) { color: #8fbcff; }
  .code :global(:is(.hljs-type, .hljs-built_in, .hljs-title.class_, .hljs-attr, .hljs-attribute, .hljs-property)) { color: #7fcfd6; }
  .code :global(:is(.hljs-variable, .hljs-template-variable, .hljs-selector-class, .hljs-selector-id, .hljs-meta)) { color: #e0c38c; }
  .code :global(.hljs-subst) { color: #d9dce3; }
</style>
