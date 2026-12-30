export interface SavedPrompt {
  id: string
  name: string
  text: string
}

const key = 'saved-prompts'

function load(): SavedPrompt[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(items) ? items.filter(item =>
      typeof item?.id === 'string' && typeof item.name === 'string' && typeof item.text === 'string') : []
  } catch {
    return []
  }
}

export const saved = $state({ prompts: load() })

function store(prompts: SavedPrompt[]) {
  localStorage.setItem(key, JSON.stringify(prompts))
  saved.prompts = prompts
}

export function promptName(name: string) {
  return name.trim().replace(/^\/+/, '').toLowerCase().replace(/[\s/]+/g, '-')
}

export function savePrompt(prompt: SavedPrompt) {
  store([...saved.prompts.filter(item => item.id !== prompt.id), prompt].sort((a, b) => a.name.localeCompare(b.name)))
}

export function deletePrompt(id: string) {
  store(saved.prompts.filter(item => item.id !== id))
}

// The next {{blank}} at or after a position, starting over at the end.
export function nextBlank(text: string, from: number) {
  const blanks = [...text.matchAll(/\{\{[^{}]*\}\}/g)]
  const next = blanks.find(match => match.index >= from) ?? blanks[0]
  return next && { start: next.index, end: next.index + next[0].length }
}
