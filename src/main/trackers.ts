import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { trackers, type Connection, type Connections, type IssueDetails, type IssueList, type IssueSummary } from '../shared/bridge'
import { issueText } from './attachments'
import { branchName } from './repository'

type Service = 'linear' | 'jira'
type Fetch = (url: string, init: RequestInit) => Promise<Response>
// Keeps tokens unreadable on disk. The operating system holds the key.
export interface Vault { encrypt: (text: string) => string; decrypt: (text: string) => string }

const savedSchema = z.object({
  linear: z.object({ name: z.string(), secret: z.string() }).optional().catch(undefined),
  jira: z.object({ name: z.string(), secret: z.string(), site: z.url(), email: z.string(), account: z.string() }).optional().catch(undefined)
})
type Saved = z.infer<typeof savedSchema>

const linearUrl = 'https://api.linear.app/graphql'
const linearUser = z.object({ displayName: z.string(), organization: z.object({ name: z.string() }) })
const linearIssue = z.object({
  identifier: z.string(), title: z.string(), url: z.string(), state: z.object({ name: z.string() }), assignee: z.object({ isMe: z.boolean() }).nullish()
})
const linearFields = 'identifier title url state { name } assignee { isMe }'
const linearOpen = 'filter: { state: { type: { nin: ["completed", "canceled", "duplicate"] } } }, first: 50, orderBy: updatedAt'
const linearList = z.object({ nodes: z.array(linearIssue) })
const linearDetails = linearIssue.extend({
  description: z.string().nullish(), branchName: z.string(),
  comments: z.object({ nodes: z.array(z.object({ body: z.string(), createdAt: z.string(), user: z.object({ displayName: z.string() }).nullish() })) })
})

const jiraIssue = z.object({
  key: z.string(),
  fields: z.object({ summary: z.string(), status: z.object({ name: z.string() }), assignee: z.object({ accountId: z.string() }).nullish() })
})
const jiraDetails = z.object({
  key: z.string(),
  fields: z.object({
    summary: z.string(), status: z.object({ name: z.string() }), description: z.string().nullish(),
    comment: z.object({ comments: z.array(z.object({ body: z.string(), author: z.object({ displayName: z.string() }).nullish() })) }).nullish()
  })
})

