import type { PlanUpdateContent } from '@agentclientprotocol/sdk'
import type { AgentId, Command, Project, Settings, SessionUpdate, Tool, Usage } from '../../shared/bridge'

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

export interface Thread extends Draft {
  terminal?: boolean
  project: Project
  title: string
  messages: Message[]
  reviews?: Extract<SessionUpdate, { type: 'review' }>[]
  busy: boolean
  closed: boolean
}

export type ThreadNavigation =
  | { mode: 'peek'; thread?: Thread }
  | { mode: 'cycle'; thread: Thread }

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
