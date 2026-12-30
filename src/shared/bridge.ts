import type {
  ElicitationContentValue, PermissionOption, PlanUpdateContent, ToolCallUpdate, ToolCallStatus, UsageUpdate
} from '@agentclientprotocol/sdk/unstable'
import type { Form } from './forms'

export const agentIds = ['codex', 'claude', 'antigravity'] as const
export type AgentId = (typeof agentIds)[number]
export type AccountState = 'signed-in' | 'subscription' | 'api-key' | 'cloud' | 'setup' | 'unknown' | 'not-required' | 'failed'
export type AccountAction = 'check' | 'login'
export interface CliValidation {
  issue?: 'outdated' | 'unverified' | 'failed' | 'timeout' | 'no-acp' | 'adapter-failed'
  version?: string
  minimum?: string
}

export type LauncherIssue = 'invalid-override' | 'missing-node' | 'missing-adapter' | 'missing-cli'
export type LauncherInfo =
  | { source: 'installed' | 'bundled'; validation?: CliValidation }
  | { source: null; reason: LauncherIssue }
export interface LimitWindow {
  label: string
  // Percentage from 0 to 100.
  left: number
  resetsAt?: number
}
// Models that share limits.
export interface LimitPool {
  name?: string
  models: string[]
  windows: LimitWindow[]
}
export type Limits =
  | { state: 'ready'; pools: LimitPool[]; credits?: number }
  | { state: 'setup' | 'outdated' | 'unsupported' | 'failed' }

export interface AgentSetup {
  launchers: Record<AgentId, LauncherInfo>
  claudeTerminal: boolean
}

export interface AgentSetupUpdate {
  setup?: AgentSetup
  checking: boolean
}

// The copy bundled with an adapter isn't the user's own CLI, so it doesn't count.
// A broken setup does, so the composer can still say what's wrong with it.
export function agentInstalled(launcher: LauncherInfo) {
  return launcher.source ? launcher.source === 'installed' : launcher.reason !== 'missing-cli'
}

// An inconclusive version check should not lock a user out of a working CLI.
export function chatAvailable(launcher: LauncherInfo) {
  if (launcher.source !== 'installed') return false
  const issue = launcher.validation?.issue
  return issue !== 'outdated' && issue !== 'no-acp' && issue !== 'adapter-failed'
}

export const agents = {
  codex: {
    name: 'Codex', command: 'codex login',
    authHelp: 'Sign in to Codex in Settings → Agents or run “codex login” in a terminal.',
    docs: 'https://learn.chatgpt.com/docs/auth'
  },
  claude: {
    name: 'Claude Agent', command: 'claude auth login',
    authHelp: 'Sign in to Claude in Settings → Agents or run “claude auth login” in a terminal.',
    docs: 'https://code.claude.com/docs/en/authentication'
  },
  antigravity: {
    name: 'Antigravity', command: 'agy login',
    authHelp: 'Sign in to Google in Settings → Agents or run “agy login” in a terminal.',
    docs: 'https://antigravity.google/docs/ide/extensions/acp/'
  }
} satisfies Record<AgentId, { name: string; command: string; authHelp: string; docs: string }>

export interface Project {
  name: string
  path: string
}

// Interface size as a percentage of the default.
export const scales = [90, 100, 110, 125] as const
export type Scale = (typeof scales)[number]

export const links = {
  guide: 'https://github.com/kilwizac/nimbus/blob/main/docs/guide.md',
  security: 'https://github.com/kilwizac/nimbus/blob/main/SECURITY.md',
  issues: 'https://github.com/kilwizac/nimbus/issues/new/choose',
  releases: 'https://github.com/kilwizac/nimbus/releases'
}
export type Link = keyof typeof links

export type UpdateStatus =
  | { state: 'unsupported' | 'checking' | 'current' | 'failed' }
  | { state: 'downloading' | 'ready'; version: string }

export interface Workspace extends AgentSetup {
  projects: Project[]
  platform: string
  version: string
  scale: Scale
  checkingClis?: boolean
  update?: UpdateStatus
}

export interface Alert {
  id: string
  title: string
  body: string
}

export interface TerminalSize {
  cols: number
  rows: number
}

export type ContextMode = 'relay' | 'cold-read' | 'full'
export type HandoffMode = 'capsule' | 'fork' | 'cold-read'

