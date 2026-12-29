import type { PlanUpdateContent } from '@agentclientprotocol/sdk'
import type { AgentId, Command, Project, PromptOutcome, Settings, SessionUpdate, Tool, Usage } from '../../shared/bridge'

export { agents } from '../../shared/bridge'

interface Message {
  id: string
  type: 'user' | 'text' | 'thought' | 'error' | 'status' | 'tool' | 'plan'
  text: string
  messageId?: string
  expanded?: boolean
  tool?: Tool
  plan?: PlanUpdateContent
}

export interface Draft {
  id: string
  agent: AgentId
  draft: string
  settings?: Settings
  commands?: Command[]
  usage?: Usage
  notices?: Message[]
  configuring?: boolean
  preloading?: boolean
  customized?: boolean
}

export type ThreadAttention = 'ready' | 'problem' | 'terminal'
export type ThreadState = 'waiting' | 'stopping' | 'working' | 'problem' | 'ready' | 'ended' | 'settled'
export type AttentionSignal = 'waiting' | 'problem' | 'ready'

export interface Thread extends Draft {
  terminal?: boolean
  project: Project
  title: string
  messages: Message[]
  reviews?: Extract<SessionUpdate, { type: 'review' }>[]
  busy: boolean
  stopping?: boolean
  closed: boolean
  archived?: boolean
  archivedAt?: number
  outcome?: PromptOutcome
  attention?: ThreadAttention
}

export type ThreadNavigation =
  | { mode: 'peek'; thread?: Thread }
  | { mode: 'cycle'; thread: Thread }

export function threadState(thread: Thread): ThreadState {
  if (thread.reviews?.length) return 'waiting'
  if (thread.stopping) return 'stopping'
  if (thread.busy) return 'working'
  if (thread.attention === 'terminal') return 'waiting'
  if (thread.attention === 'problem') return 'problem'
  if (thread.attention === 'ready') return 'ready'
  if (thread.closed) return 'ended'
  return 'settled'
}

export function threadStatusLabel(thread: Thread) {
  switch (threadState(thread)) {
    case 'waiting': return thread.terminal ? 'Needs attention' : 'Needs review'
    case 'stopping': return 'Stopping'
    case 'working': return 'Running'
    case 'problem': return thread.outcome === 'incomplete' ? 'Stopped early' : 'Ran into a problem'
    case 'ready': return 'Finished'
    case 'ended': return 'Ended'
    case 'settled': return ''
  }
}

export function isRunning(thread: Thread) {
  return thread.busy || (!!thread.terminal && !thread.closed)
}

export function canArchive(thread: Thread) {
  return !thread.terminal && !thread.archived && !thread.busy && !thread.reviews?.length
}

export function isSettledForArchive(thread: Thread) {
  return canArchive(thread) && !thread.attention && !thread.draft.trim()
}

export function highestAttention(threads: Thread[]): AttentionSignal | undefined {
  let signal: AttentionSignal | undefined
  for (const thread of threads) {
    if (thread.archived) continue
    const state = threadState(thread)
    if (state === 'waiting') return 'waiting'
    if (state === 'problem') signal = 'problem'
    else if (state === 'ready' && !signal) signal = 'ready'
  }
  return signal
}

export function append(thread: Draft | Thread, update: SessionUpdate | { type: 'user'; text: string }) {
  if (update.type === 'settings') {
    thread.settings = update.settings
  } else if (update.type === 'commands') {
    thread.commands = update.commands
  } else if (update.type === 'usage') {
    // Usage reports are snapshots. A context-only update doesn't reset cost.
    thread.usage = { ...update.usage, cost: update.usage.cost ?? thread.usage?.cost }
  } else if (!('messages' in thread)) {
    if (update.type === 'status' || update.type === 'error') {
      thread.notices = [...thread.notices ?? [], { id: crypto.randomUUID(), ...update }]
    }
  } else if (update.type === 'closed') {
    thread.closed = true
    thread.reviews = []
  } else if (update.type === 'review') {
    thread.reviews = [...thread.reviews ?? [], update]
  } else if (update.type === 'dismiss') {
    thread.reviews = thread.reviews?.filter(item => item.id !== update.id)
  } else if (update.type === 'tool') {
    const { tool } = update
    const existing = thread.messages.findLast(m => m.type === 'user' || m.tool?.toolCallId === tool.toolCallId)
    const text = tool.title ?? tool.name ?? 'Tool call'
    if (existing?.type === 'tool') Object.assign(existing, { text, tool })
    else thread.messages.push({ id: crypto.randomUUID(), type: 'tool', text, tool })
  } else if (update.type === 'plan') {
    const { plan } = update
    const existing = thread.messages.find(m => m.plan?.planId === plan.planId)
    const text = plan.type === 'items' ? plan.entries.map(item => item.content).join('\n') : plan.content
    if (existing) Object.assign(existing, { text, plan })
    else thread.messages.push({ id: crypto.randomUUID(), type: 'plan', text, plan })
  } else if (update.type === 'removePlan') {
    thread.messages = thread.messages.filter(m => m.plan?.planId !== update.planId)
  } else {
    const last = thread.messages.at(-1)
    if ((update.type === 'text' || update.type === 'thought') &&
        last?.type === update.type && last.messageId === update.messageId) {
      last.text += update.text
      return
    }
    thread.messages.push({ id: crypto.randomUUID(), ...update })
  }
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(error)
}
