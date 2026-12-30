import { expect, test, type TestInfo } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import type { GitStatus, PullStatus } from '../src/shared/bridge'
import * as github from '../src/main/github'
import * as repository from '../src/main/repository'
import { Trackers } from '../src/main/trackers'

type Ready = GitStatus & { state: 'ready' }

function setup(info: TestInfo) {
  const [project, remote] = ['atlas', 'remote.git'].map(name => info.outputPath(name))
  mkdirSync(project, { recursive: true })
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  const identify = (cwd: string) => {
    for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.autocrlf', 'false']]) git(cwd, 'config', key, value)
  }
  git(info.outputPath(), 'init', '-q', '--bare', '-b', 'main', remote)
  git(project, 'init', '-q', '-b', 'main')
  identify(project)
  const write = (path: string, text: string) => writeFileSync(join(project, path), text)
  write('a.txt', 'one\ntwo\nthree\n')
  write('b.txt', 'b\n')
  git(project, 'add', '.')
  git(project, 'commit', '-qm', 'Start')
  // With forward slashes, a path looks the most like an address.
  git(project, 'remote', 'add', 'origin', remote.replaceAll('\\', '/'))
  git(project, 'push', '-qu', 'origin', 'main')
  git(project, 'remote', 'set-head', 'origin', 'main')
  return {
    project, remote, write, identify,
    git: (...args: string[]) => git(project, ...args),
    in: git,
    read: (path: string) => readFileSync(join(project, path), 'utf8'),
    status: async () => await repository.readStatus(project) as Ready
  }
}

// The GitHub CLI, played by a script.
function setupGitHub(info: TestInfo, state: object) {
  const bin = info.outputPath('bin')
  mkdirSync(bin, { recursive: true })
  const executable = join(bin, process.platform === 'win32' ? 'gh.exe' : 'gh')
  if (process.platform === 'win32') copyFileSync(process.execPath, executable)
  else symlinkSync(process.execPath, executable)
  const file = info.outputPath('gh.json')
  writeFileSync(file, JSON.stringify(state))
  const before = { ...process.env }
  Object.assign(process.env, { PATH: bin + delimiter + process.env.PATH, GH_STATE: file, NODE_OPTIONS: '--require ' + JSON.stringify(resolve('tests/fake-gh.cjs').replaceAll('\\', '/')) })
  return {
    change: (change: object) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...change })),
    calls: () => existsSync(file + '.log') ? readFileSync(file + '.log', 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [],
    end() {
      for (const key of ['PATH', 'GH_STATE', 'NODE_OPTIONS']) {
        if (before[key] === undefined) delete process.env[key]
        else process.env[key] = before[key]
      }
    }
  }
}

test('status lists what is staged, what isn’t and what there is to push and pull', async ({}, info) => {
  const { project, git, write, status, remote, identify, in: gitIn } = setup(info)
  expect(await status()).toMatchObject({ state: 'ready', files: [], branch: 'main', base: 'main', remote: 'origin', published: true, ahead: 0, behind: 0, commits: 0 })
  write('a.txt', 'ONE\ntwo\nthree\n')
  git('add', 'a.txt')
  write('a.txt', 'ONE\ntwo\nTHREE\n')
  renameSync(join(project, 'b.txt'), join(project, 'c d.txt'))
  git('add', '-A', 'b.txt', 'c d.txt')
  write('é new.txt', 'new\n')
  expect((await status()).files).toEqual([
    { path: 'a.txt', staged: 'modified', unstaged: 'modified' },
    { path: 'c d.txt', oldPath: 'b.txt', staged: 'renamed' },
    { path: 'é new.txt', unstaged: 'added' }
  ])
  await repository.stage(project, ['é new.txt', 'a.txt'], true)
  expect((await status()).files.map(file => file.unstaged)).toEqual([undefined, undefined, undefined])
  await repository.stage(project, ['é new.txt'], false)
  expect((await status()).files.at(-1)).toEqual({ path: 'é new.txt', unstaged: 'added' })
  expect(await repository.fileDiff(project, { path: 'é new.txt', unstaged: 'added' })).toContain('+new')
  expect(await repository.fileDiff(project, { path: 'a.txt', staged: 'modified' })).toContain('-one\n+ONE')

  const other = info.outputPath('other')
  gitIn(info.outputPath(), 'clone', '-q', remote, other)
  identify(other)
  writeFileSync(join(other, 'theirs.txt'), 'theirs\n')
  gitIn(other, 'add', '.')
  gitIn(other, 'commit', '-qm', 'Theirs')
  gitIn(other, 'push', '-q')
  await repository.fetchRemote(project)
  expect(await repository.commit(project, 'Change things\n\nAnd say why.')).toMatch(/^[0-9a-f]{7,}$/)
  expect(git('log', '-1', '--format=%B')).toBe('Change things\n\nAnd say why.')
  expect(await status()).toMatchObject({ ahead: 1, behind: 1, commits: 0, files: [{ path: 'é new.txt' }] })
  await expect(repository.push(project)).rejects.toThrow('origin/main has commits you don’t have yet')
  await expect(repository.pull(project)).rejects.toThrow('have both changed')
  expect(await repository.readStatus(info.outputPath('nowhere'))).toEqual({ state: 'none' })
})

