<script module lang="ts">
  import DOMPurify from 'dompurify'
  import { Marked } from 'marked'

  function literal({ raw }: { raw: string }) {
    return raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  }

  // Preserve destinations as inert text. Agent replies must never load a
  // remote resource, launch a URL or add interactive elements to the chat.
  const parser = new Marked({ renderer: { html: literal, image: literal, link: literal } })
  function format(text: string) {
    try {
      return DOMPurify.sanitize(parser.parse(text, { async: false }), {
        ALLOWED_TAGS: [
          'p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'hr', 'ul', 'ol', 'li',
          'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'th', 'tbody', 'tr', 'td'
        ],
        ALLOWED_ATTR: [], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false, RETURN_DOM_FRAGMENT: true
      }) ?? text
    } catch {
      return text
    }
  }
</script>

<script lang="ts">
  let { text }: { text: string } = $props()
</script>

<div class="markdown" {@attach node => node.replaceChildren(format(text))}></div>

<style>
  .markdown { font-size: 15px; line-height: 1.65; overflow-wrap: anywhere; overflow-x: auto; }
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
