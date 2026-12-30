import type { DraftRequest, GitStatus, NewPull, PullStatus } from '../../shared/bridge'
import { errorText } from './workspace'

const fetchEvery = 5 * 60_000

// What Git and GitHub say about one folder. The title bar and the Git panel share it.
export class Repository {
  status = $state.raw<GitStatus>()
  pull = $state.raw<PullStatus>()
  asking = $state(false)
  problem = $state('')
  // What's being written in the Git panel. It stays while the panel is closed or another folder is open.
  message = $state('')
  form = $state<Omit<NewPull, 'project'>>()
  drafting = $state.raw<{ id: string; kind: DraftRequest['kind'] }>()
  readAt = 0
  askedAt = 0
  private fetchedAt = 0
  private reads = 0
  private asks = 0
  private branch?: string
  private commit = ''

  constructor(readonly path: string) {}

  async read() {
    const read = ++this.reads
    this.readAt = Date.now()
    const status = await window.nimbus.gitStatus(this.path).catch(() => undefined)
    if (!status || read !== this.reads) return
    if (JSON.stringify(status) !== JSON.stringify(this.status)) this.status = status
    if (status.state === 'none' || !status.remote) {
      this.commit = ''
      this.pull = { state: 'no-repo' }
      return
    }
    // Another branch has a pull request of its own.
    if (status.branch !== this.branch) this.pull = undefined
    this.branch = status.branch
    const commit = [status.branch, status.head, status.published, status.ahead].join()
    if (commit === this.commit) return
    this.commit = commit
    await this.ask()
  }

  async ask() {
    const ask = ++this.asks
    this.askedAt = Date.now()
    this.asking = true
    try {
      const pull = await window.nimbus.pullStatus(this.path)
      if (ask !== this.asks) return
      if (JSON.stringify(pull) !== JSON.stringify(this.pull)) this.pull = pull
      this.problem = ''
    } catch (e) {
      if (ask === this.asks) this.problem = errorText(e)
    } finally {
      if (ask === this.asks) this.asking = false
    }
  }

  // Finds out what others have pushed.
  async fetch(now = false) {
    if (this.status?.state !== 'ready' || !this.status.remote || (!now && Date.now() - this.fetchedAt < fetchEvery)) return
    this.fetchedAt = Date.now()
    await window.nimbus.fetchRemote(this.path).catch(() => {})
    await this.read()
  }
}

const known = new Map<string, Repository>()

export function repositoryAt(path: string) {
  let repository = known.get(path)
  if (!repository) known.set(path, repository = new Repository(path))
  return repository
}