test('a new branch follows its own name, and conflicts have to be settled before a commit', async ({}, info) => {
  const { project, git, write, status } = setup(info)
  git('branch', '--track', 'side', 'origin/main')
  git('switch', '-q', 'side')
  expect(await status()).toMatchObject({ branch: 'side', target: 'side', published: false, ahead: 0, commits: 0 })
  await expect(repository.createBranch(project, 'main')).rejects.toThrow('already a branch named main')
  await expect(repository.createBranch(project, 'no..good')).rejects.toThrow('doesn’t allow')
  await repository.createBranch(project, 'feature/one')
  write('a.txt', 'mine\n')
  await repository.commit(project, 'Mine', ['a.txt'])
  expect(await status()).toMatchObject({ branch: 'feature/one', published: false, ahead: 1, commits: 1 })
  await repository.push(project)
  expect(await status()).toMatchObject({ published: true, ahead: 0, commits: 1 })
  expect(git('rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/feature/one')
  expect(await repository.pullDefaults(project)).toEqual({ title: 'Mine', body: '', bases: ['main'] })

  git('switch', '-q', 'main')
  write('a.txt', 'theirs\n')
  git('commit', '-qam', 'Theirs')
  expect(() => git('merge', '-q', 'feature/one')).toThrow()
  expect(await status()).toMatchObject({ operation: 'merge', files: [{ path: 'a.txt', unstaged: 'conflicted' }] })
  await expect(repository.commit(project, 'Merge')).rejects.toThrow('Resolve the conflicts')
  write('a.txt', 'both\n')
  await repository.stage(project, ['a.txt'], true)
  await repository.commit(project, 'Merge')
  expect(git('rev-list', '--count', '--merges', 'HEAD')).toBe('1')
})

test('a hook that stops a commit says why', async ({}, info) => {
  const { project, write } = setup(info)
  const hook = join(project, '.git', 'hooks', 'pre-commit')
  mkdirSync(join(project, '.git', 'hooks'), { recursive: true })
  writeFileSync(hook, '#!/bin/sh\necho "Lint failed in a.txt" >&2\nexit 1\n')
  chmodSync(hook, 0o755)
  write('a.txt', 'x\n')
  await expect(repository.commit(project, 'Try', ['a.txt'])).rejects.toThrow('Git didn’t commit.\nLint failed in a.txt')
})

test('a branch name comes from the issue, and drafts see only what will be committed', async ({}, info) => {
  const { project, git, write } = setup(info)
  expect(repository.branchName('12', 'Fix: the “Log in” button — doesn’t work on Señor pages when it is raining outside')).toBe('12-fix-the-log-in-button-doesnt-work-on-senor-pages')
  write('a.txt', 'staged\n')
  git('add', 'a.txt')
  write('b.txt', 'not staged\n')
  const staged = await repository.describeCommit(project)
  expect(staged).toMatchObject({ files: 'modified: a.txt', subjects: 'Start' })
  expect(staged.diff).not.toContain('not staged')
  git('reset', '-q')
  write('new.txt', 'brand new\n')
  const all = await repository.describeCommit(project)
  expect(all.files).toBe('modified: a.txt\nmodified: b.txt\nadded: new.txt')
  expect(all.diff).toContain('+brand new')
})

const check = (name: string, conclusion: string | null, job: number, startedAt = '2026-01-01T00:00:00Z') => ({
  __typename: 'CheckRun', id: name + job, name, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, startedAt, title: null,
  detailsUrl: `https://github.com/acme/atlas/actions/runs/5/job/${job}`, checkSuite: { workflowRun: { workflow: { name: 'CI' } } }
})
const rollup = (...items: object[]) => ({ state: 'FAILURE', contexts: { totalCount: items.length, nodes: items } })
const said = (id: string, body: string, login = 'maya') => ({ id, body, createdAt: '2026-01-02T00:00:00Z', isMinimized: false, author: { login } })
const thread = {
  id: 'T1', isResolved: false, isOutdated: false, path: 'a.txt', line: 2, originalLine: 2,
  comments: { nodes: [{ ...said('C1', 'Use a constant. <!-- bot -->'), url: 'https://github.com/acme/atlas/pull/7#r1', diffHunk: '@@ -1 +1 @@\n-one\n+ONE' }] }
}

test('a pull request goes from checks and reviews to merged and cleaned up', async ({}, info) => {
  const { project, git, write, remote, in: gitIn } = setup(info)
  const hub = setupGitHub(info, {
    checks: rollup(check('Test', 'FAILURE', 1), check('Test', 'SUCCESS', 2, '2026-01-01T01:00:00Z'), check('Lint', 'FAILURE', 3), check('Deploy', null, 4)),
    threads: [thread], log: 'Lint\tRun lint\t\ufeff2026-01-01T00:00:00.1234567Z ##[group]Run lint\nLint\tRun lint\t2026-01-01T00:00:01.0Z ^[[31ma.txt is wrong\u001b[0m\nLint\tRun lint\t2026-01-01T00:00:01.0Z ##[error]Exit code 1\n'
  })
  try {
    const read = async () => await github.readPull(project) as PullStatus & { state: 'ready' }
    expect(await read()).toMatchObject({ state: 'ready', repo: 'acme/atlas', methods: ['merge', 'squash'], result: 'failed', pull: undefined })
    git('switch', '-qc', 'feature')
    write('a.txt', 'ONE\ntwo\nthree\n')
    await repository.commit(project, 'Shout', ['a.txt'])
    await github.createPull(project, { title: 'Shout more', body: 'Because.', base: 'main', draft: false })
    expect(gitIn(remote, 'log', '-1', '--format=%s', 'feature')).toBe('Shout')
    expect(hub.calls()).toEqual([{ name: 'create', base: 'main', head: 'feature', title: 'Shout more', body: 'Because.', draft: false }])

    const { pull, checks, result } = await read()
    expect(result).toBe('failed')
    expect(checks.map(({ name, state, job }) => [name, state, job])).toEqual([['CI / Lint', 'failed', '3'], ['CI / Deploy', 'running', '4'], ['CI / Test', 'passed', '2']])
    expect(await github.readCheck(project, checks[0])).toBe(
      'CI / Lint failed.\nhttps://github.com/acme/atlas/actions/runs/5/job/3\n\n== Run lint\nRun lint\na.txt is wrong\nError: Exit code 1')
    expect(pull).toMatchObject({ number: 7, state: 'open', merge: 'ready', base: 'main' })
    expect(pull!.threads).toMatchObject([{ id: 'T1', path: 'a.txt', line: 2, resolved: false, code: ['-one', '+ONE'], comments: [{ author: 'maya', text: 'Use a constant.' }] }])
    await github.replyToThread(project, 'T1', 'Done.')
    await github.resolveThread(project, 'T1', true)
    expect((await read()).pull!.threads[0]).toMatchObject({ resolved: true, comments: [{}, { author: 'octo', text: 'Done.' }] })

    await expect(github.findLeftovers(project)).rejects.toThrow('aren’t in a merged pull request')
    await expect(github.mergePull(project, { number: 7, head: '0'.repeat(40), method: 'squash' })).rejects.toThrow('Head branch was modified')
    await github.mergePull(project, { number: 7, head: pull!.head, method: 'squash' })
    expect(hub.calls().at(-1)).toMatchObject({ name: 'merge', number: '7', method: '--squash' })
    expect((await read()).pull?.state).toBe('merged')
    write('b.txt', 'unfinished\n')
    await expect(github.findLeftovers(project)).rejects.toThrow('b.txt has changes that aren’t committed')
    git('checkout', '-q', 'b.txt')
    const left = await github.findLeftovers(project)
    expect(left).toEqual({ number: 7, base: 'main', remote: 'origin', target: 'feature', branch: 'feature' })
    hub.change({ waiting: [{ number: 9 }] })
    expect(await github.deleteMergedBranch(project, left)).toBe('feature is still on GitHub, because #9 is based on it.')
    hub.change({ waiting: [] })
    expect(await github.deleteMergedBranch(project, left)).toBeUndefined()
    expect(gitIn(remote, 'branch', '--list')).toBe('* main')

    // Commits that came after the merge aren't part of it.
    write('b.txt', 'later\n')
    await repository.commit(project, 'Later', ['b.txt'])
    expect((await read()).pull).toBeUndefined()
    await expect(github.findLeftovers(project)).rejects.toThrow('aren’t in a merged pull request')
  } finally {
    hub.end()
  }
})

test('the owner of a remote comes from its address, and a folder has none', () => {
  for (const url of [
    'https://github.com/maya/atlas.git', 'https://github.com/maya/atlas', 'https://maya@github.com/maya/atlas.git', 'git@github.com:maya/atlas.git',
    'github-work:maya/atlas', 'ssh://git@github.com/maya/atlas.git', 'ssh://git@ssh.github.com:443/maya/atlas.git'
  ]) expect(github.ownerOf(url + '\n'), url).toBe('maya')
  for (const path of ['/home/maya/atlas.git', '../maya/atlas.git', 'C:/maya/atlas.git', 'C:\\maya\\atlas.git', 'file:///srv/maya/atlas.git']) {
    expect(github.ownerOf(path + '\n'), path).toBeUndefined()
  }
})

test('GitHub issues come from the project, and a missing sign-in is something to set up', async ({}, info) => {
  const { project } = setup(info)
  const issue = (number: number, title: string, login?: string) => ({
    number, title, url: 'https://github.com/acme/atlas/issues/' + number, state: 'OPEN', body: 'It breaks.', assignees: { nodes: login ? [{ login }] : [] },
    comments: [{ author: { login: 'maya' }, body: 'Same here.' }]
  })
  const hub = setupGitHub(info, { issues: [issue(3, 'Broken link'), issue(4, 'Crash on start', 'octo')] })
  try {
    expect(await github.listIssues(project, '')).toMatchObject({ state: 'ready', issues: [{ key: '#4', mine: true, status: 'Open' }, { key: '#3', mine: false }] })
    expect(await github.listIssues(project, '#3')).toMatchObject({ issues: [{ key: '#3', title: 'Broken link' }] })
    await github.listIssues(project, 'broken')
    expect(hub.calls()).toEqual([{ search: 'repo:acme/atlas is:issue is:open broken' }])
    expect(await github.readIssue(project, '#4')).toEqual({
      tracker: 'github', key: '#4', title: 'Crash on start', url: 'https://github.com/acme/atlas/issues/4', branch: '4-crash-on-start',
      text: '# Crash on start\n\nState: open\n\nIt breaks.\n\n## Comment from maya\n\nSame here.'
    })
    expect(await github.githubAccount(project)).toEqual({ state: 'ready', name: 'octo' })
    hub.change({ signedOut: true })
    expect(await github.listIssues(project, '')).toEqual({ state: 'signed-out' })
    expect(await github.githubAccount(project)).toEqual({ state: 'signed-out' })
  } finally {
    hub.end()
  }
})

test('Linear and Jira connect with a token that never reaches the disk as it is', async ({}, info) => {
  const file = info.outputPath('profile', 'connections.json')
  const requests: { url: string; authorization: string; body?: string }[] = []
  let answer: (url: string, body: string) => [number, unknown] = () => [401, {}]
  const open = () => new Trackers(file, {
    encrypt: text => Buffer.from(text).toString('hex'), decrypt: text => Buffer.from(text, 'hex').toString()
  }, async (url, init) => {
    const body = init.body as string | undefined
    requests.push({ url, authorization: (init.headers as Record<string, string>).authorization, body })
    const [status, data] = answer(url, body ?? '')
    return new Response(JSON.stringify(data), { status })
  })
  const connections = open()
  expect(await connections.list('linear', '')).toEqual({ state: 'not-connected' })
  await expect(connections.connect({ tracker: 'linear', token: 'lin_api_secret' })).rejects.toThrow('Linear didn’t accept your token')
  expect(existsSync(file)).toBe(false)
  answer = () => [200, { data: { viewer: { displayName: 'maya', organization: { name: 'Acme' } } } }]
  await connections.connect({ tracker: 'linear', token: 'lin_api_secret' })
  expect(connections.connected).toEqual({ linear: { name: 'maya, Acme' } })
  expect(readFileSync(file, 'utf8')).not.toContain('lin_api_secret')

  const linear = (identifier: string, isMe: boolean) => ({ identifier, title: 'Title of ' + identifier, url: 'https://linear.app/acme/issue/' + identifier, state: { name: 'Todo' }, assignee: isMe ? { isMe } : null })
  answer = () => [200, { data: { viewer: { assignedIssues: { nodes: [linear('ENG-2', true)] } }, issues: { nodes: [linear('ENG-1', false), linear('ENG-2', true)] } } }]
  const reopened = open()
  expect(await reopened.list('linear', '')).toMatchObject({ issues: [{ key: 'ENG-2', mine: true, status: 'Todo' }, { key: 'ENG-1', mine: false }] })
  expect(requests.at(-1)).toMatchObject({ url: 'https://api.linear.app/graphql', authorization: 'lin_api_secret' })
  answer = () => [200, { data: { issue: { ...linear('ENG-2', true), description: 'Do it.', branchName: 'maya/eng-2-title', comments: { nodes: [
    { body: 'second', createdAt: '2026-01-02', user: { displayName: 'sam' } }, { body: 'first', createdAt: '2026-01-01', user: null }] } } } }]
  expect(await reopened.read('linear', 'ENG-2')).toMatchObject({
    key: 'ENG-2', branch: 'maya/eng-2-title', text: '# Title of ENG-2\n\nState: todo\n\nDo it.\n\n## Comment from unknown\n\nfirst\n\n## Comment from sam\n\nsecond'
  })

  await expect(reopened.connect({ tracker: 'jira', site: 'http://user@evil/', email: 'a@b.c', token: 't' })).rejects.toThrow('Enter your Jira address')
  answer = () => [200, { accountId: 'me', displayName: 'Maya' }]
  await reopened.connect({ tracker: 'jira', site: 'https://Acme.atlassian.net/jira/boards/1', email: 'maya@example.com', token: 'jira-secret' })
  expect(reopened.connected.jira).toEqual({ name: 'Maya', site: 'acme.atlassian.net' })
  expect(requests.at(-1)).toMatchObject({
    url: 'https://acme.atlassian.net/rest/api/2/myself', authorization: 'Basic ' + Buffer.from('maya@example.com:jira-secret').toString('base64')
  })
  const jira = (key: string, accountId?: string) => ({ key, fields: { summary: 'Fix it', status: { name: 'To Do' }, assignee: accountId ? { accountId } : null } })
  answer = () => [200, { isLast: true, issues: [jira('OPS-1'), jira('OPS-2', 'me')] }]
  expect(await reopened.list('jira', 'log "in')).toMatchObject({ issues: [{ key: 'OPS-2', mine: true, url: 'https://acme.atlassian.net/browse/OPS-2' }, { key: 'OPS-1' }] })
  expect(new URL(requests.at(-1)!.url).searchParams.get('jql')).toBe('text ~ "log in*" ORDER BY updated DESC')
  answer = () => [200, { key: 'OPS-2', fields: { summary: 'Fix it', status: { name: 'To Do' }, description: null, comment: { comments: [] } } }]
  expect(await reopened.read('jira', 'OPS-2')).toMatchObject({ branch: 'OPS-2-fix-it', text: '# Fix it\n\nState: to do' })
  answer = () => [400, { errorMessages: ['The issue key "NO-1" does not exist.'], errors: {} }]
  await expect(reopened.list('jira', 'NO-1')).rejects.toThrow('The issue key "NO-1" does not exist.')
  reopened.disconnect('jira')
  expect(open().connected).toEqual({ linear: { name: 'maya, Acme' } })
})
