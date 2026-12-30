import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { agentIds, type AgentId, type ChangeRequest, type Changes, type RejectRequest, type TurnInfo } from '../shared/bridge'
import { NoRepository, Snapshots, type Edit } from './snapshots'

const entry = z.object({ mode: z.string(), id: z.string() })
const snapshot = z.object({ tree: z.string(), skipped: z.array(z.string()) })
const turnSchema = z.object({
  id: z.uuid(),
  project: z.string(),
  // A rejected change can be undone the same way as a turn, but it isn't one.
  kind: z.enum(['turn', 'rejection']),
  label: z.string(),
  agent: z.enum(agentIds),
  at: z.number(),
  before: snapshot,
  after: snapshot.optional(),
  edits: z.array(z.object({ path: z.string(), from: entry.optional(), to: entry.optional() })).optional(),
  added: z.number().optional(),
  removed: z.number().optional(),
  shared: z.boolean().optional(),
  undone: z.boolean().optional(),
  // The agent has been told that these changes are gone.
  told: z.boolean().optional()
})
type Turn = z.infer<typeof turnSchema>
const fileSchema = z.object({ turns: z.array(turnSchema) })

interface Thread { dir: string; snapshots: Snapshots; turns: Turn[] }

const isReverted = (turn: Turn) => turn.kind === 'turn' ? !!turn.undone : !turn.undone

function names(paths: string[]) {
  return paths.slice(0, 3).join(', ') + (paths.length > 3 ? ` and ${paths.length - 3} more` : '')
}

export class Checkpoints {
  private threads = new Map<string, Thread>()
  private running = new Map<string, Turn>()
  private warned = new Set<string>()

  constructor(private readonly root: string) {}

  private open(id: string) {
    let thread = this.threads.get(id)
    if (thread) return thread
    const dir = join(this.root, id)
    thread = { dir, snapshots: new Snapshots(dir), turns: [] }
    try {
      thread.turns = fileSchema.parse(JSON.parse(readFileSync(join(dir, 'turns.json'), 'utf8'))).turns
    } catch {
      // Nothing yet, or damaged. The files in the project are what matters.
    }
    this.threads.set(id, thread)
    return thread
  }

