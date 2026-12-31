import { z } from 'zod'
import {
  maxAttachmentText, mergeMethods, type CheckRun, type Connections, type GitHubSetup, type IssueDetails, type IssueList, type MergeRequest, type NewPull,
  type PullComment, type PullRequest, type PullStatus, type ReviewThread
} from '../shared/bridge'
import { findExecutable } from './agents'
import { truncateText } from './handoff'
import { git, run, type CommandOptions, type CommandResult } from './process'
import { branchName, deleteRemoteBranch, isMerged, plain, push, readStatus } from './repository'

const maxLog = 40_000
const settingsAge = 5 * 60_000

export const issueSchema = z.object({
  number: z.number(), title: z.string(), state: z.string(), url: z.string(), body: z.string(),
  comments: z.array(z.object({ author: z.object({ login: z.string() }).nullish(), body: z.string() }))
})

export function issueText({ title, state, body, comments }: Pick<z.infer<typeof issueSchema>, 'title' | 'state' | 'body' | 'comments'>) {
  const replies = comments.map(({ author, body }) => `## Comment from ${author?.login ?? 'unknown'}\n\n${body}`)
  return truncateText([`# ${title}`, 'State: ' + state.toLowerCase(), body, ...replies].filter(Boolean).join('\n\n'), maxAttachmentText)
}

// The person has to set something up before GitHub can be used here.
export class NeedsSetup extends Error {
  constructor(readonly setup: GitHubSetup) { super(setup) }
}

export function setupOf(error: unknown) {
  if (error instanceof NeedsSetup) return { state: error.setup }
  throw error
}

function problem({ stdout, stderr, code }: CommandResult) {
  const text = plain(stderr || stdout).trim()
  if (code === 4 || /gh auth login|not logged in|HTTP 401|Bad credentials/i.test(text)) return new NeedsSetup('signed-out')
  if (/none of the git remotes|no git remotes|not a git repository|Could not resolve to a Repository/i.test(text)) return new NeedsSetup('no-repo')
  const message = text.split('\n').filter(line => line.trim()).slice(0, 6).join('\n').replace(/^(gh|GraphQL|failed to run git): /gm, '')
  if (/could not resolve host|error connecting to|dial tcp|timeout/i.test(message)) return new Error('Couldn’t reach GitHub. Check your connection.')
  return new Error(message ? truncateText(message, 1_000) : 'GitHub didn’t answer. Try again.')
}

// Uses the GitHub CLI's own sign-in, so Nimbus never sees a token.
export async function gh(cwd: string, args: string[], options: CommandOptions = {}) {
  const file = findExecutable('gh')
  if (!file) throw new NeedsSetup('no-cli')
  const env = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_FORCE_TTY: '', CLICOLOR_FORCE: '0', NO_COLOR: '1' }
  return run(file, args, cwd, { timeout: 45_000, ...options, env })
}

async function call(cwd: string, args: string[], options?: CommandOptions) {
  const result = await gh(cwd, args, options)
  if (result.code) throw problem(result)
  return result.stdout
}

export async function viewGitHubItem(cwd: string, kind: 'issue' | 'pr', item: string) {
  const result = await gh(cwd, [kind, 'view', item, '--json', Object.keys(issueSchema.shape).join()], { timeout: 20_000 })
  if (result.code) return
  try {
    return issueSchema.parse(JSON.parse(result.stdout))
  } catch {
    return
  }
}

const repoSchema = z.object({
  nameWithOwner: z.string(), url: z.string(),
  mergeCommitAllowed: z.boolean(), squashMergeAllowed: z.boolean(), rebaseMergeAllowed: z.boolean(),
  viewerDefaultMergeMethod: z.string(), deleteBranchOnMerge: z.boolean()
})
type Repo = z.infer<typeof repoSchema>
const repos = new Map<string, { at: number; repo: Promise<Repo> }>()

function readRepo(cwd: string) {
  const known = repos.get(cwd)
  if (known && Date.now() - known.at < settingsAge) return known.repo
  const repo = call(cwd, ['repo', 'view', '--json', Object.keys(repoSchema.shape).join()]).then(text => repoSchema.parse(JSON.parse(text)))
  repos.set(cwd, { at: Date.now(), repo })
  repo.catch(() => repos.delete(cwd))
  return repo
}

