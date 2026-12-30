import { spawn } from 'node:child_process'
import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, rm, writeFile } from 'node:fs/promises'
import { delimiter, join, resolve } from 'node:path'
import type { Conflict, FileChange, Hunk } from '../shared/bridge'

// Untracked files over this size are left out, so a forgotten video or database isn't copied on every turn.
const maxNewFile = 10 * 1024 * 1024
const maxNewFiles = 20_000
const maxOutput = 128 * 1024 * 1024
// More than this is too much to read, and slow to show.
const maxLines = 5_000
const maxConflictText = 1024 * 1024
const marker = 31

const settings = [
  'core.fsmonitor=false', 'core.splitIndex=false', 'core.hooksPath=/dev/null', 'core.safecrlf=false', 'core.quotePath=false',
  'submodule.recurse=false', 'merge.conflictStyle=merge'
].flatMap(setting => ['-c', setting])
export const inherited = /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|NAMESPACE)$/i

export interface Entry { mode: string; id: string }
// Paths here start at the root of the repository, which can be above the project.
export interface Edit { path: string; from?: Entry; to?: Entry }
export interface Snapshot { tree: string; skipped: string[] }
export type Resolutions = Record<string, 'project' | 'worktree' | string[]>
export interface Applied { before: Snapshot; after: Snapshot; paths: string[]; conflicts: Conflict[] }

interface Repo { root: string; prefix: string; index: string; env: NodeJS.ProcessEnv }
interface Options { env?: NodeJS.ProcessEnv; input?: string | Buffer; timeout?: number }

export class NoRepository extends Error {}

function git(cwd: string, args: string[], { env = process.env, input, timeout = 30_000 }: Options = {}) {
  return new Promise<{ code: number; stdout: Buffer; stderr: string }>((done, fail) => {
    const child = spawn('git', [...settings, ...args], { cwd, env, windowsHide: true, stdio: 'pipe', timeout })
    const chunks: Buffer[] = []
    let size = 0
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > maxOutput) child.kill()
      else chunks.push(chunk)
    })
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-8_000) })
    // Git can stop reading before it has everything.
    child.stdin.on('error', () => {})
    child.on('error', fail)
    child.on('close', code => done({ code: code ?? 255, stdout: Buffer.concat(chunks), stderr }))
    child.stdin.end(input)
  })
}

const same = (a?: Entry, b?: Entry) => a?.id === b?.id && a?.mode === b?.mode
const list = (output: Buffer) => output.toString('utf8').split('\0').filter(Boolean)

function lines(content: Buffer) {
  const found: Buffer[] = []
  for (let start = 0; start < content.length;) {
    const end = content.indexOf(10, start)
    found.push(content.subarray(start, end < 0 ? undefined : end + 1))
    if (end < 0) break
    start = end + 1
  }
  return found
}

function parseHunks(patch: string, path: string) {
  const hunks: Hunk[] = []
  const seen = new Map<string, number>()
  const rows = patch.split('\n')
  let added = 0
  let removed = 0
  for (let i = 0; i < rows.length; i++) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(rows[i])
    if (!head) continue
    const [oldLines, newLines] = [Number(head[2] ?? 1), Number(head[4] ?? 1)]
    const body: string[] = []
    // Count instead of looking for the next header. A changed line can look like one.
    for (let old = 0, next = 0; old < oldLines || next < newLines || rows[i + 1]?.startsWith('\\');) {
      const row = rows[++i]
      if (row === undefined) break
      if (row[0] !== '+' && row[0] !== '\\') old++
      if (row[0] !== '-' && row[0] !== '\\') next++
      if (row[0] === '+') added++
      if (row[0] === '-') removed++
      // Git can be set to leave blank lines without their leading space.
      body.push(row || ' ')
    }
    // Moves with the change when lines are added above it, so what was accepted stays accepted.
    const key = createHash('sha256').update(path + '\0' + body.filter(row => row[0] !== ' ').join('\n')).digest('hex').slice(0, 20)
    const count = seen.get(key) ?? 0
    seen.set(key, count + 1)
    hunks.push({
      id: count ? key + '-' + count : key, oldStart: Number(head[1]), oldLines, newStart: Number(head[3]), newLines, heading: head[5], lines: body
    })
  }
  return { hunks, added, removed }
}