  private save({ dir, turns }: Thread) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = join(dir, 'turns.json')
    writeFileSync(file + '.tmp', JSON.stringify({ turns }), { encoding: 'utf8', mode: 0o600 })
    renameSync(file + '.tmp', file)
  }

  private drop(thread: Thread, turn: Turn) {
    thread.turns = thread.turns.filter(item => item !== turn)
  }

  // Returns what to tell the person when the files couldn't be captured. A folder without Git isn't a problem.
  async begin(threadId: string, id: string, { project, agent, text }: { project: string; agent: AgentId; text: string }) {
    const thread = this.open(threadId)
    try {
      const before = await thread.snapshots.take(project)
      if (this.threads.get(threadId) !== thread || this.running.has(threadId)) return
      const label = text.replace(/\s+/g, ' ').trim().slice(0, 80)
      const turn: Turn = { id, project, agent, kind: 'turn', label, at: Date.now(), before }
      for (const other of this.running.values()) if (other.project === project) other.shared = turn.shared = true
      this.running.set(threadId, turn)
      thread.turns.push(turn)
      this.save(thread)
    } catch (error) {
      if (error instanceof NoRepository || this.warned.has(threadId)) return
      this.warned.add(threadId)
      return 'Nimbus couldn’t save a checkpoint of your files, so changes from this turn can’t be reviewed or undone.'
    }
  }

  private async complete(thread: Thread, turn: Turn) {
    turn.after ??= await thread.snapshots.take(turn.project)
    const { edits, counts } = await thread.snapshots.compare(turn.project, turn.before.tree, turn.after.tree)
    const skipped = new Set([...turn.before.skipped, ...turn.after.skipped])
    turn.edits = edits.filter(edit => !skipped.has(edit.path))
    turn.added = 0
    turn.removed = 0
    for (const { path } of turn.edits) {
      turn.added += counts.get(path)?.added ?? 0
      turn.removed += counts.get(path)?.removed ?? 0
    }
  }

  async finish(threadId: string, id: string, sent: boolean): Promise<TurnInfo | undefined> {
    const thread = this.threads.get(threadId)
    const turn = this.running.get(threadId)
    if (!thread || turn?.id !== id) return
    try {
      if (sent) await this.complete(thread, turn)
    } catch {
      // The folder may be gone, or a file in use. It's completed the next time it's needed.
    }
    this.running.delete(threadId)
    // Closed while the last files were being read.
    if (this.threads.get(threadId) !== thread) return
    if (sent) for (const item of thread.turns) item.told = isReverted(item) || undefined
    if (!sent || turn.edits?.length === 0) this.drop(thread, turn)
    this.save(thread)
    return sent && turn.edits?.length ? this.info(turn) : undefined
  }

  private info(turn: Turn): TurnInfo {
    return {
      id: turn.id, project: turn.project, label: turn.label, agent: turn.agent, at: turn.at,
      files: turn.edits?.length ?? 0, added: turn.added ?? 0, removed: turn.removed ?? 0,
      ...(turn.shared && { shared: true }), ...(turn.undone && { undone: true })
    }
  }

  // A turn that was cut short has no end, so it takes everything up to now.
  private async settle(threadId: string, project: string) {
    const thread = this.open(threadId)
    for (const turn of thread.turns.filter(item => item.project === project && !item.edits && this.running.get(threadId) !== item)) {
      await this.complete(thread, turn)
      if (!turn.edits?.length) this.drop(thread, turn)
      this.save(thread)
    }
    return thread
  }

  // A worktree belongs to one task, so everything since it was created is part of it. In a shared folder,
  // only files that changed during this thread's turns are.
  async changes({ threadId, project, turn }: ChangeRequest, base?: string): Promise<Changes> {
    try {
      const thread = await this.settle(threadId, project)
      const active = this.running.get(threadId)
      const running = active?.project === project ? active : undefined
      const turns = thread.turns.filter(item => item.kind === 'turn' && item.project === project)
      const chosen = turns.find(item => item.id === turn && item.after)
      const listed = turns.filter(item => item !== running).map(item => this.info(item))
      let from = chosen?.before.tree
      let to = chosen?.after?.tree
      const skipped = new Set([...chosen?.before.skipped ?? [], ...chosen?.after?.skipped ?? []])
      if (!from || !to) {
        const current = await thread.snapshots.current(project, turns.flatMap(item => item.edits ?? []), running?.before)
        from = base ?? current.from
        to = current.now.tree
        for (const path of current.now.skipped) skipped.add(path)
      }
      const files = await thread.snapshots.show(project, from, to)
      return { state: 'ready', from, to, files: files.filter(file => !skipped.has(file.path)), skipped: [...skipped], turns: listed }
    } catch (error) {
      if (error instanceof NoRepository) return { state: 'none' }
      throw error
    }
  }

  show(threadId: string, project: string, from: string, to: string) {
    return this.open(threadId).snapshots.show(project, from, to)
  }

  async file(threadId: string, project: string, { from, to, path, oldPath }: { from: string; to: string; path: string; oldPath?: string }) {
    const { before, after } = await this.open(threadId).snapshots.versions(project, from, to, path, oldPath)
    return { old: before.toString('utf8'), new: after.toString('utf8') }
  }

  // Undoes a turn or a rejection, or puts it back.
  async toggle(threadId: string, id: string, check: (project: string) => void): Promise<TurnInfo> {
    const thread = this.open(threadId)
    const project = thread.turns.find(item => item.id === id)?.project
    if (project) {
      check(project)
      await this.settle(threadId, project)
    }
    const turn = thread.turns.find(item => item.id === id)
    if (!turn?.edits || this.running.get(threadId) === turn) throw new Error('There’s nothing to undo here.')
    const back = !turn.undone
    const edits = back ? turn.edits.map(({ path, from, to }): Edit => ({ path, from: to, to: from })) : turn.edits
    const { conflicts } = await thread.snapshots.apply(turn.project, edits)
    if (conflicts.length) {
      throw new Error(`Later changes overlap with these in ${names(conflicts.map(item => item.path))}. Nothing was changed. Undo the later changes first.`)
    }
    turn.undone = back || undefined
    this.save(thread)
    return this.info(turn)
  }

  // Takes a file, or one part of it, back to how it was. Returns what undoes that.
  async reject({ threadId, project, from, to, path, hunk }: RejectRequest) {
    const thread = this.open(threadId)
    const file = (await thread.snapshots.show(project, from, to)).find(item => item.path === path)
    const index = hunk === undefined ? undefined : file?.hunks.findIndex(item => item.id === hunk)
    if (!file || index === -1) throw new Error('This change is no longer there. Refresh and try again.')
    const edits = await thread.snapshots.reversal(project, from, to, file, index)
    const { before, after, paths, conflicts } = await thread.snapshots.apply(project, edits)
    if (conflicts.length) throw new Error('Later changes overlap with this one, so it can’t be taken out by itself. Nothing was changed.')
    if (!paths.length) throw new Error('This change is already gone from your files.')
    const record: Turn = {
      id: randomUUID(), project, kind: 'rejection', label: path, agent: agentIds[0], at: Date.now(), before, after,
      edits: (await thread.snapshots.compare(project, before.tree, after.tree)).edits
    }
    thread.turns.push(record)
    this.save(thread)
    return record.id
  }

  // What an agent has to know before it edits files that no longer look the way it left them.
  note(threadId: string) {
    const changed = this.open(threadId).turns.filter(turn => isReverted(turn) !== !!turn.told)
    const files = [...new Set(changed.flatMap(turn => turn.edits?.map(edit => edit.path) ?? []))]
    if (!files.length) return
    return [
      changed.some(isReverted) ? 'The user undid or rejected some or all of the changes to these files since the last turn:'
        : 'The user put back changes to these files that had been undone:',
      ...files.slice(0, 50).map(file => '- ' + file),
      ...(files.length > 50 ? [`- and ${files.length - 50} more`] : []),
      'Read them again before you edit them, and leave them the way the user has them unless they ask for something else.'
    ].join('\n')
  }

  async delete(threadId: string) {
    const thread = this.open(threadId)
    this.threads.delete(threadId)
    this.running.delete(threadId)
    // Whatever is in use now is deleted the next time Nimbus opens.
    await thread.snapshots.remove().catch(() => {})
  }

  // Left behind when Nimbus closed before it could delete them.
  prune(keep: Set<string>) {
    if (!existsSync(this.root)) return
    for (const name of readdirSync(this.root)) {
      if (!keep.has(name)) rmSync(join(this.root, name), { recursive: true, force: true })
    }
  }
}
