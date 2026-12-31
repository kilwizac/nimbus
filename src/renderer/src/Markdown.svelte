<script module lang="ts">
  import DOMPurify from 'dompurify'
  import { Marked, type Token } from 'marked'
  import { untrack } from 'svelte'

  export function blockCopy(kind: 'code' | 'output', read: () => string) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'block-copy'
    const label = `Copy ${kind}`
    button.ariaLabel = button.title = button.textContent = label
    let timer: ReturnType<typeof setTimeout>
    button.onclick = async () => {
      const result = document.createElement('span')
      result.role = 'status'
      try {
        await window.nimbus.copyText(read())
        result.textContent = 'Copied'
      } catch {
        result.textContent = 'Copy failed'
        result.className = 'failed'
      }
      button.replaceChildren(result)
      clearTimeout(timer)
      timer = setTimeout(() => button.textContent = label, 2000)
    }
    return button
  }

  function literal({ raw }: { raw: string }) {
    return raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  }

  // Preserve destinations as inert text. Agent replies must never load a
  // remote resource, launch a URL or add interactive elements to the chat.
  const parser = new Marked({ renderer: { html: literal, image: literal, link: literal } })
  function render(tokens: Token[]) {
    const html = parser.parser(tokens)
    if (!html) return new DocumentFragment()
    const clean = DOMPurify.sanitize(html, {
      ALLOWED_TAGS: [
        'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'hr', 'ul', 'ol', 'li',
        'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'th', 'tbody', 'tr', 'td'
      ],
      ALLOWED_ATTR: [], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false, RETURN_DOM_FRAGMENT: true
    })
    if (!clean) throw new Error('Could not draw this reply.')
    for (const pre of clean.querySelectorAll('pre')) {
      const block = document.createElement('figure')
      pre.replaceWith(block)
      block.append(pre, blockCopy('code', () => pre.textContent))
    }
    return clean
  }

  // Changes only what differs, which keeps any text selected in the rest.
  function update(parent: Node, start: number, next: Node) {
    const nodes = [...next.childNodes]
    for (const [i, node] of nodes.entries()) {
      const old = parent.childNodes[start + i]
      if (!old) parent.appendChild(node)
      else if (old.nodeName !== node.nodeName) old.replaceWith(node)
      else if (old instanceof HTMLButtonElement) continue
      else if (!(old instanceof Text) || !(node instanceof Text)) update(old, 0, node)
      else if (node.data.startsWith(old.data)) old.appendData(node.data.slice(old.length))
      else old.data = node.data
    }
    while (parent.childNodes.length > start + nodes.length) parent.lastChild!.remove()
  }

  // Draws a reply that grows. New lines can only change the last block, so the
  // blocks before it are drawn once and then left alone. A line that's still
  // arriving doesn't count: a lone "2" ends a list, but "2. " continues it.
  function drawer(parent: HTMLElement) {
    let finished = ''
    let nodes = 0
    return (text: string) => {
      text = text.replace(/\r\n?/g, '\n')
      if (!text.startsWith(finished)) finished = '', nodes = 0
      try {
        const lines = parser.lexer(text.slice(finished.length, text.lastIndexOf('\n') + 1))
        const blocks = lines.slice(0, Math.max(0, lines.findLastIndex(token => token.type !== 'space')))
        const done = finished + blocks.map(token => token.raw).join('')
        const settled = text.startsWith(done)
        const next = render(settled ? blocks : [])
        const count = next.childNodes.length
        next.append(render(parser.lexer(text.slice(settled ? done.length : finished.length))))
        update(parent, nodes, next)
        if (settled) finished = done, nodes += count
      } catch {
        parent.textContent = text
        finished = '', nodes = 0
      }
    }
  }
</script>