const target = ({ nameWithOwner, url }: Repo) => ({
  host: new URL(url).hostname, owner: nameWithOwner.split('/')[0], name: nameWithOwner.split('/')[1],
  flag: ['--repo', new URL(url).hostname + '/' + nameWithOwner]
})

const graphqlRequest = (host: string, query: string, variables: Record<string, unknown>): [string[], CommandOptions] =>
  [['api', 'graphql', '--hostname', host, '--input', '-'], { input: JSON.stringify({ query, variables }) }]

async function graphql(cwd: string, host: string, query: string, variables: Record<string, unknown>) {
  const result = await gh(cwd, ...graphqlRequest(host, query, variables))
  // A token that can't read one field still gets the rest.
  const answer = z.object({ data: z.record(z.string(), z.unknown()).nullish() }).safeParse(parse(result.stdout))
  if (!answer.success || !answer.data.data || (result.code && !answer.data.data.repository)) throw problem(result)
  return answer.data.data
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const checksFragment = `fragment Checks on Commit {
  statusCheckRollup { state contexts(first: 100) { totalCount nodes {
    __typename
    ... on CheckRun { id name status conclusion detailsUrl startedAt title checkSuite { workflowRun { workflow { name } } } }
    ... on StatusContext { id context state targetUrl description createdAt }
  } } }
}`
const comment = 'id body createdAt isMinimized author { login }'
const statusQuery = `query($owner: String!, $name: String!, $branch: String!, $commit: GitObjectID!) {
  repository(owner: $owner, name: $name) {
    object(oid: $commit) { ...Checks }
    pullRequests(headRefName: $branch, first: 10, orderBy: { field: CREATED_AT, direction: DESC }) { nodes {
      id number title url state isDraft baseRefName headRefOid mergeable mergeStateStatus reviewDecision
      headRepositoryOwner { login }
      commits(last: 1) { nodes { commit { ...Checks } } }
      reviewThreads(first: 100) { nodes {
        id isResolved isOutdated path line originalLine
        comments(first: 50) { nodes { ${comment} url diffHunk } }
      } }
      reviews(last: 50) { nodes { id body state submittedAt author { login } } }
      comments(last: 50) { nodes { ${comment} } }
    } }
  }
}
${checksFragment}`

const author = z.object({ login: z.string() }).nullish()
const commentSchema = z.object({ id: z.string(), body: z.string(), createdAt: z.string(), isMinimized: z.boolean().nullish(), author })
const nodes = <T extends z.ZodType>(item: T) => z.object({ nodes: z.array(item.nullish()) }).transform(({ nodes }) => nodes.filter(node => node != null))
const checkSchema = z.discriminatedUnion('__typename', [
  z.object({
    __typename: z.literal('CheckRun'), id: z.string(), name: z.string(), status: z.string(), conclusion: z.string().nullish(),
    detailsUrl: z.string().nullish(), startedAt: z.string().nullish(), title: z.string().nullish(),
    checkSuite: z.object({ workflowRun: z.object({ workflow: z.object({ name: z.string() }) }).nullish() }).nullish()
  }),
  z.object({
    __typename: z.literal('StatusContext'), id: z.string(), context: z.string(), state: z.string(),
    targetUrl: z.string().nullish(), description: z.string().nullish(), createdAt: z.string().nullish()
  })
])
const commitSchema = z.object({
  statusCheckRollup: z.object({
    state: z.string(), contexts: z.object({ totalCount: z.number(), nodes: z.array(checkSchema.nullish()) })
  }).nullish()
})
const pullSchema = z.object({
  id: z.string(), number: z.number(), title: z.string(), url: z.string(), state: z.enum(['OPEN', 'MERGED', 'CLOSED']), isDraft: z.boolean(),
  baseRefName: z.string(), headRefOid: z.string(), mergeable: z.string(), mergeStateStatus: z.string(), reviewDecision: z.string().nullish(),
  headRepositoryOwner: author,
  commits: nodes(z.object({ commit: commitSchema })),
  reviewThreads: nodes(z.object({
    id: z.string(), isResolved: z.boolean(), isOutdated: z.boolean(), path: z.string(), line: z.number().nullish(), originalLine: z.number().nullish(),
    comments: nodes(commentSchema.extend({ url: z.string(), diffHunk: z.string() }))
  })),
  reviews: nodes(z.object({ id: z.string(), body: z.string(), state: z.string(), submittedAt: z.string().nullish(), author })),
  comments: nodes(commentSchema)
})
const answerSchema = z.object({
  repository: z.object({ object: commitSchema.partial().nullish(), pullRequests: nodes(pullSchema) })
})

export function readChecks(commit: z.input<typeof commitSchema> | undefined | null): Pick<PullStatus & { state: 'ready' }, 'checks' | 'result'> {
  const rollup = commit?.statusCheckRollup
  if (!rollup) return { checks: [] }
  // A check that ran again is listed once for each run. Only the newest counts.
  const latest = new Map<string, { at: string; check: CheckRun }>()
  for (const item of rollup.contexts.nodes) {
    if (!item) continue
    let check: CheckRun
    let at: string
    if (item.__typename === 'CheckRun') {
      const workflow = item.checkSuite?.workflowRun?.workflow.name
      const { status, conclusion } = item
      check = {
        id: item.id, name: (workflow ? workflow + ' / ' : '') + item.name, url: item.detailsUrl ?? undefined,
        state: status !== 'COMPLETED' ? 'running' : conclusion === 'SUCCESS' ? 'passed' : conclusion === 'SKIPPED' || conclusion === 'NEUTRAL' ? 'skipped' : 'failed',
        job: /\/actions\/runs\/\d+\/job\/(\d+)/.exec(item.detailsUrl ?? '')?.[1],
        detail: conclusion && !/^(SUCCESS|FAILURE|SKIPPED|NEUTRAL)$/.test(conclusion) ? conclusion.toLowerCase().replaceAll('_', ' ') : item.title || undefined
      }
      at = item.startedAt ?? ''
    } else {
      check = {
        id: item.id, name: item.context, url: item.targetUrl ?? undefined, detail: item.description || undefined,
        state: item.state === 'SUCCESS' ? 'passed' : item.state === 'PENDING' || item.state === 'EXPECTED' ? 'running' : 'failed'
      }
      at = item.createdAt ?? ''
    }
    const known = latest.get(check.name)
    if (!known || known.at <= at) latest.set(check.name, { at, check })
  }
  const order = { failed: 0, running: 1, passed: 2, skipped: 3 }
  const checks = [...latest.values()].map(({ check }) => check).sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name))
  // Only GitHub's own summary covers the ones that didn't fit in the list.
  const state = rollup.contexts.totalCount > rollup.contexts.nodes.length
    ? { SUCCESS: 'passed' as const, PENDING: 'running' as const, EXPECTED: 'running' as const }[rollup.state] ?? 'failed'
    : checks.find(check => check.state !== 'skipped')?.state ?? 'passed'
  return { checks, result: state === 'skipped' ? 'passed' : state }
}

