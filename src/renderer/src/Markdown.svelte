<script module lang="ts">
  import DOMPurify from 'dompurify'
  import { Marked, type Token } from 'marked'
  import { untrack } from 'svelte'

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
    return clean
  }

  // Changes only what differs, which keeps any text selected in the rest.
  // Rendered elements have no attributes, so names and text are all there is to compare.
  function update(parent: Node, start: number, next: Node) {
    const nodes = [...next.childNodes]
    for (const [i, node] of nodes.entries()) {
      const old = parent.childNodes[start + i]
      if (!old) parent.appendChild(node)
      else if (old.nodeName !== node.nodeName) old.replaceWith(node)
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
    let target = ''
    let shown = 0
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
      const paced = !still && text.startsWith(target) && (target || untrack(() => live))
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
  .markdown { font-size: var(--thread-size, 15px); line-height: 1.65; overflow-wrap: anywhere; overflow-x: auto; }
  .markdown :global(> :first-child) { margin-top: 0; }
  .markdown :global(> :last-child) { margin-bottom: 0; }
  .markdown :global(p) { margin-block: .75em; }
  .markdown :global(:is(h1, h2, h3, h4, h5, h6)) { font-size: 1.1em; margin-block: 1em .5em; }
  .markdown :global(:is(h1, h2)) { font-size: 1.3em; }
  .markdown :global(:is(ul, ol)) { padding-left: 1.5em; }
  .markdown :global(code) { font: .9em/1.55 'Cascadia Code', Consolas, monospace; }
  .markdown :global(:not(pre) > code) { background: var(--selected); padding: .1em .28em; border-radius: 4px; }
  .markdown :global(pre) { background: #191c21; padding: 12px 14px; border-radius: 10px; overflow-x: auto; }
  .markdown :global(blockquote) { margin-inline: 0; padding-left: 14px; border-left: 2px solid #646d80; }
  .markdown :global(table) { border-collapse: collapse; }
  .markdown :global(:is(th, td)) { text-align: left; padding: 6px 10px; border: 1px solid var(--edge); }
</style>