export interface GitSnapshot {
  isRepo: boolean
  branch?: string
  changedFiles: string[]
  diffStat: string
  diffExcerpt: string
}

export interface NegativeSpaceItem {
  id: string
  kind: 'rejected-review' | 'failed-tool' | 'error' | 'stopped'
  summary: string
}

export interface HandoffDecision {
  id: string
  summary: string
}

export interface HandoffCapsule {
  sourceThreadId: string
  sourceTitle: string
  sourceAgents: AgentId[]
  project: string
  turnCount: number
  objective: string
  git: GitSnapshot
  decisions: HandoffDecision[]
  negativeSpace: NegativeSpaceItem[]
  touchedFiles: string[]
  canNativeFork: boolean
  fromMessageId?: string
}

export interface HandoffPrepareRequest {
  threadId: string
  project: string
  sourceSessionIds: string[]
  sourceTitle: string
  sourceAgents: AgentId[]
  targetAgent?: AgentId
  fromMessageId?: string
  fallbackMessages?: {
    id: string
    type: 'user' | 'text' | 'error' | 'status' | 'tool' | 'plan'
    agent?: AgentId
    text: string
    toolStatus?: string
    locations?: string[]
  }[]
}

export interface PromptContextPayload {
  mode: ContextMode
  summary?: string
  git?: GitSnapshot
  decisions?: string[]
  negativeSpace?: string[]
  transcript?: { role: 'user' | 'assistant'; agent?: AgentId; text: string }[]
  attachedThreads?: { title: string; agents: AgentId[]; summary: string; touchedFiles: string[] }[]
  readOnly?: boolean
}

export interface SessionKey {
  id: string
  agent: AgentId
  project: string
  threadId?: string
  readOnly?: boolean
}

export interface Choice {
  current: string
  options: { value: string; name: string; description?: string }[]
}

export type Setting = 'model' | 'thought_level' | 'mode'
export type Settings = Partial<Record<Setting, Choice>>
export interface Configuration extends SessionKey {
  change?: { setting: Setting; value: string }
}

export const imageTypes = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const
export type ImageType = (typeof imageTypes)[number]
export const maxAttachments = 20
export const maxAttachmentText = 100_000

export type Attachment =
  // Image data is base64.
  | { id: string; kind: 'image'; name: string; mimeType: ImageType; data: string }
  | { id: string; kind: 'text' | 'diff' | 'output' | 'link' | 'comments'; name: string; text: string; url?: string }

export interface Prompt extends SessionKey {
  text: string
  context?: PromptContextPayload
  attachments?: Attachment[]
}

export interface Steer {
  id: string
  text: string
  attachments?: Attachment[]
}

export interface LinkedPage {
  name: string
  url?: string
  body: string
  html: boolean
}

export interface ForkSessionRequest {
  sourceSessionId: string
  newSessionId: string
  agent: AgentId
  project: string
  threadId?: string
}

// A position in an agent's own history. It stays valid after the session that announced it ends.
export interface Cursor {
  session: string
  id: string
}

// Replaces a session with one that ends just before an edited message.
export interface RewindRequest extends SessionKey {
  newSessionId: string
  cursor?: Cursor
}

export interface ForkSessionResult {
  forked: boolean
  settings?: Settings
  reason?: string
}

export interface ReviewAuditRequest {
  sessionId: string
  requestId: string
  reviewerAgent: AgentId
  project: string
  tool: Tool
}

export interface ReviewAuditResult {
  agent: AgentId
  verdict: 'safe' | 'caution' | 'risky'
  summary: string
}

export interface WorktreeInfo {
  path: string
  branch: string
  parentProject: string
  // The commit it started from, and the files as they were last applied to the project.
  base?: string
  applied?: string
}

export interface WorktreeDiffResult {
  changedFiles: string[]
  diffStat: string
  patch: string
}

// The part of a file that both sides changed. Everything around it is text they agree on.
export type ConflictPart = string | { project: string; worktree: string }
export interface Conflict {
  path: string
  project: 'changed' | 'deleted'
  worktree: 'changed' | 'deleted'
  // Missing when one whole version has to be chosen.
  parts?: ConflictPart[]
}

export interface Resolution {
  // Which files the choices were made for.
  version: string
  // One text for each conflict in a file, or the side to take all of it from.
  files: Record<string, 'project' | 'worktree' | string[]>
}