// Copies of a project's files, kept as Git objects outside its repository. Nothing in the project's
// own index, branches or history changes, and deleting the folder removes every copy.
export class Snapshots {
  private queue: Promise<unknown> = Promise.resolve()

  constructor(readonly dir: string) {}

  // One index serves every snapshot of a project, so only files that changed are read again.
  private exclusive<T>(action: () => Promise<T>) {
    const result = this.queue.then(action, action)
    this.queue = result.catch(() => {})
    return result
  }

  private async open(project: string, whole = false): Promise<Repo> {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !inherited.test(name)))
    Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0' })
    const found = await git(project, ['rev-parse', '--show-toplevel', '--show-prefix', '--git-path', 'objects', '--git-path', 'index'], { env })
      .catch(() => { throw new NoRepository('Git isn’t installed, or this folder no longer exists.') })
    const [root, prefix, objects, index] = found.stdout.toString('utf8').split(/\r?\n/)
    if (found.code || !root) throw new NoRepository('This folder isn’t in a Git repository.')
    await mkdir(join(this.dir, 'objects'), { recursive: true, mode: 0o700 })
    const file = join(this.dir, createHash('sha256').update(root).digest('hex').slice(0, 16) + '.index')
    // Starting from the project's index saves reading every file the first time.
    if (!await lstat(file).catch(() => undefined)) await copyFile(resolve(project, index), file).catch(() => {})
    return {
      root, prefix: whole ? '' : prefix, index: file,
      env: {
        ...env, GIT_INDEX_FILE: file, GIT_OBJECT_DIRECTORY: join(this.dir, 'objects'),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: [resolve(project, objects)].map(path => '"' + path.replace(/["\\]/g, '\\$&') + '"').join(delimiter)
      }
    }
  }

  private async run(repo: Repo, args: string[], options: Options = {}) {
    const { code, stdout, stderr } = await git(repo.root, args, { env: repo.env, ...options })
    if (code) throw new Error(stderr.trim().split('\n').at(-1) || 'Git failed.')
    return stdout
  }

  private async capture(repo: Repo): Promise<Snapshot> {
    const scope = repo.prefix || '.'
    const [found, changed] = (await Promise.all([
      this.run(repo, ['ls-files', '-z', '--others', '--exclude-standard', '--', scope]),
      this.run(repo, ['diff-files', '-z', '--name-only', '--ignore-submodules=all', '--', scope])
    ])).map(list)
    if (found.length > maxNewFiles) throw new Error('Too many files that Git doesn’t track or ignore.')
    // A path that ends with a slash is another repository.
    const files = found.filter(path => !path.endsWith('/'))
    const skipped: string[] = []
    const added = [...new Set(changed)]
    for (let i = 0; i < files.length; i += 200) {
      await Promise.all(files.slice(i, i + 200).map(async path => {
        const info = await lstat(join(repo.root, path)).catch(() => undefined)
        if (info) (info.size > maxNewFile ? skipped : added).push(path)
      }))
    }
    if (added.length) await this.run(repo, ['update-index', '-z', '--add', '--remove', '--stdin'], { input: added.join('\0') + '\0' })
    return { tree: (await this.run(repo, ['write-tree'])).toString('utf8').trim(), skipped }
  }

  private async differences(repo: Repo, from: string, to: string) {
    const output = list(await this.run(repo,
      ['diff-tree', '-r', '-z', '--no-renames', '--no-abbrev', '--raw', '--numstat', from, to, '--', ...(repo.prefix ? [repo.prefix] : [])]))
    const edits: Edit[] = []
    const counts = new Map<string, { added: number; removed: number }>()
    for (let i = 0; i < output.length; i++) {
      const raw = /^:(\d+) (\d+) (\w+) (\w+) \w/.exec(output[i])
      if (raw) {
        const entry = (mode: string, id: string) => /^0+$/.test(id) ? undefined : { mode, id }
        edits.push({ path: output[++i], from: entry(raw[1], raw[3]), to: entry(raw[2], raw[4]) })
        continue
      }
      const [added, removed, path] = output[i].split('\t')
      counts.set(path, { added: Number(added) || 0, removed: Number(removed) || 0 })
    }
    // Moving a submodule needs more than its entry.
    return { edits: edits.filter(({ from, to }) => from?.mode !== '160000' && to?.mode !== '160000'), counts }
  }

  private async treeWith(repo: Repo, now: Snapshot, edits: Pick<Edit, 'path' | 'to'>[]) {
    const env = { ...repo.env, GIT_INDEX_FILE: repo.index + '.next' }
    await copyFile(repo.index, env.GIT_INDEX_FILE)
    try {
      const gone = '0'.repeat(now.tree.length)
      // Deletions go first, in case a folder takes a file's place.
      const input = edits.toSorted((a, b) => Number(!!a.to) - Number(!!b.to))
        .map(({ path, to }) => (to ? to.mode + ' ' + to.id : '0 ' + gone) + '\t' + path + '\0').join('')
      if (input) await this.run(repo, ['update-index', '-z', '--replace', '--index-info'], { env, input })
      return (await this.run(repo, ['write-tree'], { env })).toString('utf8').trim()
    } finally {
      await rm(env.GIT_INDEX_FILE, { force: true })
    }
  }

  private async blob(repo: Repo, entry?: Entry) {
    return entry ? this.run(repo, ['cat-file', 'blob', entry.id]) : Buffer.alloc(0)
  }

  private async store(repo: Repo, content: Buffer) {
    return (await this.run(repo, ['hash-object', '-w', '--stdin'], { input: content })).toString('utf8').trim()
  }

  // Undefined when the two versions can only be chosen between.
  private async merge(repo: Repo, project: Entry, from: Entry | undefined, to: Entry) {
    const regular = [project, from, to].every(entry => !entry || entry.mode.startsWith('100'))
    if (!regular) return
    const dir = join(this.dir, 'merge-' + randomUUID())
    await mkdir(dir, { recursive: true, mode: 0o700 })
    try {
      const files = ['project', 'start', 'worktree'].map(name => join(dir, name))
      await Promise.all([project, from, to].map(async (entry, i) => writeFile(files[i], await this.blob(repo, entry), { mode: 0o600 })))
      const { code, stdout } = await git(repo.root,
        ['merge-file', '-p', '-q', '--marker-size=' + marker, '-L', 'project', '-L', 'start', '-L', 'worktree', ...files], { env: repo.env })
      if (code > 127) return
      const parts: (Buffer | { project: Buffer; worktree: Buffer })[] = []
      let plain: Buffer[] = []
      let side: Buffer[] | undefined
      let mine: Buffer[] = []
      for (const line of lines(stdout)) {
        const text = line.length < marker + 12 ? line.toString('utf8').trimEnd() : ''
        if (!side && text === '<'.repeat(marker) + ' project') {
          parts.push(Buffer.concat(plain))
          plain = []
          side = mine = []
        } else if (side && text === '='.repeat(marker)) side = []
        else if (side && text === '>'.repeat(marker) + ' worktree') {
          parts.push({ project: Buffer.concat(mine), worktree: Buffer.concat(side) })
          side = undefined
        } else (side ?? plain).push(line)
      }
      parts.push(Buffer.concat(plain))
      return { parts, clean: code === 0, text: stdout.length <= maxConflictText && isUtf8(stdout) }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  take(project: string, whole = false) {
    return this.exclusive(async () => this.capture(await this.open(project, whole)))
  }

  compare(project: string, from: string, to: string, whole = false) {
    return this.exclusive(async () => this.differences(await this.open(project, whole), from, to))
  }

  resolveTree(project: string, commit: string) {
    return this.exclusive(async () =>
      (await this.run(await this.open(project), ['rev-parse', '--verify', commit + '^{tree}'])).toString('utf8').trim())
  }

  // The files now, and the same files without a set of edits. The first edit to each file says how it started.
  // A turn that's still running adds everything that changed since it began.
  current(project: string, edits: Edit[], running?: Snapshot) {
    return this.exclusive(async () => {
      const repo = await this.open(project)
      const now = await this.capture(repo)
      const skipped = new Set([...now.skipped, ...running?.skipped ?? []])
      const latest = running ? (await this.differences(repo, running.tree, now.tree)).edits : []
      const started = new Map<string, Entry | undefined>()
      for (const { path, from } of [...edits, ...latest]) if (!skipped.has(path) && !started.has(path)) started.set(path, from)
      return { now, from: await this.treeWith(repo, now, [...started].map(([path, to]) => ({ path, to }))) }
    })
  }

  show(project: string, from: string, to: string, only?: string[]): Promise<FileChange[]> {
    return this.exclusive(async () => {
      const repo = await this.open(project)
      const local = (path: string) => path.slice(repo.prefix.length)
      const scope = only?.map(path => repo.prefix + path) ?? (repo.prefix ? [repo.prefix] : [])
      const options = ['-r', '-M', '--no-abbrev', from, to, '--', ...scope]
      const [raw, patch] = await Promise.all([
        this.run(repo, ['diff-tree', '-z', '--raw', ...options]),
        this.run(repo, ['diff-tree', '-p', '-U3', '--no-color', '--no-ext-diff', '--no-textconv', ...options])
      ])
      const patches = patch.toString('utf8').split(/^(?=diff --git )/m).filter(text => text.startsWith('diff --git '))
      const output = list(raw)
      const files: FileChange[] = []
      for (let i = 0, index = 0; i < output.length; i++, index++) {
        const [, oldMode, newMode, oldId, newId, letter] = /^:(\d+) (\d+) (\w+) (\w+) (\w)/.exec(output[i]) ?? []
        const old = output[++i]
        const renamed = letter === 'R' || letter === 'C'
        const path = local(renamed ? output[++i] : old)
        if (oldMode === '160000' || newMode === '160000') continue
        const text = patches[index] ?? ''
        // Git writes a file that became a link as two changes.
        const swapped = letter === 'T'
        if (swapped) index++
        const { hunks, added, removed } = parseHunks(swapped ? '' : text, path)
        const large = hunks.reduce((total, hunk) => total + hunk.lines.length, 0) > maxLines
        files.push({
          path, added, removed, hunks: large ? [] : hunks,
          status: letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : renamed ? 'renamed' : 'modified',
          ...(renamed && { oldPath: local(old) }),
          ...(large && { large: true }),
          ...((swapped || /^Binary files /m.test(text.split('\n@@ ', 1)[0])) && { binary: true }),
          // Changes whenever either version does. Files without lines to show are accepted by it.
          id: createHash('sha256').update([path, oldMode, newMode, oldId, newId].join('\0')).digest('hex').slice(0, 20)
        })
      }
      return files
    })
  }

  versions(project: string, from: string, to: string, path: string, oldPath = path) {
    return this.exclusive(async () => {
      const repo = await this.open(project)
      const { edits } = await this.differences(repo, from, to)
      const old = edits.find(edit => edit.path === repo.prefix + oldPath)?.from
      const next = edits.find(edit => edit.path === repo.prefix + path)?.to
      const [before, after] = await Promise.all([this.blob(repo, old), this.blob(repo, next)])
      return { old, next, before, after }
    })
  }

  // The edit that takes a file, or one part of it, back to an earlier version.
  async reversal(project: string, from: string, to: string, file: FileChange, index?: number): Promise<Edit[]> {
    const { old, next, before, after } = await this.versions(project, from, to, file.path, file.oldPath)
    return this.exclusive(async () => {
      const repo = await this.open(project)
      const path = repo.prefix + file.path
      const hunk = index === undefined ? undefined : file.hunks[index]
      // The only part of a new or deleted file is the file.
      if (!hunk || !old || !next) {
        return file.oldPath
          ? [{ path, from: next, to: undefined }, { path: repo.prefix + file.oldPath, from: undefined, to: old }]
          : [{ path, from: next, to: old }]
      }
      const start = (line: number, count: number) => count ? line - 1 : line
      const rows = lines(after)
      const first = start(hunk.newStart, hunk.newLines)
      const oldFirst = start(hunk.oldStart, hunk.oldLines)
      const content = Buffer.concat([
        ...rows.slice(0, first), ...lines(before).slice(oldFirst, oldFirst + hunk.oldLines), ...rows.slice(first + hunk.newLines)
      ])
      return [{ path, from: next, to: { mode: next.mode, id: await this.store(repo, content) } }]
    })
  }

  // Repeats edits on top of whatever is in the project now. Changes every file or none.
  // An edit can also name the version it started from, which is as good as its own when nothing else changed the file.
  apply(project: string, edits: (Edit & { start?: Entry })[], { whole = false, resolutions, expect }: {
    whole?: boolean; resolutions?: Resolutions; expect?: string
  } = {}): Promise<Applied> {
    return this.exclusive(async () => {
      const repo = await this.open(project, whole)
      const before = await this.capture(repo)
      const answers = expect === undefined || expect === before.tree ? resolutions : undefined
      const entries = new Map(await this.entries(repo, before.tree, edits.map(edit => edit.path)))
      const changes: Pick<Edit, 'path' | 'to'>[] = []
      const conflicts: Conflict[] = []
      for (const { path, from, to, ...edit } of edits) {
        const now = entries.get(path)
        if (same(now, to)) continue
        if (same(now, from) || ('start' in edit && same(now, edit.start))) {
          changes.push({ path, to })
          continue
        }
        if (same(from, to)) continue
        const merged = now && to && await this.merge(repo, now, from, to)
        if (merged && merged.clean) {
          const result = { mode: from?.mode === to.mode ? now.mode : to.mode, id: await this.store(repo, Buffer.concat(merged.parts as Buffer[])) }
          if (!same(now, result)) changes.push({ path, to: result })
          continue
        }
        const answer = answers?.[path]
        if (answer === 'project') continue
        if (answer === 'worktree') {
          changes.push({ path, to })
          continue
        }
        const split = merged && merged.text ? merged.parts : undefined
        if (answer && split && answer.length === split.filter(part => !Buffer.isBuffer(part)).length) {
          let next = 0
          const content = split.map(part => {
            if (Buffer.isBuffer(part)) return part
            const text = answer[next++].replace(/\r\n/g, '\n')
            const windows = part.project.includes('\r\n') || part.worktree.includes('\r\n')
            return Buffer.from(windows ? text.replaceAll('\n', '\r\n') : text)
          })
          changes.push({ path, to: { mode: now!.mode, id: await this.store(repo, Buffer.concat(content)) } })
          continue
        }
        conflicts.push({
          path: path.slice(repo.prefix.length), project: now ? 'changed' : 'deleted', worktree: to ? 'changed' : 'deleted',
          ...(split && { parts: split.map(part => Buffer.isBuffer(part) ? part.toString('utf8')
            : { project: part.project.toString('utf8'), worktree: part.worktree.toString('utf8') }) })
        })
      }
      if (conflicts.length || !changes.length) return { before, after: before, paths: [], conflicts }
      const tree = await this.treeWith(repo, before, changes)
      try {
        // Git checks that every file is still the way it was captured before it touches the first one.
        await this.run(repo, ['read-tree', '-m', '-u', before.tree, tree])
      } catch (error) {
        const left = await this.capture(repo).then(now => this.differences(repo, now.tree, tree), () => undefined)
        const started = left && left.edits.length < changes.length
        const names = left?.edits.slice(0, 3).map(edit => edit.path.slice(repo.prefix.length)).join(', ')
        throw new Error(started && names ? 'Some files couldn’t be changed: ' + names + '. Close anything that has them open and try again.'
          : 'Your files changed while Nimbus was working, or one is in use. Nothing was changed. Try again.', { cause: error })
      }
      return { before, after: { tree, skipped: before.skipped }, paths: changes.map(change => change.path), conflicts }
    })
  }

  private async entries(repo: Repo, tree: string, paths: string[]) {
    const wanted = new Set(paths)
    const found: [string, Entry][] = []
    // Windows limits how long a command can be.
    const scope = paths.length <= 50 ? paths : repo.prefix ? [repo.prefix] : []
    for (const line of list(await this.run(repo, ['ls-tree', '-r', '-z', '--full-tree', tree, '--', ...scope]))) {
      const [, mode, id, path] = /^(\d+) \w+ (\w+)\t([\s\S]*)$/.exec(line) ?? []
      if (wanted.has(path)) found.push([path, { mode, id }])
    }
    return found
  }

  async remove() {
    await this.queue
    await rm(this.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
}
