export const agentIds = ['codex', 'claude', 'antigravity'] as const
export type AgentId = (typeof agentIds)[number]

export interface Project {
  name: string
  path: string
}

export interface Workspace {
  projects: Project[]
  available: Record<AgentId, boolean>
  platform: string
}

export interface SessionKey {
  id: string
  agent: AgentId
  project: string
}

export interface Choice {
  current: string
  options: { value: string; name: string }[]
}

export type Setting = 'model' | 'thought_level'
export type Settings = Partial<Record<Setting, Choice>>
export interface Configuration extends SessionKey {
  change?: { setting: Setting; value: string }
}

export interface Prompt extends SessionKey {
  text: string
}

export type SessionUpdate =
  | { type: 'settings'; settings: Settings }
  | { type: 'closed' }
  | { type: 'text'; text: string }
  | { type: 'tool'; id: string; title?: string; status?: string }
  | { type: 'status'; text: string }
  | { type: 'error'; text: string }

export interface Nimbus {
  workspace(): Promise<Workspace>
  openProject(): Promise<Project | null>
  revealProject(path: string): Promise<void>
  pickFiles(project: string): Promise<string[]>
  configure(request: Configuration): Promise<Settings>
  prompt(request: Prompt): Promise<void>
  cancel(id: string): Promise<void>
  closeSession(id: string): Promise<void>
  onUpdate(callback: (id: string, update: SessionUpdate) => void): () => void
}
