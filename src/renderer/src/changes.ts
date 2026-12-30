import type { AgentId, Attachment, FileChange, Finding } from '../../shared/bridge'
import { agents } from './workspace'

// A line someone said something about. The code is kept to find the line again after the file changes.
export interface Anchor {
  path: string
  side: 'old' | 'new'
  line?: number
  code?: string
}

export interface LineComment extends Anchor {
  id: string
  text: string
  // The agent whose finding it was.
  agent?: AgentId
}

export interface CodeReview {
  id: string
  agent: AgentId
  at: number
  running?: boolean
  error?: string
  summary?: string
  findings: (Finding & Anchor)[]
}

export type Note = { comment: LineComment; finding?: undefined } | { comment?: undefined; finding: CodeReview['findings'][number] }

export interface Row {
  type: 'same' | 'added' | 'removed'
  text: string
  old?: number
  new?: number
  // The last line of the file has no line break.
  open?: boolean
}

export function rowsOf(hunk: FileChange['hunks'][number]) {
  const rows: Row[] = []
  let { oldStart: old, newStart: next } = hunk
  for (const line of hunk.lines) {
    const text = line.slice(1).replace(/\r$/, '')
    if (line[0] === '+') rows.push({ type: 'added', text, new: next++ })
    else if (line[0] === '-') rows.push({ type: 'removed', text, old: old++ })
    else if (line[0] === '\\') rows.at(-1)!.open = true
    else rows.push({ type: 'same', text, old: old++, new: next++ })
  }
  return rows
}

export interface Pair { left?: Row; right?: Row }

// Puts what was removed beside what replaced it.
export function pairsOf(rows: Row[]) {
  const pairs: Pair[] = []
  let first = 0
  for (const row of rows) {
    if (row.type === 'same') {
      pairs.push({ left: row, right: row })
      first = pairs.length
    } else if (row.type === 'removed') {
      if (pairs.slice(first).some(pair => pair.right)) first = pairs.length
      pairs.push({ left: row })
    } else {
      const open = pairs.findIndex((pair, i) => i >= first && !pair.right)
      if (open >= 0) pairs[open].right = row
      else pairs.push({ right: row })
    }
  }
  return pairs
}

const isOn = (row: Row, side: Anchor['side']) => row[side] !== undefined

// Where a comment or finding belongs now: its own line, or the nearest one with the same code.
export function locate(file: FileChange, anchor: Anchor) {
  const { side, line, code } = anchor
  let best: { hunk: string; row: Row; distance: number } | undefined
  for (const hunk of file.hunks) {
    for (const row of rowsOf(hunk)) {
      if (!isOn(row, side) || line === undefined) continue
      const distance = Math.abs(row[side]! - line)
      if (code === undefined ? distance : row.text !== code || (distance && !code.trim())) continue
      if (!best || distance < best.distance) best = { hunk: hunk.id, row, distance }
    }
  }
  return best
}

export function codeAt(files: FileChange[], { path, side, line }: Anchor) {
  const file = files.find(item => item.path === path)
  return file && locate(file, { path, side, line })?.row.text
}

export const partsOf = (file: FileChange) => file.hunks.length ? file.hunks.map(hunk => hunk.id) : [file.id]

export function countFiles(files: number) {
  return files + (files === 1 ? ' file' : ' files')
}

export function place({ path, side, line }: Anchor) {
  return line === undefined ? path : side === 'old' ? `${path}, removed line ${line}` : `${path}:${line}`
}

export function commentsAttachment(comments: LineComment[]): Attachment {
  const paths = new Set(comments.map(comment => comment.path))
  const text = comments.map(comment => [
    place(comment),
    ...(comment.code?.trim() ? ['> ' + comment.code.slice(0, 500)] : []),
    (comment.agent ? `Found by ${agents[comment.agent].name}, and the user wants it fixed: ` : '') + comment.text
  ].join('\n')).join('\n\n')
  return {
    id: crypto.randomUUID(), kind: 'comments', text: text.slice(0, 100_000),
    name: `${comments.length} ${comments.length === 1 ? 'comment' : 'comments'} on ${paths.size === 1 ? [...paths][0] : paths.size + ' files'}`.slice(0, 300)
  }
}

export function findingText({ title, detail }: Finding) {
  return [title, detail].filter(Boolean).join('\n')
}
