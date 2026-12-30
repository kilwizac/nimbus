const blocks = 'p, li, pre, td, th, h1, h2, h3, h4, h5, h6, summary, .notice, .step, .divider-line'

// Matches in what's on screen. Words can cross bold or code, but not from one paragraph to the next.
export function findRanges(root: HTMLElement, query: string, matchCase = false) {
  const ranges: Range[] = []
  if (!query) return ranges
  const needle = matchCase ? query : query.toLowerCase()
  let block: Element | null = null
  let text = ''
  let parts: { node: Text; start: number }[] = []

  function place(offset: number) {
    const part = parts.findLast(item => item.start <= offset)!
    return [part.node, offset - part.start] as const
  }

  function finish() {
    const lower = matchCase ? text : text.toLowerCase()
    // A few letters change length in lower case, which would shift every match after them.
    const source = lower.length === text.length ? lower : text
    for (let at = source.indexOf(needle); at >= 0; at = source.indexOf(needle, at + needle.length)) {
      const range = new Range()
      range.setStart(...place(at))
      const [end, offset] = place(at + needle.length - 1)
      range.setEnd(end, offset + 1)
      ranges.push(range)
    }
    text = ''
    parts = []
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    const parent = node.parentElement
    if (!parent || parent.closest('button, .author, [aria-hidden="true"], textarea') || !parent.checkVisibility()) continue
    const owner = parent.closest(blocks)
    if (owner !== block) {
      finish()
      block = owner
    }
    parts.push({ node, start: text.length })
    text += node.data
  }
  finish()
  return ranges
}
