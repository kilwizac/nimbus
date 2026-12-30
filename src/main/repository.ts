import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { GitFile, GitFileState, GitStatus, PullDefaults, UnsavedWork } from '../shared/bridge'
import { findExecutable } from './agents'
import { truncateText } from './handoff'
import { inherited } from './snapshots'

// Hooks can run a whole test suite before a commit or a push.
const hookTimeout = 15 * 60_000
const maxOutput = 64 * 1024 * 1024
// Enough of each file to describe it, so one long file doesn't crowd out the rest.
const maxFileDiff = 8_000
const maxDiff = 100_000
const maxNewFiles = 40

export interface CommandOptions { input?: string; timeout?: number; env?: Record<string, string> }
export interface CommandResult { code: number; stdout: string; stderr: string }

export function run(file: string, args: string[], cwd: string, { input, timeout = 30_000, env }: CommandOptions = {}) {
  return new Promise<CommandResult>((done, fail) => {
    const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !inherited.test(name)))
    const child = spawn(file, args, { cwd, env: { ...base, ...env }, windowsHide: true, stdio: 'pipe', timeout })
    const chunks: Buffer[] = []
    const errors: Buffer[] = []
    let size = 0
    const collect = (list: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length
      if (size > maxOutput) child.kill()
      else list.push(chunk)
    }
    child.stdout.on('data', collect(chunks))
    child.stderr.on('data', collect(errors))
    // It can stop reading before it has everything.
    child.stdin.on('error', () => {})
    child.on('error', fail)
    child.on('close', code => done({
      code: code ?? 255, stdout: Buffer.concat(chunks).toString('utf8'), stderr: Buffer.concat(errors).toString('utf8')
    }))
    child.stdin.end(input)
  })
}

const quiet = { GIT_OPTIONAL_LOCKS: '0' }

export function git(cwd: string, args: string[], { env, ...options }: CommandOptions = {}) {
  // Never wait for a password nobody can see being asked for.
  return run(findExecutable('git') ?? 'git', ['-c', 'core.quotePath=false', ...args], cwd, { ...options, env: { GIT_TERMINAL_PROMPT: '0', ...env } })
}

export const plain = (text: string) => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r/g, '')

// What went wrong, without Git's advice about commands to run next.
function reason({ stdout, stderr }: CommandResult) {
  const lines = plain(stderr + '\n' + stdout).split('\n').map(line => line.trimEnd())
    .filter(line => line.trim() && !/^(hint|warning):/.test(line))
  return truncateText(lines.slice(-25).join('\n').replace(/^(fatal|error): /gm, ''), 2_000)
}

const letters: Record<string, GitFileState> = { A: 'added', C: 'added', M: 'modified', T: 'modified', D: 'deleted', R: 'renamed' }

export function parseStatus(output: string) {
  const files: GitFile[] = []
  const rows = output.split('\0')
  let branch: string | undefined
  let head: string | undefined
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const [, key, value] = /^# branch\.(oid|head) (.*)$/.exec(row) ?? []
    if (key === 'oid' && value !== '(initial)') head = value
    if (key === 'head' && value !== '(detached)') branch = value
    // Two letters say what's staged and what isn't. The path comes after a fixed number of fields.
    const fields = { 1: 8, 2: 9, u: 10 }[row[0]]
    if (row[0] === '?') {
      // A path that ends with a slash is another repository.
      if (!row.endsWith('/')) files.push({ path: row.slice(2), unstaged: 'added' })
    } else if (fields && row[1] === ' ') {
      const parts = row.split(' ')
      const path = parts.slice(fields).join(' ')
      const [staged, unstaged] = parts[1]
      if (row[0] === 'u') files.push({ path, unstaged: 'conflicted' })
      else files.push({
        path, ...(row[0] === '2' && { oldPath: rows[++i] }),
        ...(letters[staged] && { staged: letters[staged] }), ...(letters[unstaged] && { unstaged: letters[unstaged] })
      })
    }
  }
  return { files: files.sort((a, b) => a.path < b.path ? -1 : 1), branch, head }
}

