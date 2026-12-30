// Stands in for the GitHub CLI. Loaded into a copy of Node named "gh", which would otherwise look for a script named "pr".
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs')
const { basename } = require('node:path')
const { execFileSync } = require('node:child_process')

// The name it was started by. On macOS the executable is a link to Node, and its own path says "node".
if (/^gh(\.exe)?$/i.test(basename(process.argv0))) {
  const args = [basename(process.argv[1] ?? ''), ...process.argv.slice(2)]
  const stdin = () => { try { return readFileSync(0, 'utf8') } catch { return '' } }
  const state = JSON.parse(readFileSync(process.env.GH_STATE, 'utf8'))
  const save = () => writeFileSync(process.env.GH_STATE, JSON.stringify(state))
  const option = name => args[args.indexOf(name) + 1]
  const reply = (value, code = 0) => {
    process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value))
    process.exit(code)
  }
  const fail = (text, code = 1) => {
    process.stderr.write(text + '\n')
    process.exit(code)
  }
  const log = call => appendFileSync(process.env.GH_STATE + '.log', JSON.stringify(call) + '\n')
  const command = args.slice(0, 2).join(' ')
  if (state.signedOut) fail('To get started with GitHub CLI, please run:  gh auth login', 4)
  if (command === 'repo view') {
    reply({
      nameWithOwner: 'acme/atlas', url: 'https://github.com/acme/atlas', mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false,
      viewerDefaultMergeMethod: 'MERGE', deleteBranchOnMerge: false
    })
  } else if (command === 'config get') reply('octo\n')
  else if (command === 'api graphql') {
    const { query, variables } = JSON.parse(stdin())
    if (query.startsWith('mutation')) {
      const name = /(\w+)\(input/.exec(query)[1]
      log({ name, ...variables })
      const thread = state.pull?.reviewThreads.nodes.find(item => item.id === variables.thread)
      if (name === 'resolveReviewThread') thread.isResolved = true
      if (name === 'unresolveReviewThread') thread.isResolved = false
      if (name === 'addPullRequestReviewThreadReply') {
        thread.comments.nodes.push({ ...thread.comments.nodes[0], id: 'reply', body: variables.body, author: { login: 'octo' } })
      }
      save()
      reply({ data: { [name]: { clientMutationId: null } } })
    }
    if (query.includes('issues(states')) reply({ data: { viewer: { login: 'octo' }, repository: { issues: { nodes: state.issues ?? [] } } } })
    if (query.includes('issue(number')) {
      reply({ data: { viewer: { login: 'octo' }, repository: { issue: (state.issues ?? []).find(item => item.number === variables.number) ?? null } } })
    }
    if (query.includes('search(')) {
      log({ search: variables.search })
      reply({ data: { viewer: { login: 'octo' }, repository: { id: 'R' }, search: { nodes: (state.issues ?? []).slice(0, 1) } } })
    }
    const pull = state.pull && variables.branch === state.pull.branch ? [state.pull] : []
    reply({ data: { repository: { object: { statusCheckRollup: state.checks ?? null }, pullRequests: { nodes: pull } } } })
  } else if (command === 'pr create') {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    const call = { base: option('--base'), head: option('--head'), title: option('--title'), body: stdin(), draft: args.includes('--draft') }
    log({ name: 'create', ...call })
    state.pull = {
      id: 'PR_1', number: 7, title: call.title, url: 'https://github.com/acme/atlas/pull/7', state: 'OPEN', isDraft: call.draft, baseRefName: call.base,
      headRefOid: head, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null, headRepositoryOwner: { login: 'acme' },
      commits: { nodes: [{ commit: { statusCheckRollup: state.checks ?? null } }] }, reviewThreads: { nodes: state.threads ?? [] },
      reviews: { nodes: [] }, comments: { nodes: [] }, branch: call.head
    }
    save()
    reply(state.pull.url + '\n')
  } else if (command === 'pr ready') {
    state.pull.isDraft = false
    save()
    reply('')
  } else if (command === 'pr merge') {
    log({ name: 'merge', number: args[2], method: args.find(arg => /^--(merge|squash|rebase)$/.test(arg)), head: option('--match-head-commit') })
    if (option('--match-head-commit') !== state.pull.headRefOid) fail('GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)')
    state.pull.state = 'MERGED'
    save()
    reply('')
  } else if (command === 'pr list') reply(state.waiting ?? [])
  else if (command === 'run view') reply(state.log ?? '')
  else if (command === 'issue view') {
    const issue = state.issues.find(item => String(item.number) === args[2])
    if (!issue) fail('GraphQL: Could not resolve to an issue or pull request with the number of ' + args[2] + '.')
    reply({ number: issue.number, title: issue.title, state: issue.state, url: issue.url, body: issue.body, comments: issue.comments ?? [] })
  } else fail('unknown command ' + args.join(' '))
}
