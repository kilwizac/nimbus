<script lang="ts">
  import { onMount } from 'svelte'
  import { ChevronDown, ChevronUp, X } from '@lucide/svelte'
  import { findRanges } from './find'

  let { content, onclose }: { content?: HTMLElement; onclose: () => void } = $props()

  let input = $state<HTMLInputElement>()
  let query = $state('')
  let ranges: Range[] = []
  let count = $state(0)
  let index = $state(0)
  const opener = document.activeElement

  function close() {
    onclose()
    if (opener instanceof HTMLElement) opener.focus()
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

  function search() {
    ranges = content && query ? findRanges(content, query) : []
    count = ranges.length
    index = Math.min(index, Math.max(0, count - 1))
    draw()
  }

  function reveal() {
    ranges[index]?.startContainer.parentElement?.scrollIntoView({ block: 'center' })
  }

  function typed() {
    index = 0
    search()
    // The latest match is the likeliest one, and the conversation is usually already at the end.
    index = Math.max(0, count - 1)
    draw()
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

<div class="find" role="search" aria-label="Find in conversation">
  <input bind:this={input} bind:value={query} oninput={typed} aria-label="Find in conversation" placeholder="Find in conversation" spellcheck="false" onkeydown={key} />
  <span class="count" role="status">{query ? (count ? `${index + 1} of ${count}` : 'No matches') : ''}</span>
  <button class="icon" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!count} onkeydown={key} onclick={() => step(-1)}><ChevronUp size={16} /></button>
  <button class="icon" aria-label="Next match" title="Next match (Enter)" disabled={!count} onkeydown={key} onclick={() => step(1)}><ChevronDown size={16} /></button>
  <button class="icon" aria-label="Close find" title="Close (Esc)" onkeydown={key} onclick={close}><X size={16} /></button>
</div>

<style>
  .find {
    position: absolute;
    z-index: 1;
    top: 66px;
    right: 24px;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px 5px 4px 12px;
    background: #1c1f26;
    border: 1px solid var(--edge);
    border-radius: 10px;
    box-shadow: 0 8px 24px #0005;
  }
  input { width: 200px; padding: 4px 0; background: none; border: 0; user-select: text; }
  input:focus-visible { outline: none; }
  .find:focus-within { border-color: var(--accent); }
  .count { min-width: 74px; padding-right: 6px; text-align: right; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
  button:disabled { opacity: .4; cursor: default; }
  :global(::highlight(find)) { background: #5b4a1e; color: #fff3d6; }
  :global(::highlight(find-current)) { background: #f6c676; color: #1a1408; }
</style>