export interface ApplyResult {
  applied: boolean
  message: string
  conflicts?: Conflict[]
  version?: string
}

export interface Hunk {
  // Depends only on what changed, not on where it is.
  id: string
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  heading: string
  // Each starts with a space, +, − or \, as in a patch.
  lines: string[]
}

export interface FileChange {
  id: string
  path: string
  oldPath?: string
  status: 'added' | 'deleted' | 'modified' | 'renamed'
  added: number
  removed: number
  hunks: Hunk[]
  binary?: boolean
  // Too long to show.
  large?: boolean
}

export interface TurnInfo {
  id: string
  project: string
  label: string
  agent: AgentId
  at: number
  files: number
  added: number
  removed: number
  // Another thread worked in the same folder at the time.
  shared?: boolean
  undone?: boolean
}

export interface ChangeRequest {
  threadId: string
  project: string
  // Everything in the thread when there's no turn.
  turn?: string
}

// The two versions a diff is between.
export interface Versions {
  from: string
  to: string
}

export type Changes =
  // The folder isn't in a Git repository.
  | { state: 'none' }
  | Versions & { state: 'ready'; files: FileChange[]; skipped: string[]; turns: TurnInfo[] }

export type FileRequest = Omit<ChangeRequest, 'turn'> & Versions & { path: string; oldPath?: string }
export type RejectRequest = Omit<ChangeRequest, 'turn'> & Versions & { path: string; hunk?: string }
export type ChangeReviewRequest = Omit<ChangeRequest, 'turn'> & Versions & { id: string; reviewer: AgentId }

export const severities = ['high', 'medium', 'low'] as const
export interface Finding {
  id: string
  path: string
  side: 'old' | 'new'
  line?: number
  severity: (typeof severities)[number]
  title: string
  detail: string
}

export interface ChangeReview {
  agent: AgentId
  summary: string
  findings: Finding[]
}

export interface Command {
  name: string
  description: string
  hint?: string
}

export type Tool = Omit<ToolCallUpdate, 'status'> & { status?: ToolCallStatus | 'cancelled'; exitCode?: number }
export type Usage = Pick<UsageUpdate, 'size' | 'used' | 'cost'>
export type Review =
  | { kind: 'permission'; tool: Tool; options: PermissionOption[]; missingEdit: boolean }
  | { kind: 'form'; message: string; form: Form }
export type Answer = { optionId: string } | { answers: Record<string, ElicitationContentValue> } | null

export type PromptOutcome = 'completed' | 'stopped' | 'incomplete' | 'failed' | 'unsent'

export type SessionUpdate =
  | { type: 'settings'; settings: Settings }
  | { type: 'steerable' }
  | { type: 'title'; title: string }
  | { type: 'user'; text: string; messageId?: string; cursor?: Cursor }
  // Where the conversation can branch: right after this message or tool call.
  | { type: 'cursor'; cursor: Cursor; messageId?: string; toolCallId?: string }
  | { type: 'closed' }
  | { type: 'review'; id: string; review: Review; refreshed?: boolean }
  | { type: 'dismiss'; id: string }
  | { type: 'text' | 'thought'; text: string; messageId?: string }
  | { type: 'tool'; tool: Tool }
  | { type: 'output'; toolCallId: string; text: string; replace: boolean }
  | { type: 'plan'; plan: PlanUpdateContent }
  | { type: 'removePlan'; planId: string }
  | { type: 'usage'; usage: Usage }
  | { type: 'commands'; commands: Command[] }
  | { type: 'status'; text: string }
  | { type: 'error'; text: string }
  // The files a turn changed, once it's over.
  | { type: 'changes'; turn: TurnInfo }

export interface HomeDraft {
  text: string
  attachments?: Attachment[]
  agent: AgentId
  project?: string
}

export interface SavedHistory {
  // Written by the renderer, which also knows how to read them.
  threads: unknown[]
  // Sessions their agent can pick up again.
  resumable: string[]
  draft?: HomeDraft
  // Files that couldn't be read. They're left where they are.
  unreadable: number
}

export interface SavedThread {
  id: string
  sessionIds: string[]
  data: string
}

// A conversation in an agent's own history.
export interface PastSession {
  id: string
  title: string
  project: Project
  updatedAt?: number
  // The Nimbus session that already has it.
  openAs?: string
}