// Bots pad their comments with badges and hidden notes. Code keeps every character.
export function readable(text: string) {
  return text.replace(/\r\n/g, '\n').split(/(^```[\s\S]*?^```|`[^`\n]+`)/m).map((part, i) => i % 2 ? part : part
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?(a|abbr|b|br|details|div|em|h[1-6]|hr|i|img|kbd|li|ol|p|picture|source|span|strong|sub|summary|sup|table|tbody|td|th|thead|tr|ul)\b[^>]*>/gi, '')
  ).join('').replace(/[^\S\n]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
}

function toComment({ id, body, createdAt, author }: z.infer<typeof commentSchema>): PullComment {
  return { id, author: author?.login ?? 'ghost', text: readable(body), at: Date.parse(createdAt) }
}

function toPull(pull: z.infer<typeof pullSchema>): PullRequest {
  const merging = {
    CLEAN: 'ready', HAS_HOOKS: 'ready', UNSTABLE: 'unstable', BLOCKED: 'blocked', BEHIND: 'behind', DIRTY: 'conflicts', DRAFT: 'blocked'
  } as const
  const verdicts = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes' } as const
  const decisions = { ...verdicts, REVIEW_REQUIRED: 'required' } as const
  const reviews = pull.reviews.flatMap(({ id, body, state, submittedAt, author }): PullComment[] => {
    const text = readable(body)
    const verdict = verdicts[state as keyof typeof verdicts]
    return state !== 'PENDING' && submittedAt && (text || verdict)
      ? [{ id, author: author?.login ?? 'ghost', text, at: Date.parse(submittedAt), ...(verdict && { verdict }) }] : []
  })
  return {
    id: pull.id, number: pull.number, title: pull.title, url: pull.url, base: pull.baseRefName, head: pull.headRefOid,
    state: pull.state === 'MERGED' ? 'merged' : pull.isDraft ? 'draft' : 'open',
    merge: pull.mergeable === 'CONFLICTING' ? 'conflicts' : merging[pull.mergeStateStatus as keyof typeof merging] ?? 'checking',
    review: decisions[pull.reviewDecision as keyof typeof decisions],
    threads: pull.reviewThreads.flatMap(({ comments, ...thread }): ReviewThread[] => comments.length ? [{
      id: thread.id, path: thread.path, line: thread.line ?? thread.originalLine ?? undefined, resolved: thread.isResolved, outdated: thread.isOutdated,
      url: comments[0].url, code: comments[0].diffHunk.split('\n').filter(line => !line.startsWith('@@')).slice(-4), comments: comments.map(toComment)
    }] : []),
    comments: [...reviews, ...pull.comments.filter(item => !item.isMinimized).map(toComment).filter(item => item.text)].sort((a, b) => a.at - b.at)
  }
}

// The pull request for the branch that's checked out, if there is one, and how its checks are doing.
export async function readPull(cwd: string): Promise<PullStatus> {
  const status = await readStatus(cwd)
  if (status.state === 'none' || !status.remote) return { state: 'no-repo' }
  const { branch, target: name, head, base, remote } = status
  try {
    const repo = await readRepo(cwd)
    const { host, owner, name: repoName } = target(repo)
    const methods = mergeMethods.filter(method => ({ squash: repo.squashMergeAllowed, merge: repo.mergeCommitAllowed, rebase: repo.rebaseMergeAllowed })[method])
      .sort((a, b) => Number(b === repo.viewerDefaultMergeMethod.toLowerCase()) - Number(a === repo.viewerDefaultMergeMethod.toLowerCase()))
    const empty: PullStatus = { state: 'ready', repo: repo.nameWithOwner, methods, checks: [] }
    if (!head || !name) return empty
    const { repository } = answerSchema.parse(await graphql(cwd, host, statusQuery, { owner, name: repoName, branch: name, commit: head }))
    const found = branch === base ? [] : repository.pullRequests
    // A fork can have a branch with the same name.
    const mine = await headOwner(cwd, remote) ?? owner
    const own = found.filter(pull => pull.headRepositoryOwner?.login.toLowerCase() === mine.toLowerCase())
    let pull = own.find(item => item.state === 'OPEN')
    if (!pull) {
      const merged = own.find(item => item.state === 'MERGED')
      // Work that came after the merge belongs in another pull request.
      if (merged && await isMerged(cwd, remote, merged.number, merged.headRefOid)) pull = merged
    }
    return { ...empty, ...readChecks(pull?.commits[0]?.commit ?? repository.object as z.infer<typeof commitSchema> | undefined), pull: pull && toPull(pull) }
  } catch (error) {
    return setupOf(error)
  }
}

// A remote can also be a folder, which has no owner.
export function ownerOf(url: string) {
  return /^(?:[a-z][a-z+]*:\/\/[^/]+\/|[^/\\:]{2,}:)([^/]+)\/[^/]+\s*$/.exec(url)?.[1]
}

async function headOwner(cwd: string, remote: string) {
  return ownerOf((await git(cwd, ['remote', 'get-url', '--push', remote])).stdout)
}

export async function createPull(cwd: string, { title, body, base, draft }: Omit<NewPull, 'project'>) {
  const repo = target(await readRepo(cwd))
  await push(cwd)
  const status = await readStatus(cwd)
  if (status.state === 'none' || !status.remote || !status.target) throw new Error('Create a branch first.')
  const owner = await headOwner(cwd, status.remote)
  const head = owner && owner.toLowerCase() !== repo.owner.toLowerCase() ? owner + ':' + status.target : status.target
  await call(cwd, ['pr', 'create', ...repo.flag, '--base', base, '--head', head, '--title', title, '--body-file', '-', ...(draft ? ['--draft'] : [])], { input: body })
}

export async function markReady(cwd: string, number: number) {
  await call(cwd, ['pr', 'ready', String(number), ...target(await readRepo(cwd)).flag])
}

export async function mergePull(cwd: string, { number, head, method }: Omit<MergeRequest, 'project'>) {
  await call(cwd, ['pr', 'merge', String(number), ...target(await readRepo(cwd)).flag, '--' + method, '--match-head-commit', head], { timeout: 90_000 })
}

async function change(cwd: string, mutation: string, variables: Record<string, unknown>) {
  await call(cwd, ...graphqlRequest(target(await readRepo(cwd)).host, mutation, variables))
}

export function replyToThread(cwd: string, thread: string, body: string) {
  return change(cwd, `mutation($thread: ID!, $body: String!) {
    addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $thread, body: $body }) { clientMutationId }
  }`, { thread, body })
}

export function resolveThread(cwd: string, thread: string, resolved: boolean) {
  const name = resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
  return change(cwd, `mutation($thread: ID!) { ${name}(input: { threadId: $thread }) { clientMutationId } }`, { thread })
}

export function commentOnPull(cwd: string, pull: string, body: string) {
  return change(cwd, 'mutation($pull: ID!, $body: String!) { addComment(input: { subjectId: $pull, body: $body }) { clientMutationId } }', { pull, body })
}

// Turns "job, step, time and line" into lines under the name of their step.
export function readLog(text: string) {
  const lines: string[] = []
  let step = ''
  // The CLI spells out the escape character in front of a color.
  for (const row of plain(text.replace(/\^\[(?=\[)/g, '\x1b')).split('\n')) {
    const [, name = '', line] = /^[^\t]*\t([^\t]*)\t(.*)$/.exec(row) ?? [undefined, undefined, row]
    if (name && name !== step && name !== 'UNKNOWN STEP') lines.push('', '== ' + name)
    step = name || step
    const content = line.replace(/^\ufeff/, '').replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '')
    if (content === '##[endgroup]') continue
    lines.push(content.replace(/^##\[error\]/, 'Error: ').replace(/^##\[warning\]/, 'Warning: ').replace(/^##\[\w+\]/, ''))
  }
  const log = lines.join('\n').trim()
  // What broke is near the end.
  return log.length > maxLog ? '(The start of this log is left out.)\n' + log.slice(log.indexOf('\n', log.length - maxLog) + 1) : log
}

export async function readCheck(cwd: string, { job, name, detail, url }: Pick<CheckRun, 'job' | 'name' | 'detail' | 'url'>) {
  const about = [name + ' failed.', detail, url].filter(Boolean).join('\n')
  if (!job) return about + '\n\nThis check doesn’t run in GitHub Actions, so its log isn’t included.'
  const result = await gh(cwd, ['run', 'view', ...target(await readRepo(cwd)).flag, '--job', job, '--log-failed'], { timeout: 90_000 })
  const log = result.code ? '' : readLog(result.stdout)
  return about + '\n\n' + (log || 'GitHub has no log for it. It may still be finishing, or the log has expired.')
}

export interface Leftovers { number: number; base: string; remote: string; target: string; branch?: string }

// What a merged pull request leaves behind here. Throws when removing it would lose work.
export async function findLeftovers(cwd: string): Promise<Leftovers> {
  const status = await readStatus(cwd)
  if (status.state === 'none' || !status.remote || !status.target) throw new Error('There’s nothing to clean up here.')
  const { files, remote } = status
  if (files.length) {
    throw new Error(`Nothing was cleaned up, because ${files.length === 1 ? files[0].path + ' has' : files.length + ' files have'} changes that aren’t committed.`)
  }
  const found = await readPull(cwd)
  if (found.state !== 'ready' || found.pull?.state !== 'merged') {
    throw new Error('Nothing was cleaned up, because this branch has commits that aren’t in a merged pull request.')
  }
  return { number: found.pull.number, base: found.pull.base, remote, target: status.target, branch: status.branch }
}

// GitHub closes pull requests that were waiting to merge into a branch when that branch is deleted.
export async function deleteMergedBranch(cwd: string, { remote, target: name }: Leftovers) {
  const repo = await readRepo(cwd)
  if (repo.deleteBranchOnMerge) return
  const waiting = await call(cwd, ['pr', 'list', ...target(repo).flag, '--base', name, '--state', 'open', '--json', 'number'])
  const pulls = z.array(z.object({ number: z.number() })).parse(JSON.parse(waiting))
  if (pulls.length) return `${name} is still on GitHub, because #${pulls[0].number} is based on it.`
  return deleteRemoteBranch(cwd, remote, name)
}

