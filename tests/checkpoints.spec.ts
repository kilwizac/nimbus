import { expect, test, type TestInfo } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Changes, WorktreeInfo } from '../src/shared/bridge'
import { Checkpoints } from '../src/main/checkpoints'
import { WorktreeManager } from '../src/main/handoff'

const thread = crypto.randomUUID()
const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\n`).join('')

function setup(info: TestInfo, config: Record<string, string> = {}) {
  const project = info.outputPath('atlas')
  mkdirSync(project, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', args, { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  git('init', '-q')
  for (const [key, value] of Object.entries({ 'user.name': 'Test', 'user.email': 'test@example.com', 'core.autocrlf': 'false', ...config })) git('config', key, value)
  const files = (root: string) => ({
    write(path: string, text: string | Buffer) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), text)
    },
    read: (path: string) => existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : undefined,
    remove: (path: string) => rmSync(join(root, path), { recursive: true })
  })
  const checkpoints = new Checkpoints(info.outputPath('checkpoints'))
  return {
    project, git, files, ...files(project), checkpoints,
    commit(message = 'start') {
      git('add', '-A')
      git('commit', '-qm', message)
    },
    async turn(text: string, work: () => void, folder = project) {
      const id = crypto.randomUUID()
      expect(await checkpoints.begin(thread, id, { project: folder, agent: 'codex', text })).toBeUndefined()
      work()
      return { id, changes: await checkpoints.finish(thread, id, true) }
    },
    toggle: (id: string) => checkpoints.toggle(thread, id, () => {}),
    async review(turn?: string, folder = project) {
      return ready(await checkpoints.changes({ threadId: thread, project: folder, turn }))
    }
  }
}

function ready(changes: Changes) {
  if (changes.state !== 'ready') throw new Error('No changes')
  return changes
}

const summary = (changes: Changes) => ready(changes).files.map(file => `${file.status} ${file.path} +${file.added} -${file.removed}`)

test('a turn covers new, changed, deleted and committed files, and undoing it leaves the repository alone', async ({}, info) => {
  const { project, git, write, read, remove, commit, turn, toggle, review } = setup(info)
  write('kept.txt', numbers(1, 40))
  write('old.txt', 'old\n')
  write('no-newline.txt', 'one\ntwo')
  write('.gitignore', 'ignored/\n')
  write('ignored/secret.txt', 'before')
  commit()
  write('mine.txt', 'not committed\n')
  git('add', 'mine.txt')
  write('mine.txt', 'edited after staging\n')
  const { id, changes } = await turn('Fix it', () => {
    write('kept.txt', numbers(1, 40).replace('line 3\n', 'line three\n'))
    write('no-newline.txt', 'one\n2')
    write('nested/deep/new file é.txt', 'new\n')
    write('ignored/secret.txt', 'after')
    remove('old.txt')
    commit('agent’s own commit')
  })
  expect(changes).toMatchObject({ label: 'Fix it', files: 4, added: 3, removed: 3 })
  expect(summary(await review())).toEqual([
    'modified kept.txt +1 -1', 'added nested/deep/new file é.txt +1 -0', 'modified no-newline.txt +1 -1', 'deleted old.txt +0 -1'
  ])
  const before = { head: git('rev-parse', 'HEAD'), refs: git('for-each-ref'), objects: git('count-objects'), status: git('status', '--porcelain') }

  await toggle(id)
  expect(read('kept.txt')).toBe(numbers(1, 40))
  expect(read('no-newline.txt')).toBe('one\ntwo')
  expect(read('old.txt')).toBe('old\n')
  expect(existsSync(join(project, 'nested'))).toBe(false)
  expect(read('mine.txt')).toBe('edited after staging\n')
  // Git ignores it, so Nimbus does too.
  expect(read('ignored/secret.txt')).toBe('after')
  expect((await review()).files).toEqual([])
  expect({ head: git('rev-parse', 'HEAD'), refs: git('for-each-ref'), objects: git('count-objects') })
    .toEqual({ head: before.head, refs: before.refs, objects: before.objects })

  expect(await toggle(id)).not.toHaveProperty('undone')
  expect(read('nested/deep/new file é.txt')).toBe('new\n')
  expect(read('old.txt')).toBeUndefined()
  expect(git('status', '--porcelain')).toBe(before.status)
})

test('an earlier turn can be undone under later edits, but never by overwriting them', async ({}, info) => {
  const { write, read, commit, turn, toggle, review, checkpoints } = setup(info)
  write('a.txt', numbers(1, 40))
  write('b.txt', 'b\n')
  commit()
  const first = await turn('first', () => {
    write('a.txt', read('a.txt')!.replace('line 5\n', 'first\n'))
    write('b.txt', 'first\n')
  })
  // Not part of any turn, so it isn't one of the thread's changes unless the file is.
  write('unrelated.txt', 'by hand\n')
  const second = await turn('second', () => write('a.txt', read('a.txt')!.replace('line 30\n', 'second\n')))
  expect(summary(await review())).toEqual(['modified a.txt +2 -2', 'modified b.txt +1 -1'])
  expect(summary(await review(second.id))).toEqual(['modified a.txt +1 -1'])

  await toggle(first.id)
  expect(read('a.txt')).toBe(numbers(1, 40).replace('line 30\n', 'second\n'))
  expect(read('b.txt')).toBe('b\n')
  expect(checkpoints.note(thread)).toContain('- a.txt\n- b.txt')
  await toggle(first.id)
  expect(checkpoints.note(thread)).toBeUndefined()

  write('a.txt', read('a.txt')!.replace('first\n', 'edited since\n'))
  await expect(toggle(first.id)).rejects.toThrow('Later changes overlap with these in a.txt. Nothing was changed.')
  // All or nothing: the other file could have been undone.
  expect(read('b.txt')).toBe('first\n')
  expect(read('a.txt')).toContain('edited since\n')
  // A new instance reads what the last one saved.
  const reopened = new Checkpoints(info.outputPath('checkpoints'))
  await reopened.toggle(thread, second.id, () => {})
  expect(read('a.txt')).toBe(numbers(1, 40).replace('line 5\n', 'edited since\n'))
})

test('one part of a file can be rejected and brought back, and the rest stays', async ({}, info) => {
  const { project, write, read, commit, turn, toggle, review, checkpoints } = setup(info)
  // Windows line endings, and a last line without one.
  const original = numbers(1, 60).replaceAll('\n', '\r\n') + 'end'
  write('a.txt', original)
  commit()
  await turn('three edits', () => write('a.txt', original
    .replace('line 2\r\n', '').replace('line 30\r\n', 'line 30\r\nadded\r\n').replace(/end$/, 'END\r\n')))
  const { from, to, files: [file] } = await review()
  expect(file.hunks).toHaveLength(3)
  const reject = (hunk?: string) => checkpoints.reject({ threadId: thread, project, from, to, path: 'a.txt', hunk })
  await reject(file.hunks[2].id)
  expect(read('a.txt')).toBe(original.replace('line 2\r\n', '').replace('line 30\r\n', 'line 30\r\nadded\r\n'))
  // Still works from the diff that was on screen before.
  const undo = await reject(file.hunks[0].id)
  expect(read('a.txt')).toBe(original.replace('line 30\r\n', 'line 30\r\nadded\r\n'))
  const left = (await review()).files[0].hunks
  expect(left.map(hunk => hunk.id)).toEqual([file.hunks[1].id])
  await expect(reject(file.hunks[0].id)).rejects.toThrow('already gone')
  await toggle(undo)
  expect(read('a.txt')).toBe(original.replace('line 2\r\n', '').replace('line 30\r\n', 'line 30\r\nadded\r\n'))
  expect(checkpoints.note(thread)).toContain('- a.txt')
})

test('files added, renamed, binary or too large are handled whole', async ({}, info) => {
  const { project, write, read, remove, commit, turn, review, checkpoints } = setup(info)
  write('before.txt', numbers(1, 50))
  write('image.bin', Buffer.from([0, 1, 2, 3]))
  commit()
  await turn('files', () => {
    remove('before.txt')
    write('after.txt', numbers(1, 50).replace('line 9\n', 'nine\n'))
    write('image.bin', Buffer.from([0, 9, 9, 9]))
    write('new.txt', 'new\n')
    write('video.mov', Buffer.alloc(11 * 1024 * 1024))
    write('long.txt', numbers(1, 6000))
  })
  const { from, to, files, skipped } = await review()
  expect(files.map(({ path, oldPath, status, binary, large }) => ({ path, oldPath, status, binary, large }))).toEqual([
    { path: 'after.txt', oldPath: 'before.txt', status: 'renamed' }, { path: 'image.bin', status: 'modified', binary: true },
    { path: 'long.txt', status: 'added', large: true }, { path: 'new.txt', status: 'added' }
  ])
  expect(skipped).toEqual(['video.mov'])
  for (const { path } of files) await checkpoints.reject({ threadId: thread, project, from, to, path })
  expect(read('before.txt')).toBe(numbers(1, 50))
  expect(readFileSync(join(project, 'image.bin'))).toEqual(Buffer.from([0, 1, 2, 3]))
  expect(readdirSync(project).sort()).toEqual(['.git', 'before.txt', 'image.bin', 'video.mov'])
})

test('a project inside a repository keeps to its own folder, and a folder without Git has no changes', async ({}, info) => {
  const { project, write, read, commit, turn, toggle, review, checkpoints } = setup(info)
  write('packages/app/index.ts', 'app\n')
  write('packages/other/index.ts', 'other\n')
  commit()
  const app = join(project, 'packages', 'app')
  const { id } = await turn('edit', () => {
    write('packages/app/index.ts', 'changed\n')
    write('packages/other/index.ts', 'changed\n')
  }, app)
  expect(summary(await review(undefined, app))).toEqual(['modified index.ts +1 -1'])
  await toggle(id)
  expect(read('packages/app/index.ts')).toBe('app\n')
  expect(read('packages/other/index.ts')).toBe('changed\n')
  const plain = info.config.rootDir.slice(0, 3)
  expect(await checkpoints.changes({ threadId: thread, project: plain })).toEqual({ state: 'none' })
  expect(await checkpoints.begin(crypto.randomUUID(), crypto.randomUUID(), { project: plain, agent: 'codex', text: '' })).toBeUndefined()
})

test('a repository without commits, and one that converts line endings, both work', async ({}, info) => {
  const { git, write, read, commit, turn, toggle, review } = setup(info, { 'core.autocrlf': 'true' })
  write('a.txt', 'one\r\ntwo\r\n')
  const first = await turn('first', () => {
    write('a.txt', 'one\r\nTWO\r\n')
    write('b.txt', 'b\n')
  })
  expect(summary(await review())).toEqual(['modified a.txt +1 -1', 'added b.txt +1 -0'])
  await toggle(first.id)
  expect(read('a.txt')).toBe('one\r\ntwo\r\n')
  expect(read('b.txt')).toBeUndefined()
  commit()
  // Only the line endings changed, which Git doesn't count.
  expect((await turn('second', () => write('a.txt', 'one\ntwo\n'))).changes).toBeUndefined()
  expect(git('diff')).toBe('')
})

test('turns that overlap in one folder say so, and closing a thread deletes its copies', async ({}, info) => {
  const { project, write, commit, checkpoints } = setup(info)
  write('a.txt', 'a\n')
  commit()
  const other = crypto.randomUUID()
  const [one, two] = [crypto.randomUUID(), crypto.randomUUID()]
  await checkpoints.begin(thread, one, { project, agent: 'codex', text: 'one' })
  await checkpoints.begin(other, two, { project, agent: 'claude', text: 'two' })
  write('a.txt', 'b\n')
  // Before it's over, the changes so far are there but the turn isn't.
  expect(ready(await checkpoints.changes({ threadId: thread, project }))).toMatchObject({ files: [{ path: 'a.txt' }], turns: [] })
  expect(await checkpoints.finish(thread, one, true)).toMatchObject({ shared: true })
  expect(await checkpoints.finish(other, two, true)).toMatchObject({ shared: true })
  await checkpoints.delete(other)
  expect(readdirSync(info.outputPath('checkpoints'))).toEqual([thread])
  checkpoints.prune(new Set())
  expect(readdirSync(info.outputPath('checkpoints'))).toEqual([])
})

test('a worktree applies commits and new files, and then only what’s new', async ({}, info) => {
  const { project, git, files, write, read, commit } = setup(info)
  write('a.txt', numbers(1, 40))
  write('b.txt', 'b\n')
  commit()
  let saved: WorktreeInfo[] = []
  const worktrees = new WorktreeManager(info.outputPath('worktrees'), saved, next => { saved = structuredClone(next) })
  const { path } = await worktrees.createWorktree(project, 'try it')
  const inside = files(path)
  expect(await worktrees.applyWorktree(path)).toEqual({ applied: false, message: 'No changes to apply from this worktree.' })
  inside.write('a.txt', numbers(1, 40).replace('line 5\n', 'five\n'))
  execFileSync('git', ['commit', '-qam', 'inside'], { cwd: path })
  inside.write('new.txt', 'new\n')
  expect((await worktrees.diffWorktree(path)).changedFiles).toEqual(['a.txt', 'new.txt'])
  // Work that's under way in the project stays, even in the same file.
  write('a.txt', numbers(1, 40).replace('line 30\n', 'mine\n'))
  const status = git('status', '--porcelain')
  expect(await worktrees.applyWorktree(path)).toEqual({ applied: true, message: 'Applied 2 files to the project.' })
  expect(read('a.txt')).toBe(numbers(1, 40).replace('line 5\n', 'five\n').replace('line 30\n', 'mine\n'))
  expect(read('new.txt')).toBe('new\n')
  expect(git('status', '--porcelain')).toBe(status + '?? new.txt\n')
  expect(await worktrees.applyWorktree(path)).toEqual({ applied: false, message: 'The project already has these changes.' })

  // After a restart too.
  const reopened = new WorktreeManager(info.outputPath('worktrees'), saved, () => {})
  write('new.txt', 'edited here\n')
  inside.write('a.txt', inside.read('a.txt')!.replace('five\n', 'FIVE\n'))
  inside.write('b.txt', 'B\n')
  expect(await reopened.applyWorktree(path)).toEqual({ applied: true, message: 'Applied 2 files to the project.' })
  expect(read('a.txt')).toBe(numbers(1, 40).replace('line 5\n', 'FIVE\n').replace('line 30\n', 'mine\n'))
  expect(read('new.txt')).toBe('edited here\n')
  await reopened.discardWorktree(path)
  expect(readdirSync(info.outputPath('worktrees'))).toEqual([])
})

test('conflicts are listed before anything is applied, and choices apply only to what was shown', async ({}, info) => {
  const { project, files, write, read, commit, remove } = setup(info)
  write('a.txt', numbers(1, 40))
  write('gone.txt', 'gone\n')
  write('image.bin', Buffer.from([0, 1]))
  write('clean.txt', 'clean\n')
  commit()
  const worktrees = new WorktreeManager(info.outputPath('worktrees'), [], () => {})
  const { path } = await worktrees.createWorktree(project, 'conflicts')
  const inside = files(path)
  inside.write('a.txt', numbers(1, 40).replace('line 5\n', 'theirs 5\n').replace('line 20\n', 'theirs 20\n').replace('line 38\n', 'theirs 38\n'))
  inside.write('gone.txt', 'still here\n')
  inside.write('image.bin', Buffer.from([0, 2]))
  inside.write('clean.txt', 'cleaner\n')
  write('a.txt', numbers(1, 40).replace('line 5\n', 'mine 5\n').replace('line 38\n', 'mine 38\n'))
  remove('gone.txt')
  write('image.bin', Buffer.from([0, 3]))

  const asked = await worktrees.applyWorktree(path)
  expect(asked).toMatchObject({ applied: false, message: '3 files changed in both places. Nothing has been applied yet.' })
  expect(asked.conflicts).toEqual([
    { path: 'a.txt', project: 'changed', worktree: 'changed', parts: [
      numbers(1, 4), { project: 'mine 5\n', worktree: 'theirs 5\n' }, numbers(6, 19) + 'theirs 20\n' + numbers(21, 37),
      { project: 'mine 38\n', worktree: 'theirs 38\n' }, numbers(39, 40)
    ] },
    { path: 'gone.txt', project: 'deleted', worktree: 'changed' },
    { path: 'image.bin', project: 'changed', worktree: 'changed' }
  ])
  expect(read('clean.txt')).toBe('clean\n')

  const choices = { 'a.txt': ['mine 5\ntheirs 5\n', 'by hand\n'], 'gone.txt': 'worktree' as const, 'image.bin': 'project' as const }
  write('a.txt', read('a.txt')!.replace('mine 5\n', 'mine again\n'))
  const again = await worktrees.applyWorktree(path, { version: asked.version!, files: choices })
  expect(again).toMatchObject({ applied: false, message: 'Files changed in the meantime. Check the conflicts again.' })
  expect(read('clean.txt')).toBe('clean\n')

  expect(await worktrees.applyWorktree(path, { version: again.version!, files: choices })).toEqual({ applied: true, message: 'Applied 3 files to the project.' })
  expect(read('a.txt')).toBe(numbers(1, 40).replace('line 5\n', 'mine 5\ntheirs 5\n').replace('line 20\n', 'theirs 20\n').replace('line 38\n', 'by hand\n'))
  expect(read('gone.txt')).toBe('still here\n')
  expect(read('clean.txt')).toBe('cleaner\n')
  expect(readFileSync(join(project, 'image.bin'))).toEqual(Buffer.from([0, 3]))
  expect(statSync(path).isDirectory()).toBe(true)
})