export type PastSessions =
  | { state: 'ready'; sessions: PastSession[] }
  | { state: 'setup' | 'unsupported' | 'failed' }

export interface ImportedSession {
  project: Project
  title: string
  settings: Settings
  updates: SessionUpdate[]
}

export interface Nimbus {
  workspace(): Promise<Workspace>
  loadHistory(): Promise<SavedHistory>
  saveThread(thread: SavedThread): Promise<void>
  deleteThread(id: string): Promise<void>
  saveDraft(draft: HomeDraft): Promise<void>
  // Blocks until everything is on disk. Only for when the window is going away.
  flushHistory(threads: SavedThread[], draft: HomeDraft): void
  pastSessions(agent: AgentId): Promise<PastSessions>
  importSession(request: { id: string; agent: AgentId; past: string }): Promise<ImportedSession | null>
  exportTranscript(name: string, text: string): Promise<boolean>
  checkClis(): Promise<AgentSetup>
  cancelCliCheck(): Promise<void>
  onAgentSetup(callback: (update: AgentSetupUpdate) => void): () => void
  account(agent: AgentId, action: AccountAction): Promise<AccountState>
  cancelAccount(agent: AgentId): Promise<void>
  limits(agent: AgentId): Promise<Limits>
  onLimits(callback: (agent: AgentId, limits: Limits) => void): () => void
  setClaudeLimits(on: boolean): Promise<void>
  agentDocs(agent: AgentId | 'claude-terminal'): Promise<void>
  openLink(link: Link): Promise<void>
  setScale(scale: Scale): Promise<void>
  checkForUpdate(): Promise<void>
  installUpdate(): Promise<void>
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void
  notify(alert: Alert): Promise<void>
  dismissNotification(id: string): Promise<void>
  setBadge(count: number): Promise<void>
  onOpenSession(callback: (id: string) => void): () => void
  openClaudeTerminal(request: TerminalSize & { id: string; project: string }): Promise<void>
  writeClaudeTerminal(id: string, data: string): Promise<void>
  resizeClaudeTerminal(id: string, size: TerminalSize): Promise<void>
  onClaudeTerminal(id: string, callback: (data: string | null) => void): () => void
  openProject(): Promise<Project | null>
  useProject(path: string): Promise<void>
  forgetProject(path: string): Promise<string[]>
  revealProject(path: string): Promise<void>
  pickFiles(project: string): Promise<string[]>
  // Folders end with a slash.
  searchFiles(project: string, query: string): Promise<string[]>
  readDiff(project: string): Promise<string>
  readLink(project: string, link: string): Promise<LinkedPage>
  preload(request: SessionKey): Promise<Settings | null>
  configure(request: Configuration): Promise<Settings>
  prompt(request: Prompt): Promise<PromptOutcome | void>
  // False when there was no running turn left to add to.
  steer(request: Steer): Promise<boolean>
  answer(id: string, requestId: string, answer: Answer): Promise<void>
  cancel(id: string): Promise<void>
  parkSession(id: string): Promise<boolean>
  closeSession(id: string): Promise<void>
  prepareHandoff(request: HandoffPrepareRequest): Promise<HandoffCapsule>
  forkSession(request: ForkSessionRequest): Promise<ForkSessionResult>
  rewindSession(request: RewindRequest): Promise<ForkSessionResult>
  renameSession(id: string, title: string): Promise<void>
  auditReview(request: ReviewAuditRequest): Promise<ReviewAuditResult>
  copyText(text: string): Promise<void>
  createWorktree(project: string, label: string): Promise<WorktreeInfo>
  diffWorktree(worktreePath: string): Promise<WorktreeDiffResult>
  applyWorktree(worktreePath: string, resolution?: Resolution): Promise<ApplyResult>
  discardWorktree(worktreePath: string): Promise<void>
  changes(request: ChangeRequest): Promise<Changes>
  changedFile(request: FileRequest): Promise<{ old: string; new: string }>
  // Undoes a turn or a rejection, or puts it back.
  toggleTurn(threadId: string, id: string): Promise<TurnInfo>
  // Returns an ID that toggleTurn undoes it with.
  rejectChange(request: RejectRequest): Promise<string>
  reviewChanges(request: ChangeReviewRequest): Promise<ChangeReview>
  cancelReview(id: string): Promise<void>
  onUpdate(callback: (id: string, update: SessionUpdate) => void): () => void
}