const listedIssue = z.object({
  number: z.number(), title: z.string(), url: z.string(), state: z.string(), assignees: nodes(z.object({ login: z.string() }))
})
const issuesSchema = z.object({
  viewer: z.object({ login: z.string() }),
  repository: z.object({ issues: nodes(listedIssue).optional(), issue: listedIssue.nullish() }),
  search: nodes(listedIssue).optional()
})
const issueFields = 'number title url state assignees(first: 10) { nodes { login } }'

export async function listIssues(cwd: string, query: string): Promise<IssueList> {
  try {
    const { host, owner, name } = target(await readRepo(cwd))
    const number = /^#?(\d{1,9})$/.exec(query)?.[1]
    const answer = issuesSchema.parse(await graphql(cwd, host, `query($owner: String!, $name: String!${number ? ', $number: Int!' : query ? ', $search: String!' : ''}) {
      viewer { login }
      repository(owner: $owner, name: $name) { ${number ? `issue(number: $number) { ${issueFields} }`
        : query ? 'id' : `issues(states: OPEN, first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ${issueFields} } }`} }
      ${query && !number ? `search(type: ISSUE, first: 50, query: $search) { nodes { ... on Issue { ${issueFields} } } }` : ''}
    }`, { owner, name, ...(number ? { number: Number(number) } : query && { search: `repo:${owner}/${name} is:issue is:open ${query}` }) }))
    const { viewer, repository: { issue, issues = [] }, search = [] } = answer
    const found = [...(issue ? [issue] : []), ...issues, ...search]
    return {
      state: 'ready', issues: found.map(({ number, title, url, state, assignees }) => ({
        tracker: 'github' as const, key: '#' + number, title, url, status: state === 'OPEN' ? 'Open' : 'Closed',
        mine: assignees.some(({ login }) => login === viewer.login)
      })).sort((a, b) => Number(b.mine) - Number(a.mine))
    }
  } catch (error) {
    return setupOf(error)
  }
}

export async function readIssue(cwd: string, key: string): Promise<IssueDetails> {
  const repo = target(await readRepo(cwd))
  const issue = issueSchema.parse(JSON.parse(await call(cwd, ['issue', 'view', key.replace('#', ''), ...repo.flag, '--json', Object.keys(issueSchema.shape).join()])))
  const { number, title, url } = issue
  return { tracker: 'github', key: '#' + number, title, url, text: issueText(issue), branch: branchName(String(number), title) }
}

// Who the GitHub CLI is signed in as.
export async function githubAccount(cwd: string): Promise<Connections['github']> {
  try {
    const saved = await gh(cwd, ['config', 'get', 'user', '--host', 'github.com'])
    const name = saved.stdout.trim() || (await gh(cwd, ['api', 'user', '--jq', '.login'])).stdout.trim()
    return /^[\w-]+$/.test(name) ? { state: 'ready', name } : { state: 'signed-out' }
  } catch (error) {
    if (error instanceof NeedsSetup) return { state: 'no-cli' }
    throw error
  }
}