<script lang="ts">
  let { text, live = false }: { text: string; live?: boolean } = $props()

  // Agents send text in bursts, sometimes a whole reply at once. Spread each
  // burst out so it reads as a steady stream, without falling far behind.
  function stream(node: HTMLElement) {
    const draw = drawer(node)
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    // Decided now. By the time the effect runs, the thread counts as open and its old replies would stream in too.
    let target = untrack(() => live ? '' : text)
    let shown = target.length
    let rate = 0
    let drawn = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    function advance() {
      const now = performance.now()
      shown = Math.min(target.length, shown + rate * (now - drawn))
      drawn = now
      let end = Math.floor(shown)
      // Don't split an emoji.
      if (/[\ud800-\udbff]/.test(target.charAt(end - 1))) end++
      draw(target.slice(0, end))
      timer = shown < target.length ? setTimeout(advance, 30) : undefined
    }

    $effect(() => {
      const paced = !still && text.startsWith(target)
      target = text
      if (!paced) shown = text.length
      const waiting = text.length - shown
      rate = waiting / Math.min(Math.max(300, waiting / 1.5), 1200)
      if (timer) return
      drawn = performance.now()
      advance()
    })
    return () => clearTimeout(timer)
  }
</script>

<div class="markdown" {@attach stream}></div>

<style>
  .markdown { min-width: 0; font-size: var(--thread-size, 15px); line-height: 1.65; overflow-wrap: anywhere; user-select: text; }
  .markdown :global(> :first-child) { margin-top: 0; }
  .markdown :global(> :last-child) { margin-bottom: 0; }
  .markdown :global(:is(p, ul, ol, figure, blockquote, table)) { margin: .8em 0; }
  .markdown :global(:is(h1, h2, h3, h4, h5, h6)) { font-size: 1.1em; line-height: 1.35; font-weight: 630; letter-spacing: -.015em; margin-block: 1.2em .5em; }
  .markdown :global(:is(h1, h2)) { font-size: 1.3em; }
  .markdown :global(:is(ul, ol)) { padding-left: 1.5em; }
  .markdown :global(li::marker) { color: var(--muted); }
  .markdown :global(code) { font-size: .92em; }
  .markdown :global(:not(pre) > code) { background: var(--surface); padding: .08em .28em; border-radius: 4px; box-decoration-break: clone; }
  .markdown :global(figure) { display: flex; align-items: start; background: #1a1b1f; border-radius: var(--radius-lg); }
  .markdown :global(button.block-copy) { width: 90px; max-width: 40%; }
  .markdown :global(pre) { flex: 1; margin: 0; padding: var(--space-3) var(--space-4); overflow-x: auto; line-height: 1.5; tab-size: 2; }
  .markdown :global(blockquote) { padding-left: var(--space-4); border-left: 3px solid var(--edge-strong); color: var(--muted); }
  .markdown :global(table) { display: block; width: fit-content; max-width: 100%; overflow-x: auto; border-spacing: 0; border: 1px solid var(--edge); border-radius: var(--radius-md); }
  .markdown :global(:is(th, td)) { text-align: left; vertical-align: top; padding: .4em .8em; min-width: 8ch; }
  .markdown :global(th) { background: var(--surface); font-weight: 600; }
  .markdown :global(td) { border-top: 1px solid var(--line); }
  .markdown :global(:is(th, td) + :is(th, td)) { border-left: 1px solid var(--line); }
  :global(button.block-copy) {
    flex: none;
    justify-content: center;
    margin: var(--space-2);
    padding: 0 var(--space-2);
    min-height: 28px;
    border-radius: var(--radius-sm);
    font: 500 var(--text-sm)/1.3 var(--font-ui);
    color: var(--muted);
    opacity: 0;
    transition: opacity var(--fast), color var(--fast);
    user-select: none;
  }
  .markdown :global(figure:hover .block-copy),
  :global(button.block-copy:is(:focus-visible, :has(span))) { opacity: 1; }
  :global(button.block-copy:hover) { color: var(--text); }
  :global(button.block-copy span) { color: var(--success); }
  :global(button.block-copy .failed) { color: var(--danger); }
</style>
