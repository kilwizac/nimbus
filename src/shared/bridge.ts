export const agentIds = ['codex', 'claude', 'antigravity'] as const
export type AgentId = (typeof agentIds)[number]
export type AccountState = 'signed-in' | 'api-key' | 'cloud' | 'setup' | 'unknown' | 'not-required' | 'failed'
export type AccountAction = 'check' | 'login'
export type Launchers = Record<AgentId, 'installed' | 'bundled' | null>

export const agents = {
  codex: {
    name: 'Codex', command: 'codex login',
    authHelp: 'Sign in to Codex in Agents or run “codex login” in a terminal.',
    docs: 'https://learn.chatgpt.com/docs/auth'
  },
  claude: {
    name: 'Claude Agent', command: 'claude auth login --console',
    authHelp: 'Claude Agent chat requires an API key or cloud provider. For a subscription, open the Claude Code terminal from Agents.',
    docs: 'https://code.claude.com/docs/en/agent-sdk/quickstart'
  },
  antigravity: {
    name: 'Antigravity', command: 'agy login',
    authHelp: 'Sign in to Google in Agents or run “agy login” in a terminal.',
    docs: 'https://antigravity.google/docs/ide/extensions/acp/'
  }
} satisfies Record<AgentId, { name: string; command: string; authHelp: string; docs: string }>

export interface Project {
  name: string
  path: string
}

export interface Workspace {
  projects: Project[]
  launchers: Launchers
  claudeTerminal: boolean
  platform: string
}

export interface TerminalSize {
  cols: number
  rows: number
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
  account(agent: AgentId, action: AccountAction): Promise<AccountState>
  cancelAccount(agent: AgentId): Promise<void>
  agentDocs(agent: AgentId | 'claude-terminal'): Promise<void>
  openClaudeTerminal(request: TerminalSize & { id: string; project: string }): Promise<void>
  writeClaudeTerminal(id: string, data: string): Promise<void>
  resizeClaudeTerminal(id: string, size: TerminalSize): Promise<void>
  onClaudeTerminal(id: string, callback: (data: string | null) => void): () => void
  openProject(): Promise<Project | null>
  revealProject(path: string): Promise<void>
  pickFiles(project: string): Promise<string[]>
  configure(request: Configuration): Promise<Settings>
  prompt(request: Prompt): Promise<void>
  cancel(id: string): Promise<void>
  closeSession(id: string): Promise<void>
  onUpdate(callback: (id: string, update: SessionUpdate) => void): () => void
}
