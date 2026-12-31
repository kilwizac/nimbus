import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { agentIds, type HomeDraft, type WorktreeInfo } from '../shared/bridge'
import { attachmentsSchema } from './attachments'

// What a session needs to carry on after a restart. Without an ACP session ID it starts over with the same settings.
const savedSession = z.object({
  agent: z.enum(agentIds),
  project: z.string(),
  sessionId: z.string().optional(),
  choices: z.partialRecord(z.enum(['model', 'thought_level', 'mode']), z.string()),
  modeBeforeReadOnly: z.object({ from: z.string(), to: z.string() }).optional()
})
export type SavedSession = z.infer<typeof savedSession>

const threadFile = z.object({
  version: z.literal(1),
  sessions: z.record(z.string(), savedSession),
  thread: z.looseObject({
    id: z.uuid(),
    title: z.string(),
    agent: z.enum(agentIds),
    project: z.object({ name: z.string(), path: z.string() }),
    messages: z.array(z.looseObject({ id: z.string(), type: z.string(), text: z.string() }))
  })
})

export const homeDraft = z.object({
  text: z.string().max(100_000),
  attachments: attachmentsSchema.optional(),
  agent: z.enum(agentIds),
  project: z.string().optional()
})

const stateFile = z.object({
  projects: z.array(z.object({ path: z.string(), usedAt: z.number() })).catch([]),
  worktrees: z.array(z.object({
    path: z.string(), branch: z.string(), parentProject: z.string(),
    base: z.string().optional(), baseTree: z.string().optional(), seeded: z.boolean().optional(), applied: z.string().optional()
  })).catch([]),
  draft: homeDraft.optional().catch(undefined)
})
type State = z.infer<typeof stateFile>

// Conversations can hold source code and credentials. Only this user account may read them.
const privately = { encoding: 'utf8', mode: 0o600 } as const

export function readJson<T extends z.ZodType>(path: string, schema: T, fallback: z.infer<T>): z.infer<T> {
  try {
    return schema.parse(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    return fallback
  }
}

export function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path + '.tmp', JSON.stringify(value), privately)
  renameSync(path + '.tmp', path)
}

export class History {
  private readonly threads: string
  private readonly stateFile: string
  private state: State
  // The newest write for each thread. An older one that finishes late must not replace it.
  private latest = new Map<string, number>()
  private writes = 0

  constructor(dir: string) {
    this.threads = join(dir, 'threads')
    this.stateFile = join(dir, 'state.json')
    // Missing on first launch. An unreadable file shouldn't stop the app from opening.
    this.state = readJson(this.stateFile, stateFile, { projects: [], worktrees: [] })
  }

  get projects() {
    return this.state.projects.toSorted((a, b) => b.usedAt - a.usedAt).map(project => project.path)
  }

  get worktrees(): WorktreeInfo[] {
    return this.state.worktrees
  }

  get draft() {
    return this.state.draft
  }

  private update(change: Partial<State>) {
    const state = { ...this.state, ...change }
    writeJson(this.stateFile, state)
    this.state = state
  }

  useProject(path: string) {
    this.update({ projects: [...this.state.projects.filter(item => item.path !== path), { path, usedAt: Date.now() }] })
  }

  forgetProject(path: string) {
    this.update({ projects: this.state.projects.filter(item => item.path !== path) })
  }

  saveWorktrees(worktrees: WorktreeInfo[]) {
    this.update({ worktrees })
  }

  saveDraft(draft: HomeDraft) {
    this.update({ draft })
  }

  load() {
    const saved: z.infer<typeof threadFile>[] = []
    let unreadable = 0
    let names: string[] = []
    try {
      names = readdirSync(this.threads)
    } catch {
      // Nothing has been saved yet.
    }
    for (const name of names) {
      const path = join(this.threads, name)
      // Left behind by a write that never finished. The thread's own file is still whole.
      if (name.endsWith('.tmp')) rmSync(path, { force: true })
      if (!name.endsWith('.json')) continue
      try {
        saved.push(threadFile.parse(JSON.parse(readFileSync(path, 'utf8'))))
      } catch {
        unreadable++
      }
    }
    return { saved, unreadable, ids: names.filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)) }
  }

  private prepare(id: string, sessions: Record<string, SavedSession>, thread: string) {
    const write = ++this.writes
    this.latest.set(id, write)
    mkdirSync(this.threads, { recursive: true, mode: 0o700 })
    return {
      write,
      path: join(this.threads, id + '.json'),
      temporary: join(this.threads, id + '.' + write + '.tmp'),
      text: '{"version":1,"sessions":' + JSON.stringify(sessions) + ',"thread":' + thread + '}'
    }
  }

  // Swapping in a finished file means a crash can't leave half a conversation.
  async save(id: string, sessions: Record<string, SavedSession>, thread: string) {
    const { write, path, temporary, text } = this.prepare(id, sessions, thread)
    try {
      await writeFile(temporary, text, privately)
      if (this.latest.get(id) === write) renameSync(temporary, path)
    } finally {
      rmSync(temporary, { force: true })
    }
  }

  saveNow(id: string, sessions: Record<string, SavedSession>, thread: string) {
    const { path, temporary, text } = this.prepare(id, sessions, thread)
    writeFileSync(temporary, text, privately)
    renameSync(temporary, path)
  }

  delete(id: string) {
    this.latest.delete(id)
    rmSync(join(this.threads, id + '.json'), { force: true })
  }
}