const operations = [
  ['rebase-merge', 'rebase'], ['rebase-apply', 'rebase'], ['MERGE_HEAD', 'merge'], ['CHERRY_PICK_HEAD', 'cherry-pick'], ['REVERT_HEAD', 'revert']
] as const

export async function readStatus(cwd: string): Promise<GitStatus> {
  const read = (...args: string[]) => git(cwd, args, { env: quiet })
  let results: CommandResult[]
  try {
    results = await Promise.all([
      read('status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'),
      read('rev-parse', '--absolute-git-dir'),
      read('remote'),
      read('config', '-z', '--get-regexp', '^(branch\\..*\\.(remote|merge|pushremote)|remote\\.pushdefault)$')
    ])
  } catch {
    // Git isn't installed, or the folder is gone.
    return { state: 'none' }
  }
  const [found, place, names, config] = results
  if (found.code) return { state: 'none' }
  const { files, branch, head } = parseStatus(found.stdout)
  const settings = new Map(config.stdout.split('\0').filter(Boolean).map(entry => {
    const end = entry.indexOf('\n')
    return [entry.slice(0, end), entry.slice(end + 1)]
  }))
  const remotes = names.stdout.split(/\r?\n/).filter(Boolean)
  const wanted = branch && (settings.get(`branch.${branch}.pushremote`) ?? settings.get('remote.pushdefault') ?? settings.get(`branch.${branch}.remote`))
  const remote = [wanted, 'origin', remotes[0]].find(name => name && remotes.includes(name))

  const exists = async (ref: string) => !(await read('rev-parse', '--verify', '--quiet', ref)).code
  const count = async (...args: string[]) => (await read('rev-list', '--count', ...args)).stdout.trim()
  let base: string | undefined
  if (remote) {
    base = (await read('symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`)).stdout.trim().slice(`refs/remotes/${remote}/`.length) || undefined
    for (const name of ['main', 'master']) if (!base && await exists(`refs/remotes/${remote}/${name}`)) base = name
  }
  // A branch made from the default one often follows it, but isn't pushed to it.
  const follows = branch && settings.get(`branch.${branch}.remote`) === remote
    ? settings.get(`branch.${branch}.merge`)?.replace('refs/heads/', '') : undefined
  const target = follows && follows !== base ? follows : branch
  const there = `refs/remotes/${remote}/${target}`
  const published = !!remote && !!target && await exists(there)
  const [ahead, behind, commits] = !head || !remote ? [] : await Promise.all([
    published ? count(there + '..HEAD') : count('HEAD', '--not', '--remotes=' + remote),
    published ? count('HEAD..' + there) : '0',
    base && base !== target ? count(`refs/remotes/${remote}/${base}..HEAD`) : '0'
  ])
  const dir = place.stdout.trim()
  return {
    state: 'ready', files, branch, head, remote, target, published, base,
    ahead: Number(ahead) || 0, behind: Number(behind) || 0, commits: Number(commits) || 0,
    operation: operations.find(([file]) => dir && existsSync(join(dir, file)))?.[1]
  }
}

async function rootOf(cwd: string) {
  const { code, stdout } = await git(cwd, ['rev-parse', '--show-toplevel'])
  if (code) throw new Error('This folder isn’t in a Git repository.')
  return stdout.replace(/\r?\n$/, '')
}

async function ready(cwd: string) {
  const status = await readStatus(cwd)
  if (status.state === 'none') throw new Error('This folder isn’t in a Git repository.')
  return status
}

// Only for asking in the background, so it never opens a sign-in window.
export async function fetchRemote(cwd: string) {
  const { remote } = await ready(cwd)
  if (remote) await git(cwd, ['fetch', '--quiet', remote], { timeout: 45_000, env: { GCM_INTERACTIVE: 'never' } })
}

export async function stage(cwd: string, paths: string[], on: boolean) {
  const result = await git(await rootOf(cwd), [...(on ? ['add'] : ['reset', '--quiet']), '--pathspec-from-file=-', '--pathspec-file-nul'],
    { input: paths.join('\0'), timeout: 120_000, env: { GIT_LITERAL_PATHSPECS: '1' } })
  if (result.code) throw new Error(`Git couldn’t ${on ? 'stage' : 'unstage'} that. ` + reason(result))
}

async function diffOf(root: string, file: GitFile) {
  const options = { env: { ...quiet, GIT_LITERAL_PATHSPECS: '1' } }
  const args = ['diff', '--no-color', '--no-ext-diff']
  // Git exits with 1 here because the files differ.
  if (!file.staged && file.unstaged === 'added') return (await git(root, [...args, '--no-index', '--', '/dev/null', file.path], options)).stdout
  const paths = [file.path, ...(file.oldPath ? [file.oldPath] : [])]
  const all = await git(root, [...args, '-M', 'HEAD', '--', ...paths], options)
  return all.code ? (await git(root, [...args, '--cached', '--', ...paths], options)).stdout : all.stdout
}

export async function fileDiff(cwd: string, file: GitFile) {
  return truncateText(await diffOf(await rootOf(cwd), file), maxDiff)
}

export async function commit(cwd: string, message: string, files?: string[]) {
  const { operation, files: changed } = await ready(cwd)
  if (operation === 'rebase') throw new Error('A rebase is in progress. Finish it before you commit here.')
  if (changed.some(file => file.unstaged === 'conflicted')) throw new Error('Resolve the conflicts and stage those files first.')
  if (files?.length) await stage(cwd, files, true)
  const result = await git(cwd, ['commit', '--quiet', '-F', '-'], { input: message, timeout: hookTimeout })
  if (result.code) {
    if (/tell me who you are|empty ident name|unable to auto-detect email/i.test(result.stderr)) {
      throw new Error('Git doesn’t know who you are yet. Set user.name and user.email with “git config --global”, then commit again.')
    }
    throw new Error('Git didn’t commit.\n' + reason(result))
  }
  return (await git(cwd, ['rev-parse', '--short', 'HEAD'])).stdout.trim()
}

export async function push(cwd: string) {
  const { branch, target, remote, published, behind } = await ready(cwd)
  if (!branch) throw new Error('No branch is checked out. Create one first.')
  if (!remote) throw new Error('This repository has no remote to push to.')
  const result = await git(cwd, ['push', ...(published ? [] : ['--set-upstream']), remote, `refs/heads/${branch}:refs/heads/${target}`], { timeout: hookTimeout })
  if (!result.code) return
  const output = plain(result.stderr)
  if (/\(fetch first\)|\(non-fast-forward\)/.test(output)) {
    if (!behind) await fetchRemote(cwd).catch(() => {})
    throw new Error(`${remote}/${target} has commits you don’t have yet. Pull them first.`)
  }
  if (/could not read Username|Authentication failed|Permission denied|terminal prompts disabled/i.test(output)) {
    throw new Error(`Git couldn’t sign in to ${remote}. If it’s on GitHub, run “gh auth setup-git” in a terminal and try again.`)
  }
  throw new Error('Git didn’t push.\n' + reason(result))
}

// Only moves forward. Combining two lines of work can need decisions that Nimbus shouldn't make.
export async function pull(cwd: string) {
  const { remote, target, branch } = await ready(cwd)
  if (!remote || !branch) throw new Error('This branch has nothing to pull from.')
  const fetched = await git(cwd, ['fetch', '--quiet', remote], { timeout: 120_000 })
  if (fetched.code) throw new Error(`Couldn’t reach ${remote}.\n` + reason(fetched))
  const result = await git(cwd, ['merge', '--ff-only', '--quiet', `refs/remotes/${remote}/${target}`], { timeout: 120_000 })
  if (!result.code) return
  if (/not possible to fast-forward|diverging/i.test(result.stderr)) {
    throw new Error(`This branch and ${remote}/${target} have both changed. Merge or rebase them in a terminal, or ask the agent to.`)
  }
  throw new Error('Git couldn’t pull.\n' + reason(result))
}

export async function checkBranch(cwd: string, name: string) {
  if ((await git(cwd, ['check-ref-format', '--branch', name])).code) throw new Error('Git doesn’t allow that branch name.')
  if (!(await git(cwd, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + name])).code) throw new Error(`There’s already a branch named ${name}.`)
}

// A branch name that says which issue it's for.
export function branchName(key: string, title: string) {
  const words = title.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').split(/[\s_-]+/).filter(Boolean)
  let name = key
  for (const word of words) {
    if (name.length + word.length > 50) break
    name += '-' + word
  }
  return name
}

export async function createBranch(cwd: string, name: string) {
  await checkBranch(cwd, name)
  const result = await git(cwd, ['switch', '--quiet', '--no-track', '-c', name], { timeout: 120_000 })
  if (result.code) throw new Error('Git couldn’t create the branch.\n' + reason(result))
}

// The newest commit on the default branch, or nothing when there's no remote to have one.
export async function latestBase(cwd: string) {
  await fetchRemote(cwd).catch(() => {})
  const { remote, base } = await ready(cwd)
  if (!remote || !base) return
  const { code, stdout } = await git(cwd, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${base}`])
  return code ? undefined : stdout.trim()
}

function shorten(diff: string) {
  return truncateText(diff.split(/^(?=diff --git )/m).map(part => truncateText(part, maxFileDiff, '\n… (rest of this file left out)\n')).join(''), maxDiff)
}

const listed = (files: GitFile[], side: 'staged' | 'unstaged') => files.map(file => `${file[side] ?? file.staged}: ${file.path}`).join('\n')

// What the next commit would contain, and how this repository words its commits.
export async function describeCommit(cwd: string) {
  const root = await rootOf(cwd)
  const { files } = await ready(cwd)
  const staged = files.filter(file => file.staged)
  const chosen = staged.length ? staged : files
  if (!chosen.length) throw new Error('There’s nothing to commit.')
  let diff: string
  if (staged.length) diff = (await git(root, ['diff', '--no-color', '--no-ext-diff', '-M', '--cached'], { env: quiet })).stdout
  else {
    const fresh = files.filter(file => file.unstaged === 'added').slice(0, maxNewFiles)
    diff = (await git(root, ['diff', '--no-color', '--no-ext-diff', 'HEAD'], { env: quiet })).stdout
      + (await Promise.all(fresh.map(file => diffOf(root, file)))).join('')
  }
  const { stdout } = await git(cwd, ['log', '-12', '--format=%s'], { env: quiet })
  return { files: truncateText(listed(chosen, staged.length ? 'staged' : 'unstaged'), 10_000), diff: shorten(diff), subjects: stdout.trim() }
}

const templates = ['.github/pull_request_template.md', '.github/PULL_REQUEST_TEMPLATE.md', 'pull_request_template.md', 'PULL_REQUEST_TEMPLATE.md',
  'docs/pull_request_template.md', 'docs/PULL_REQUEST_TEMPLATE.md']

async function branchPoint(cwd: string) {
  const { remote, base, branch } = await ready(cwd)
  if (!remote || !base) throw new Error('This repository has no remote to open a pull request on.')
  return { remote, base, branch, range: `refs/remotes/${remote}/${base}..HEAD` }
}

async function readTemplate(cwd: string) {
  for (const path of templates) {
    const { code, stdout } = await git(cwd, ['show', 'HEAD:' + path], { env: quiet })
    if (!code) return stdout.trim()
  }
}

export async function pullDefaults(cwd: string): Promise<PullDefaults> {
  const { remote, base, branch, range } = await branchPoint(cwd)
  const [log, branches, template] = await Promise.all([
    git(cwd, ['log', '--reverse', '-50', '--no-merges', '--format=%s%x00%b%x00', range], { env: quiet }),
    git(cwd, ['for-each-ref', '--sort=-committerdate', '--count=100', '--format=%(refname:strip=3)', `refs/remotes/${remote}`], { env: quiet }),
    readTemplate(cwd)
  ])
  const parts = log.stdout.split('\0')
  const commits: { subject: string; body: string }[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) commits.push({ subject: parts[i].trim(), body: parts[i + 1].trim() })
  const others = branches.stdout.split(/\r?\n/).filter(name => name && name !== 'HEAD' && name !== base && name !== branch)
  return {
    title: commits[0]?.subject ?? '',
    body: template ?? (commits.length === 1 ? commits[0].body : commits.map(({ subject }) => '- ' + subject).join('\n')),
    bases: [base, ...others]
  }
}

// Everything a pull request from this branch would contain.
export async function describePull(cwd: string) {
  const { range } = await branchPoint(cwd)
  const [files, diff, log, template] = await Promise.all([
    git(cwd, ['diff', '--no-color', '--name-status', '-M', range.replace('..', '...')], { env: quiet }),
    git(cwd, ['diff', '--no-color', '--no-ext-diff', '-M', range.replace('..', '...')], { env: quiet }),
    git(cwd, ['log', '--reverse', '-50', '--format=- %s%n%w(0,2,2)%b', range], { env: quiet }),
    readTemplate(cwd)
  ])
  if (!diff.stdout.trim()) throw new Error('This branch has no changes to describe yet.')
  return { files: truncateText(files.stdout.trim(), 10_000), diff: shorten(diff.stdout), commits: truncateText(log.stdout.trim(), 20_000), template }
}

// Whether everything committed here is part of a merged pull request.
export async function isMerged(cwd: string, remote: string, number: number, head: string) {
  const known = async () => !(await git(cwd, ['cat-file', '-e', head + '^{commit}'])).code
  // GitHub keeps a pull request's commits after its branch is deleted.
  if (!await known()) await git(cwd, ['fetch', '--quiet', remote, `refs/pull/${number}/head`], { timeout: 45_000, env: { GCM_INTERACTIVE: 'never' } })
  return !(await git(cwd, ['merge-base', '--is-ancestor', 'HEAD', head])).code
}

// Brings a folder's copy of the default branch up to date, if that can't disturb anything.
export async function updateBase(cwd: string, base: string) {
  const { remote, branch, files } = await ready(cwd)
  if (!remote) return
  await git(cwd, ['fetch', '--quiet', remote], { timeout: 60_000, env: { GCM_INTERACTIVE: 'never' } })
  if (branch !== base) return
  const { code } = await git(cwd, ['merge', '--ff-only', '--quiet', `refs/remotes/${remote}/${base}`], { timeout: 120_000 })
  if (code) return files.length ? `${base} wasn’t updated, because the project has uncommitted changes that overlap.` : `${base} wasn’t updated, because it has commits of its own.`
}

export async function switchTo(cwd: string, branch: string) {
  const result = await git(cwd, ['switch', '--quiet', branch], { timeout: 120_000 })
  if (result.code) throw new Error(`Git couldn’t switch to ${branch}.\n` + reason(result))
}

export async function deleteBranch(cwd: string, branch: string) {
  await git(cwd, ['branch', '--quiet', '-D', branch])
}

export async function deleteRemoteBranch(cwd: string, remote: string, target: string) {
  const result = await git(cwd, ['push', '--quiet', '--no-verify', remote, '--delete', 'refs/heads/' + target], { timeout: 60_000 })
  if (result.code && !/remote ref does not exist/.test(result.stderr)) return `${target} is still on GitHub, because Git couldn’t delete it.`
}

// What would be lost with a folder and its branch: files that aren't committed, and commits that are nowhere else.
export async function unsavedWork(cwd: string, branch: string): Promise<UnsavedWork> {
  const status = await readStatus(cwd)
  if (status.state === 'none') return { files: 0, commits: 0 }
  const count = (...tips: string[]) => git(cwd, ['rev-list', '--count', ...tips, '--not', '--exclude=' + branch, '--branches', '--remotes'], { env: quiet })
  let commits = await count('HEAD', 'refs/heads/' + branch)
  // The branch can have another name by now.
  if (commits.code) commits = await count('HEAD')
  return { files: status.files.length, commits: Number(commits.stdout) || 0 }
}