export function jiraSite(text: string) {
  const host = text.trim().replace(/^https?:\/\//i, '').split(/[/?#]/)[0].toLowerCase()
  const url = URL.parse('https://' + (host.includes('.') ? host : host + '.atlassian.net'))
  if (!host || !url || url.username || url.host !== url.hostname) throw new Error('Enter your Jira address, such as example.atlassian.net.')
  return url.origin
}

export class Trackers {
  private saved: Saved = {}

  constructor(private readonly file: string, private readonly vault: Vault, private readonly fetch: Fetch) {
    try {
      this.saved = savedSchema.parse(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      // Nothing has been connected yet.
    }
  }

  private update(change: Partial<Saved>) {
    const saved = { ...this.saved, ...change }
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    writeFileSync(this.file + '.tmp', JSON.stringify(saved), { encoding: 'utf8', mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.saved = saved
  }

  get connected(): Pick<Connections, Service> {
    const { linear, jira } = this.saved
    return { ...(linear && { linear: { name: linear.name } }), ...(jira && { jira: { name: jira.name, site: new URL(jira.site).hostname } }) }
  }

  private secret(service: Service) {
    const saved = this.saved[service]
    if (!saved) throw new Error(trackers[service] + ' isn’t connected.')
    try {
      return this.vault.decrypt(saved.secret)
    } catch {
      throw new Error(`Couldn’t unlock your ${trackers[service]} token. Connect it again in Settings → Issues.`)
    }
  }

  private async send(service: Service, url: string, init: RequestInit) {
    let response: Response
    let text: string
    try {
      response = await this.fetch(url, { ...init, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20_000) })
      text = await response.text()
    } catch {
      throw new Error(`Couldn’t reach ${trackers[service]}. Check ${service === 'jira' ? 'its address and ' : ''}your connection.`)
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error(`${trackers[service]} didn’t accept your token. Check that it’s right and hasn’t expired.`)
    }
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      throw new Error(`${trackers[service]} sent an answer that Nimbus can’t read.`)
    }
    return { status: response.status, data }
  }

  private async linear<T extends z.ZodType>(token: string, query: string, schema: T, variables: Record<string, unknown> = {}): Promise<z.infer<T>> {
    const { data } = await this.send('linear', linearUrl, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: token }, body: JSON.stringify({ query, variables })
    })
    const answer = z.object({ data: schema }).safeParse(data)
    if (answer.success) return (answer.data as { data: z.infer<T> }).data
    const problem = z.object({ errors: z.array(z.object({ extensions: z.object({ userPresentableMessage: z.string() }) })).min(1) }).safeParse(data)
    throw new Error(problem.data?.errors[0].extensions.userPresentableMessage ?? 'Linear sent an answer that Nimbus can’t read.')
  }

  private async jira<T extends z.ZodType>(connection: { site: string; email: string; token: string }, path: string, schema: T): Promise<z.infer<T>> {
    const { status, data } = await this.send('jira', connection.site + '/rest/api/2/' + path, {
      headers: { accept: 'application/json', authorization: 'Basic ' + Buffer.from(connection.email + ':' + connection.token).toString('base64') }
    })
    const answer = schema.safeParse(data)
    if (status < 400 && answer.success) return answer.data
    const problem = z.object({ errorMessages: z.array(z.string()).min(1) }).safeParse(data)
    throw new Error(problem.data?.errorMessages[0].slice(0, 300) ?? 'Jira sent an answer that Nimbus can’t read.')
  }

  private jiraConnection() {
    const token = this.secret('jira')
    const { site, email, account } = this.saved.jira!
    return { site, email, account, token }
  }

  // Tries the token first, so one that doesn't work is never saved.
  async connect(connection: Connection) {
    if (connection.tracker === 'linear') {
      const { viewer } = await this.linear(connection.token, '{ viewer { displayName organization { name } } }', z.object({ viewer: linearUser }))
      this.update({ linear: { name: `${viewer.displayName}, ${viewer.organization.name}`, secret: this.vault.encrypt(connection.token) } })
      return
    }
    const { email, token } = connection
    const site = jiraSite(connection.site)
    const user = await this.jira({ site, email, token }, 'myself', z.object({ accountId: z.string(), displayName: z.string() }))
    this.update({ jira: { name: user.displayName, account: user.accountId, site, email, secret: this.vault.encrypt(token) } })
  }

  disconnect(service: Service) {
    this.update({ [service]: undefined })
  }

  async list(service: Service, query: string): Promise<IssueList> {
    if (!this.saved[service]) return { state: 'not-connected' }
    const issues = service === 'linear' ? await this.listLinear(query) : await this.listJira(query)
    const known = new Set<string>()
    return {
      state: 'ready',
      issues: issues.filter(({ key }) => !known.has(key) && known.add(key)).sort((a, b) => Number(b.mine) - Number(a.mine))
    }
  }

  private async listLinear(query: string): Promise<IssueSummary[]> {
    const token = this.secret('linear')
    const nodes = query
      ? (await this.linear(token, `query($term: String!) { searchIssues(term: $term, first: 50) { nodes { ${linearFields} } } }`,
        z.object({ searchIssues: linearList }), { term: query })).searchIssues.nodes
      : await this.linear(token, `{ viewer { assignedIssues(${linearOpen}) { nodes { ${linearFields} } } } issues(${linearOpen}) { nodes { ${linearFields} } } }`,
        z.object({ viewer: z.object({ assignedIssues: linearList }), issues: linearList }))
        .then(({ viewer, issues }) => [...viewer.assignedIssues.nodes, ...issues.nodes])
    return nodes.map(({ identifier: key, title, url, state, assignee }) =>
      ({ tracker: 'linear', key, title, url, status: state.name, mine: !!assignee?.isMe }))
  }

  private async listJira(query: string): Promise<IssueSummary[]> {
    const connection = this.jiraConnection()
    const search = async (jql: string) => (await this.jira(connection,
      'search/jql?' + new URLSearchParams({ jql, maxResults: '50', fields: 'summary,status,assignee' }), z.object({ issues: z.array(jiraIssue) }))).issues
    const key = /^[a-z][a-z0-9_]+-\d+$/i.test(query)
    // Jira gives most punctuation a meaning of its own.
    const words = query.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    const found = key ? await search(`key = "${query}"`)
      : words ? await search(`text ~ "${words}*" ORDER BY updated DESC`)
      : (await Promise.all(['assignee = currentUser() AND ', ''].map(mine => search(mine + 'statusCategory != Done ORDER BY updated DESC')))).flat()
    return found.map(({ key, fields }) => ({
      tracker: 'jira', key, title: fields.summary, url: `${connection.site}/browse/${key}`, status: fields.status.name,
      mine: fields.assignee?.accountId === connection.account
    }))
  }

  async read(service: Service, key: string): Promise<IssueDetails> {
    if (service === 'linear') {
      const { issue } = await this.linear(this.secret('linear'), `query($id: String!) { issue(id: $id) {
        ${linearFields} description branchName comments(first: 50) { nodes { body createdAt user { displayName } } }
      } }`, z.object({ issue: linearDetails }), { id: key })
      const comments = issue.comments.nodes.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(({ body, user }) => ({ body, author: user && { login: user.displayName } }))
      return {
        tracker: 'linear', key: issue.identifier, title: issue.title, url: issue.url, branch: issue.branchName,
        text: issueText({ title: issue.title, state: issue.state.name, body: issue.description ?? '', comments })
      }
    }
    const connection = this.jiraConnection()
    const { fields, key: id } = await this.jira(connection, `issue/${encodeURIComponent(key)}?fields=summary,status,description,comment`, jiraDetails)
    const comments = (fields.comment?.comments ?? []).map(({ body, author }) => ({ body, author: author && { login: author.displayName } }))
    return {
      tracker: 'jira', key: id, title: fields.summary, url: `${connection.site}/browse/${id}`, branch: branchName(id, fields.summary),
      text: issueText({ title: fields.summary, state: fields.status.name, body: fields.description ?? '', comments })
    }
  }
}
