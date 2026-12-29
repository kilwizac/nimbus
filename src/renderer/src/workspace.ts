import type { AgentId, Project, Settings, SessionUpdate } from '../../shared/bridge'

export const agents = {
  codex: { name: 'Codex', adapter: '@agentclientprotocol/codex-acp', login: 'codex login' },
  claude: { name: 'Claude Code', adapter: '@agentclientprotocol/claude-agent-acp', login: 'claude auth login' },
  antigravity: { name: 'Antigravity', adapter: 'agy acp', login: 'agy login' }
}

interface Message {
  id: string
  type: 'user' | 'text' | 'error' | 'status' | 'tool'
  text: string
  toolId?: string
  status?: string
}

export interface Draft {
  id: string
  agent: AgentId
  draft: string
  settings?: Settings
  configuring?: boolean
}

export interface Thread extends Draft {
  project: Project
  title: string
  messages: Message[]
  busy: boolean
  closed: boolean
}

export function append(thread: Thread, update: SessionUpdate | { type: 'user'; text: string }) {
  const last = thread.messages.at(-1)
  if (update.type === 'settings') {
    thread.settings = update.settings
  } else if (update.type === 'closed') {
    thread.closed = true
  } else if (update.type === 'text' && last?.type === 'text') {
    last.text += update.text
  } else if (update.type === 'tool') {
    const existing = thread.messages.find(message => message.toolId === update.id)
    if (existing) {
      existing.text = update.title ?? existing.text
      existing.status = update.status ?? existing.status
    } else {
      thread.messages.push({
        id: crypto.randomUUID(), type: 'tool', toolId: update.id,
        text: update.title ?? 'Tool call', status: update.status
      })
    }
  } else {
    thread.messages.push({ id: crypto.randomUUID(), ...update })
  }
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(error)
}
