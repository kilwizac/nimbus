import hljs from 'highlight.js/lib/common'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import powershell from 'highlight.js/lib/languages/powershell'

hljs.registerLanguage('dockerfile', dockerfile)
hljs.registerLanguage('powershell', powershell)

// Longer files stay plain. Coloring one would hold up the page.
const maxLength = 300_000
const others: Record<string, string> = { svelte: 'xml', vue: 'xml', astro: 'xml', jsonl: 'json', json5: 'json', containerfile: 'dockerfile' }

export function languageOf(path: string) {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase()
  const extension = name.slice(name.lastIndexOf('.') + 1)
  return [others[extension] ?? extension, name].find(language => hljs.getLanguage(language))
}

// HTML for each line. The library escapes the code, and the only tags are its own spans.
export function highlight(code: string, path: string): string[] | undefined {
  const language = languageOf(path)
  if (!language || code.length > maxLength) return
  const { value } = hljs.highlight(code.replaceAll('\r\n', '\n'), { language, ignoreIllegals: true })
  // A comment or string can run over several lines. Each line has to close what it opens.
  let open: string[] = []
  return value.split('\n').map(line => {
    const start = open.join('')
    const stack = [...open]
    for (const [tag] of line.matchAll(/<span[^>]*>|<\/span>/g)) tag === '</span>' ? stack.pop() : stack.push(tag)
    open = stack
    return start + line + '</span>'.repeat(stack.length)
  })
}
