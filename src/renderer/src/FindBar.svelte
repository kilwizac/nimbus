<script lang="ts">
  import { onMount } from 'svelte'
  import { CaseSensitive, ChevronDown, ChevronUp, CircleX, Search, X } from '@lucide/svelte'
  import { findRanges } from './find'

  let { content, onclose }: { content?: HTMLElement; onclose: () => void } = $props()

  let input = $state<HTMLInputElement>()
  let query = $state('')
  let matchCase = $state(false)
  let ranges: Range[] = []
  let count = $state(0)
  let index = $state(0)
  const opener = document.activeElement

  function close() {
    onclose()
    if (opener instanceof HTMLElement) opener.focus({ preventScroll: true })
  }

  function key(event: KeyboardEvent) {
    if (event.isComposing) return
    if (event.key === 'Escape') close()
    else if (event.key === 'Enter' && event.target === input) step(event.shiftKey ? -1 : 1)
    else return
    event.stopPropagation()
    event.preventDefault()
  }

  function draw() {
    CSS.highlights.set('find', new Highlight(...ranges))
    const current = ranges[index]
    if (current) CSS.highlights.set('find-current', Object.assign(new Highlight(current), { priority: 1 }))
    else CSS.highlights.delete('find-current')
  }

  function search(latest = false) {
    ranges = content && query ? findRanges(content, query, matchCase) : []
    count = ranges.length
    const last = Math.max(0, count - 1)
    index = latest ? last : Math.min(index, last)
    draw()
  }

  function reveal() {
    const range = ranges[index]
    if (!range) return
    const parent = range.startContainer.parentElement
    parent?.scrollIntoView({ block: 'center', inline: 'nearest' })
    const scroller = parent?.closest('pre, table')
    if (scroller && scroller.scrollWidth > scroller.clientWidth) {
      const match = range.getBoundingClientRect()
      const area = scroller.getBoundingClientRect()
      if (match.left < area.left || match.right > area.right) {
        scroller.scrollLeft += match.left - area.left - area.width / 3
      }
    }
  }

  function clear() {
    query = ''
    search()
    input?.focus()
  }

  function typed() {
    // The latest match is the likeliest one, and the conversation is usually already at the end.
    search(true)
    reveal()
  }

  function step(direction: number) {
    if (!count) return
    index = (index + direction + count) % count
    draw()
    reveal()
  }

  export function focus() {
    input?.select()
  }

  onMount(() => {
    input?.focus()
    // Replies keep arriving, and steps open and close.
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new MutationObserver(() => { timer ??= setTimeout(() => { timer = undefined; search() }, 150) })
    if (content) observer.observe(content, { childList: true, subtree: true, characterData: true, attributeFilter: ['open'] })
    return () => {
      clearTimeout(timer)
      observer.disconnect()
      CSS.highlights.delete('find')
      CSS.highlights.delete('find-current')
    }
  })
</script>

<div class="find ui-popover" role="search" aria-label="Find in conversation">
  <Search size={16} />
  <input bind:this={input} bind:value={query} oninput={typed} aria-label="Find in conversation" placeholder="Find in conversation" spellcheck="false" onkeydown={key} />
  {#if query}
    <button class="icon" aria-label="Clear search" title="Clear search" onkeydown={key} onclick={clear}><CircleX size={15} /></button>
  {/if}
  <button class="icon case" aria-label="Match case" title="Match case" aria-pressed={matchCase} onkeydown={key}
    onclick={() => { matchCase = !matchCase; typed() }}><CaseSensitive size={19} /></button>
  <span class="count" role="status">{query ? (count ? `${index + 1} of ${count}` : 'No matches') : ''}</span>
  <button class="icon" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!count} onkeydown={key} onclick={() => step(-1)}><ChevronUp size={16} /></button>
  <button class="icon" aria-label="Next match" title="Next match (Enter)" disabled={!count} onkeydown={key} onclick={() => step(1)}><ChevronDown size={16} /></button>
  <button class="icon" aria-label="Close find" title="Close (Esc)" onkeydown={key} onclick={close}><X size={16} /></button>
</div>

<style>
  .find {
    flex: none;
    align-self: flex-end;
    margin: var(--space-1) var(--space-6) var(--space-2) 0;
    width: min(462px, 100% - 2 * var(--space-6));
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 5px 6px 5px var(--space-3);
  }
  .find > :global(svg) { color: var(--muted); }
  input { flex: 1; min-width: 0; padding: var(--space-1) 6px; background: none; border: 0; user-select: text; }
  input::placeholder { color: var(--muted); }
  input:focus-visible { outline: none; }
  .find:has(input:focus) { border-color: var(--focus); }
  button.case[aria-pressed=true] { color: var(--accent); background: var(--accent-soft); box-shadow: inset 0 0 0 1px var(--accent); }
  .count { min-width: 83px; padding-inline: var(--space-2); text-align: center; font-size: var(--text-sm); color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  button:disabled { opacity: .4; cursor: default; }
  :global(::highlight(find)) { background: color-mix(in srgb, var(--warning) 28%, var(--canvas)); color: var(--text); }
  :global(::highlight(find-current)) { background: var(--warning); color: var(--canvas); }
</style>
