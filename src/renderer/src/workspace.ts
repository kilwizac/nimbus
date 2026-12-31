import type { PlanUpdateContent } from '@agentclientprotocol/sdk/unstable'
import {
  agents,
  type AgentId,
  type Attachment,
  type Command,
  type ContextMode,
  type Cursor,
  type HandoffCapsule,
  type HandoffMode,
  type HandoffReturnPayload,
  type HandoffSuggestion,
  type IssueRef,
  type Project,
  type PromptContextPayload,
  type PromptOutcome,
  type Review,
  type ReviewSource,
  type SessionUpdate,
  type Settings,
  type SubagentRun,
  type SubagentUpdate,
  type Tool,
  type TurnInfo,
  type Usage,
  type WorktreeInfo
} from '../../shared/bridge'
import type { CodeReview, LineComment } from './changes'

export { agents }

export interface ParticipantSession {
  sessionId: string
  agent: AgentId
  role: 'driver' | 'cold-read'
  settings?: Settings
  commands?: Command[]
  usage?: Usage
  steerable?: boolean
  configuring?: boolean
  preloading?: boolean
  busy: boolean
  stopping?: boolean
  closed: boolean
  outcome?: PromptOutcome
  lastSeenTurnIndex: number
}

export interface ThreadHandoffMeta {
  parentThreadId: string
  parentTitle: string
  parentAgents: AgentId[]
  mode: HandoffMode
  fromMessageId?: string
  fromMessageExcerpt?: string
  returnedAt?: number
  returnSummary?: string
  origin?: 'handoff' | 'fanout' | 'promoted-subagent'
}

export interface AttachedThreadRef {
  threadId: string
  title: string
  agents: AgentId[]
  summary: string
  touchedFiles: string[]
}

export interface RejectedReview {
  id: string
  agent: AgentId
  summary: string
  at: number
  turnIndex: number
}

export interface Message {
  id: string
  type: 'user' | 'text' | 'thought' | 'error' | 'status' | 'tool' | 'plan' | 'divider' | 'changes' | 'subagent'
  text: string
  attachments?: Attachment[]
  // Sent into a turn that was already running.
  steered?: boolean
  agent?: AgentId
  sessionId?: string
  messageId?: string
  expanded?: boolean
  // When it was added, or when its tool call started or finished.
  since?: number
  tool?: Tool
  output?: string
  plan?: PlanUpdateContent
  turn?: TurnInfo
  contextMode?: ContextMode
  contextDetail?: string
  promoted?: boolean
  // Anchors a managed subagent or links a native subagent tool call to its SubagentView.
  subagentId?: string
  // Target thread for a clickable handoff or return divider.
  linkedThreadId?: string
  // Where the agent can branch: just before this message, and right after it.
  cursor?: Cursor
  cursorAfter?: Cursor
}

export interface SubagentView extends SubagentRun {
  messages: Message[]
  expanded?: boolean
  steerable?: boolean
}

export interface TaggedReview {
  type: 'review'
  id: string
  review: Review
  refreshed?: boolean
  source?: ReviewSource
  agent?: AgentId
  sessionId?: string
  subagentId?: string
  subagentTitle?: string
  project?: string
}

export interface QueuedMessage {
  id: string
  text: string
  attachments?: Attachment[]
  steering?: boolean
  handoffReturn?: HandoffReturnPayload
}

export interface Draft {
  id: string
  agent: AgentId
  draft: string
  attachments?: Attachment[]
  steerable?: boolean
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
  reviews?: TaggedReview[]
  busy: boolean
  stopping?: boolean
  closed: boolean
  archived?: boolean
  archivedAt?: number
  outcome?: PromptOutcome
  attention?: ThreadAttention
  sessions?: Partial<Record<AgentId, ParticipantSession>>
  participants?: AgentId[]
  pendingContextMode?: ContextMode
  // What a hand-off prepared for the first message.
  pendingContext?: PromptContextPayload
  // A child-thread return staged for the next message without bypassing context bridging.
  pendingReturn?: HandoffReturnPayload
  handoff?: ThreadHandoffMeta
  // The copy of the project it works in, if it has one of its own.
  worktree?: WorktreeInfo
  // What it was started from.
  issue?: IssueRef
  attachedThreads?: AttachedThreadRef[]
  // Messages to send once the current turn finishes.
  queue?: QueuedMessage[]
  queuePaused?: boolean
  terminalBanner?: string
  createdAt?: number
  // Who named it. Nimbus's own guess gives way to the agent's title, and neither replaces the person's.
  titled?: 'agent' | 'user'
  pinned?: boolean
  tags?: string[]
  // Written on lines of the diff, and sent with the next message.
  comments?: LineComment[]
  // Parts of the diff that need no more attention.
  accepted?: string[]
  // What another agent found in the changes.
  codeReview?: CodeReview
  // Managed and native subagents spawned inside this thread.
  subagents?: SubagentView[]
  // Declined reviews persisted so negative space survives restarts.
  rejectedReviews?: RejectedReview[]
  // Agent-proposed handoffs waiting for user confirmation (transient).
  handoffSuggestions?: HandoffSuggestion[]
}

// What an agent joining a thread sees along with your next message.
export const contextModes: Record<ContextMode, { label: string; about: string; readOnly?: boolean }> = {
  relay: { label: 'Summary', about: 'The goal, the plan, code changes and what went wrong.' },
  'cold-read': { label: 'Changes only', about: 'Code changes and what went wrong. Good for an unbiased review.', readOnly: true },
  full: { label: 'Recent messages', about: 'The last 24 messages, code changes and what went wrong.' }
}

export type ThreadNavigation =
  | { mode: 'peek'; thread?: Thread }
  | { mode: 'cycle'; thread: Thread }

export function hasContent({ draft, attachments, comments }: Pick<Thread, 'draft' | 'attachments' | 'comments'>) {
  return !!draft.trim() || !!attachments?.length || !!comments?.length
}

// A message in words, for anything that can't show its attachments. A long paste is part of what the person wrote.
export function messageText({ text, attachments = [] }: Pick<Message, 'text' | 'attachments'>) {
  return [text, ...attachments.map(item => item.kind === 'text' ? item.text : `[Attached: ${item.name}]`)].filter(Boolean).join('\n\n')
}

export function turnCount(thread: Thread) {
  let count = 0
  for (const m of thread.messages) {
    if (m.type === 'user' && !m.steered) count++
  }
  return count
}

function anySessionBusy(thread: Thread) {
  if (thread.busy) return true
  if (!thread.sessions) return false
  for (const session of Object.values(thread.sessions)) {
    if (session?.busy) return true
  }
  return false
}

function anySessionStopping(thread: Thread) {
  if (thread.stopping) return true
  if (!thread.sessions) return false
  for (const session of Object.values(thread.sessions)) {
    if (session?.stopping) return true
  }
  return false
}

function allSessionsClosed(thread: Thread) {
  if (!thread.sessions) return thread.closed
  const list = Object.values(thread.sessions).filter((s): s is ParticipantSession => !!s)
  if (!list.length) return thread.closed
  return list.every(s => s.closed)
}

export function ensureSessions(thread: Thread): Partial<Record<AgentId, ParticipantSession>> {
  if (!thread.sessions) thread.sessions = {}
  const existing = Object.values(thread.sessions).filter((s): s is ParticipantSession => !!s)
  if (!thread.sessions[thread.agent]) {
    const hasPrimaryId = existing.some(s => s.sessionId === thread.id)
    const isInitial = existing.length === 0 && !hasPrimaryId
    thread.sessions[thread.agent] = {
      sessionId: hasPrimaryId ? crypto.randomUUID() : thread.id,
      agent: thread.agent,
      role: 'driver',
      settings: isInitial ? thread.settings : undefined,
      commands: isInitial ? thread.commands : undefined,
      usage: isInitial ? thread.usage : undefined,
      steerable: isInitial ? thread.steerable : undefined,
      configuring: isInitial ? thread.configuring : undefined,
      preloading: isInitial ? thread.preloading : undefined,
      busy: isInitial ? thread.busy : false,
      stopping: isInitial ? thread.stopping : undefined,
      closed: isInitial ? thread.closed : false,
      outcome: isInitial ? thread.outcome : undefined,
      lastSeenTurnIndex: isInitial ? turnCount(thread) : 0
    }
  }
  if (!thread.participants) {
    thread.participants = Object.keys(thread.sessions) as AgentId[]
  } else if (!thread.participants.includes(thread.agent)) {
    thread.participants.push(thread.agent)
  }
  return thread.sessions
}

export function activeSession(thread: Thread): ParticipantSession {
  const sessions = ensureSessions(thread)
  return sessions[thread.agent]!
}

export function threadSessionIds(thread: Thread): string[] {
  const ids = new Set<string>([thread.id])
  if (thread.sessions) {
    for (const session of Object.values(thread.sessions)) {
      if (session?.sessionId) ids.add(session.sessionId)
    }
  }
  for (const subagent of thread.subagents ?? []) {
    if (subagent.origin !== 'native' && subagent.id) ids.add(subagent.id)
  }
  return [...ids]
}

export function parentThreadOf(threads: Thread[], thread: Thread): Thread | undefined {
  const parentId = thread.handoff?.parentThreadId
  return parentId ? threads.find(t => t.id === parentId) : undefined
}

export function childThreadsOf(threads: Thread[], thread: Thread): Thread[] {
  return threads.filter(t => t.handoff?.parentThreadId === thread.id)
}

export function isSubagentActive(subagent: Pick<SubagentRun, 'status'>): boolean {
  return subagent.status === 'starting' || subagent.status === 'running' || subagent.status === 'waiting'
}

export function activeSubagents(thread: Thread): SubagentView[] {
  return (thread.subagents ?? []).filter(isSubagentActive)
}

export function findSubagent(thread: Thread, id: string): SubagentView | undefined {
  return thread.subagents?.find(s => s.id === id || s.nativeSessionId === id || s.parentToolCallId === id)
}

export function toolSessionId(tool?: Tool): string | undefined {
  for (const item of tool?.content ?? []) {
    if (item.type === 'session' && item.sessionId) return item.sessionId
  }
  return undefined
}

const maxRejectedReviews = 50

export function recordRejectedReview(
  thread: Thread,
  entry: Omit<RejectedReview, 'at' | 'turnIndex'> & { at?: number; turnIndex?: number }
) {
  const item: RejectedReview = {
    id: entry.id,
    agent: entry.agent,
    summary: entry.summary,
    at: entry.at ?? Date.now(),
    turnIndex: entry.turnIndex ?? turnCount(thread)
  }
  const existing = (thread.rejectedReviews ?? []).filter(r => r.id !== item.id)
  thread.rejectedReviews = [...existing, item].slice(-maxRejectedReviews)
}

export function findThreadBySession(
  threads: Thread[],
  sessionId: string
): { thread: Thread; agent: AgentId; sessionId: string } | undefined {
  for (const thread of threads) {
    if (thread.sessions) {
      for (const [agent, session] of Object.entries(thread.sessions)) {
        if (session?.sessionId === sessionId) {
          return { thread, agent: agent as AgentId, sessionId }
        }
      }
    }
  }
  for (const thread of threads) {
    // A thread's first session shares its ID until an edit replaces that session.
    if (thread.id === sessionId && !thread.sessions) {
      return { thread, agent: thread.agent, sessionId: thread.id }
    }
  }
  return undefined
}

export function needsContextBridge(thread: Thread, targetAgent: AgentId): boolean {
  if (thread.terminal) return false
  const turns = turnCount(thread)
  if (turns === 0) return false
  const session = thread.sessions?.[targetAgent]
  if (!session) return thread.agent !== targetAgent
  return session.lastSeenTurnIndex < turns
}

export function nextContextMode(thread: Thread): ContextMode {
  return thread.pendingContextMode ?? (thread.sessions?.[thread.agent]?.role === 'cold-read' ? 'cold-read' : 'relay')
}

export function threadParticipants(thread: Thread): AgentId[] {
  const seen = new Set<AgentId>()
  for (const agent of thread.participants ?? []) seen.add(agent)
  for (const agent of Object.keys(thread.sessions ?? {}) as AgentId[]) seen.add(agent)
  for (const message of thread.messages) {
    if (message.type !== 'divider' && message.type !== 'subagent' && message.agent) seen.add(message.agent)
  }
  if (!seen.size) seen.add(thread.agent)
  return [...seen]
}

function collectToolPaths(tool: Tool | undefined, target: Set<string>, limit: number) {
  if (!tool || target.size >= limit) return
  for (const loc of tool.locations ?? []) {
    if (loc.path) target.add(loc.path)
    if (target.size >= limit) return
  }
  for (const item of tool.content ?? []) {
    if (item.type === 'diff' && item.path) target.add(item.path)
    if (target.size >= limit) return
  }
}

export function collectTouchedFiles(thread: Thread, limit = 60): string[] {
  const files = new Set<string>()
  for (const message of thread.messages) {
    collectToolPaths(message.tool, files, limit)
    if (files.size >= limit) break
  }
  if (files.size < limit) {
    for (const subagent of thread.subagents ?? []) {
      for (const file of subagent.touchedFiles ?? []) {
        if (file) files.add(file)
        if (files.size >= limit) break
      }
      if (files.size >= limit) break
      for (const message of subagent.messages) {
        collectToolPaths(message.tool, files, limit)
        if (files.size >= limit) break
      }
      if (files.size >= limit) break
    }
  }
  return [...files].slice(0, limit)
}

export function summarizeThreadForAttachment(thread: Thread): AttachedThreadRef {
  if (thread.terminal) {
    return {
      threadId: thread.id,
      title: thread.title,
      agents: threadParticipants(thread),
      summary: 'Claude Code terminal session.',
      touchedFiles: []
    }
  }
  const firstPrompt = thread.messages.find(m => m.type === 'user')
  const firstUser = firstPrompt && messageText(firstPrompt).trim()
  const lastReply = thread.messages.findLast(m => m.type === 'text' && m.text.trim())?.text.trim()
  const parts: string[] = []
  if (firstUser) parts.push(`Goal: ${firstUser.slice(0, 180)}`)
  if (lastReply) parts.push(`Latest: ${lastReply.slice(0, 260)}`)
  return {
    threadId: thread.id,
    title: thread.title,
    agents: threadParticipants(thread),
    summary: parts.join('\n') || thread.title,
    touchedFiles: collectTouchedFiles(thread, 20)
  }
}

export function formatCapsuleMarkdown(
  capsule: HandoffCapsule,
  selectedDecisions: string[],
  selectedNegativeSpace: string[],
  includeGit: boolean,
  options?: { includeReplies?: boolean }
): string {
  const sourceLabel = capsule.sourceAgents.map(id => agents[id].name).join(' → ')
  const lines: string[] = [
    `# Handoff: ${capsule.sourceTitle}`,
    '',
    `- **From:** ${sourceLabel || 'Previous session'} (${capsule.turnCount} turn${capsule.turnCount === 1 ? '' : 's'})`,
    `- **Project:** ${capsule.project}`
  ]
  if (capsule.objective.trim()) {
    lines.push('', '## Objective', capsule.objective.trim())
  }
  if (options?.includeReplies !== false && capsule.recentReplies?.length) {
    lines.push('', '## Recent findings')
    for (const reply of capsule.recentReplies) {
      const text = reply.text.trim()
      if (!text) continue
      lines.push('', `### ${agents[reply.agent].name}`, text)
    }
  }
  const decisions = capsule.decisions.filter(item => selectedDecisions.includes(item.id))
  if (decisions.length) {
    lines.push('', '## Decisions & plan')
    for (const { summary } of decisions) lines.push(`- ${summary}`)
  }
  const negativeSpace = capsule.negativeSpace.filter(item => selectedNegativeSpace.includes(item.id))
  if (negativeSpace.length) {
    lines.push('', '## Negative space (avoid / failed)')
    for (const { summary } of negativeSpace) lines.push(`- ${summary}`)
  }
  // Keep touched files ahead of long diff excerpts so truncation never drops them.
  if (capsule.touchedFiles.length) {
    lines.push('', '## Touched files')
    for (const file of capsule.touchedFiles) lines.push(`- \`${file}\``)
  }
  const checkpoint = capsule.checkpoint
  if (includeGit && (capsule.git.isRepo || checkpoint)) {
    lines.push('', '## Workspace state')
    if (capsule.git.branch) lines.push(`- **Branch:** \`${capsule.git.branch}\``)
    if (checkpoint) {
      lines.push(`- **Thread changes:** ${checkpoint.files} ${checkpoint.files === 1 ? 'file' : 'files'} (+${checkpoint.added} −${checkpoint.removed})`)
      if (checkpoint.undoneFiles?.length) {
        lines.push(`- **Undone or rejected files:** ${checkpoint.undoneFiles.join(', ')}`)
      }
    }
    const changedFiles = capsule.git.changedFiles.length ? capsule.git.changedFiles : checkpoint?.changedFiles ?? []
    if (changedFiles.length) {
      lines.push(`- **Changed files (${changedFiles.length}):** ${changedFiles.join(', ')}`)
    } else if (capsule.git.isRepo) {
      lines.push('- **Working tree:** clean')
    }
    const diffStat = checkpoint?.diffStat.trim() || capsule.git.diffStat.trim()
    if (diffStat) {
      lines.push('', '```', diffStat, '```')
    }
    const diffExcerpt = checkpoint?.diffExcerpt.trim() || capsule.git.diffExcerpt.trim()
    if (diffExcerpt) {
      lines.push('', '```diff', diffExcerpt, '```')
    }
  }
  return lines.join('\n')
}

export function formatReturnMarkdown(payload: HandoffReturnPayload): string {
  const from = payload.childAgents.map(id => agents[id].name).join(' → ')
  const lines: string[] = [
    `# Return from: ${payload.childTitle}`,
    '',
    `- **Agents:** ${from || 'Child session'}`
  ]
  if (payload.outcome) lines.push(`- **Outcome:** ${payload.outcome}`)
  if (payload.worktreeBranch) {
    lines.push(`- **Worktree branch:** \`${payload.worktreeBranch}\`${payload.appliedToProject ? ' (applied to project)' : ''}`)
  }
  if (payload.touchedFiles.length) {
    lines.push('', '## Touched files', ...payload.touchedFiles.map(file => `- \`${file}\``))
  }
  if (payload.summary.trim()) {
    lines.push('', '## Summary', payload.summary.trim())
  }
  if (payload.git?.isRepo && payload.git.diffStat.trim()) {
    lines.push('', '## Diff summary', '```', payload.git.diffStat.trim(), '```')
  }
  return lines.join('\n')
}

export function seedReturnSummary(thread: Thread, capsule?: HandoffCapsule): string {
  const parts: string[] = []
  const replies = capsule?.recentReplies?.length
    ? capsule.recentReplies
    : thread.messages
        .filter(m => m.type === 'text' && m.text.trim())
        .slice(-2)
        .map(m => ({ id: m.id, agent: m.agent ?? thread.agent, text: m.text.trim() }))
  if (replies.length) {
    parts.push(replies.at(-1)!.text.slice(0, 3_000))
  }
  const files = capsule?.touchedFiles?.length ? capsule.touchedFiles : collectTouchedFiles(thread)
  if (files.length) {
    parts.push('Touched files:\n' + files.slice(0, 20).map(file => `- ${file}`).join('\n'))
  }
  if (capsule?.negativeSpace.length) {
    parts.push('Issues encountered:\n' + capsule.negativeSpace.slice(0, 5).map(item => `- ${item.summary}`).join('\n'))
  }
  return parts.join('\n\n') || thread.title
}

export function anyRunning(thread: Thread) {
  return anySessionBusy(thread) || activeSubagents(thread).length > 0 || !!thread.codeReview?.running
}

export function threadState(thread: Thread): ThreadState {
  if (thread.reviews?.length || activeSubagents(thread).some(s => s.status === 'waiting')) return 'waiting'
  if (anySessionStopping(thread)) return 'stopping'
  if (anyRunning(thread)) return 'working'
  if (thread.attention === 'terminal') return 'waiting'
  if (thread.attention === 'problem') return 'problem'
  if (thread.attention === 'ready') return 'ready'
  if (allSessionsClosed(thread)) return 'ended'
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
  return anySessionBusy(thread) || activeSubagents(thread).length > 0 || (!!thread.terminal && !thread.closed)
}

export function canArchive(thread: Thread) {
  return !thread.terminal && !thread.archived && !anySessionBusy(thread) && !activeSubagents(thread).length &&
    !thread.codeReview?.running && !thread.reviews?.length
}

export function isSettledForArchive(thread: Thread) {
  return canArchive(thread) && !thread.attention && !hasContent(thread) && !thread.queue?.length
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

type MessageUpdate =
  | Extract<SessionUpdate, { type: 'user' | 'text' | 'thought' | 'tool' | 'output' | 'plan' | 'removePlan' | 'status' | 'error' | 'changes' }>
  | { type: 'user'; text: string; messageId?: string; attachments?: Attachment[]; steered?: boolean }

function appendMessage(
  messages: Message[],
  update: MessageUpdate,
  { agent, sessionId, defaultAgent, defaultSessionId, coldRead = false, subagentId }: {
    agent: AgentId
    sessionId?: string
    defaultAgent: AgentId
    defaultSessionId?: string
    coldRead?: boolean
    subagentId?: string
  }
) {
  if (update.type === 'tool') {
    const { tool } = update
    const existing = messages.findLast(
      m => (m.type === 'user' && !m.steered) || (m.tool?.toolCallId === tool.toolCallId && (!sessionId || !m.sessionId || m.sessionId === sessionId))
    )
    const text = tool.title ?? tool.name ?? 'Tool call'
    if (existing?.type === 'tool') {
      if (isToolRunning(existing.tool) !== isToolRunning(tool)) existing.since = Date.now()
      Object.assign(existing, { text, tool, ...(subagentId && { subagentId }) })
    } else {
      messages.push({
        id: crypto.randomUUID(), type: 'tool', text, tool, agent, sessionId, since: Date.now(),
        ...(subagentId && { subagentId })
      })
    }
  } else if (update.type === 'changes') {
    const { turn } = update
    const text = `Changed ${turn.files} ${turn.files === 1 ? 'file' : 'files'} (+${turn.added} −${turn.removed})`
    messages.push({ id: crypto.randomUUID(), type: 'changes', text, turn, agent, sessionId })
  } else if (update.type === 'output') {
    const command = messages.findLast(
      m => m.tool?.toolCallId === update.toolCallId && (!sessionId || !m.sessionId || m.sessionId === sessionId)
    )
    if (command) command.output = ((update.replace ? '' : command.output ?? '') + update.text).slice(-maxOutput)
  } else if (update.type === 'plan') {
    const { plan } = update
    const existing = messages.find(
      m => m.plan?.planId === plan.planId && (!sessionId || !m.sessionId || m.sessionId === sessionId)
    )
    const text = plan.type === 'items' ? plan.entries.map(item => item.content).join('\n') : plan.content
    if (existing) Object.assign(existing, { text, plan })
    else messages.push({ id: crypto.randomUUID(), type: 'plan', text, plan, agent, sessionId })
  } else if (update.type === 'removePlan') {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.plan?.planId === update.planId && (!sessionId || !m.sessionId || m.sessionId === sessionId)) {
        messages.splice(i, 1)
      }
    }
  } else {
    const last = messages.at(-1)
    if (
      (update.type === 'text' || update.type === 'thought') &&
      last?.type === update.type &&
      last.messageId === update.messageId &&
      (last.agent ?? defaultAgent) === agent &&
      (last.sessionId ?? defaultSessionId) === sessionId &&
      (update.type !== 'text' || (last.contextMode === 'cold-read') === coldRead)
    ) {
      last.text += update.text
      return
    }
    // The parts of one prompt in an imported conversation.
    if (update.type === 'user' && update.messageId && last?.type === 'user' && last.messageId === update.messageId) {
      last.text += '\n' + update.text
      return
    }
    messages.push({
      id: crypto.randomUUID(),
      ...update,
      agent,
      sessionId,
      since: Date.now(),
      ...(coldRead ? { contextMode: 'cold-read' as const } : {})
    })
  }
}

function linkSubagentAnchor(thread: Thread, sub: SubagentView) {
  const toolMsg = thread.messages.findLast(m =>
    m.type === 'tool' && (
      (sub.parentToolCallId && m.tool?.toolCallId === sub.parentToolCallId) ||
      (sub.nativeSessionId && (m.subagentId === sub.nativeSessionId || toolSessionId(m.tool) === sub.nativeSessionId)) ||
      m.subagentId === sub.id
    )
  )
  if (toolMsg) {
    toolMsg.subagentId = sub.id
    if (!sub.parentToolCallId && toolMsg.tool?.toolCallId) sub.parentToolCallId = toolMsg.tool.toolCallId
    // Remove any standalone anchor created before the parent tool call arrived.
    for (let i = thread.messages.length - 1; i >= 0; i--) {
      const m = thread.messages[i]
      if (m.type === 'subagent' && m.subagentId === sub.id) thread.messages.splice(i, 1)
    }
    return
  }
  const existing = thread.messages.find(m => m.type === 'subagent' && m.subagentId === sub.id)
  if (existing) {
    existing.text = sub.title
    return
  }
  thread.messages.push({
    id: crypto.randomUUID(),
    type: 'subagent',
    text: sub.title,
    agent: sub.agent,
    sessionId: sub.parentSessionId,
    subagentId: sub.id,
    since: sub.startedAt
  })
}

function dismissThreadReview(thread: Thread, id: string) {
  // Time spent waiting for approval isn't time spent running.
  const tagged = thread.reviews?.find(item => item.id === id)
  const review = tagged?.review
  if (review?.kind === 'permission') {
    const targetMessages = tagged?.subagentId
      ? findSubagent(thread, tagged.subagentId)?.messages
      : thread.messages
    const command = targetMessages?.findLast(m => m.tool?.toolCallId === review.tool.toolCallId)
    if (command) command.since = Date.now()
  }
  thread.reviews = thread.reviews?.filter(item => item.id !== id)
  if (tagged?.subagentId) {
    const sub = findSubagent(thread, tagged.subagentId)
    if (sub?.status === 'waiting' && !thread.reviews?.some(item => item.subagentId === sub.id)) {
      sub.status = 'running'
    }
  }
}

export function append(
  thread: Draft | Thread,
  update:
    | SessionUpdate
    | { type: 'user'; text: string; messageId?: string; attachments?: Attachment[]; steered?: boolean }
    | { type: 'divider'; text: string; agent?: AgentId; contextMode?: ContextMode; contextDetail?: string; linkedThreadId?: string },
  meta?: { agent?: AgentId; sessionId?: string }
) {
  const isThread = 'messages' in thread
  let targetSession: ParticipantSession | undefined
  if (isThread && thread.sessions) {
    if (meta?.sessionId) {
      targetSession = Object.values(thread.sessions).find(s => s?.sessionId === meta.sessionId)
    }
    if (!targetSession && meta?.agent) {
      targetSession = thread.sessions[meta.agent]
    }
    if (!targetSession && !meta?.agent && !meta?.sessionId) {
      targetSession = thread.sessions[thread.agent]
    }
  }
  const speaker = meta?.agent ?? targetSession?.agent ?? thread.agent
  const sessionId = meta?.sessionId ?? targetSession?.sessionId ?? (isThread ? thread.id : undefined)
  const mirrorsThread = !isThread || !targetSession || speaker === thread.agent

  if (update.type === 'settings') {
    if (targetSession) targetSession.settings = update.settings
    if (mirrorsThread) thread.settings = update.settings
  } else if (update.type === 'steerable') {
    if (targetSession) targetSession.steerable = true
    if (mirrorsThread) thread.steerable = true
  } else if (update.type === 'commands') {
    if (targetSession) targetSession.commands = update.commands
    if (mirrorsThread) thread.commands = update.commands
  } else if (update.type === 'usage') {
    // Usage reports are snapshots. A context-only update doesn't reset cost.
    if (targetSession) {
      targetSession.usage = { ...update.usage, cost: update.usage.cost ?? targetSession.usage?.cost }
    }
    if (mirrorsThread) {
      thread.usage = { ...update.usage, cost: update.usage.cost ?? thread.usage?.cost }
    }
  } else if (update.type === 'title') {
    if (isThread) acceptTitle(thread, speaker, update.title)
  } else if (!isThread) {
    if (update.type === 'status' || update.type === 'error') {
      thread.notices = [...thread.notices ?? [], { id: crypto.randomUUID(), ...update, agent: speaker }]
    }
  } else if (update.type === 'closed') {
    if (targetSession) {
      targetSession.closed = true
      targetSession.busy = false
      targetSession.stopping = false
    }
    if (thread.sessions && sessionId) {
      thread.reviews = thread.reviews?.filter(item => item.sessionId !== sessionId)
      thread.closed = mirrorsThread ? true : allSessionsClosed(thread)
    } else {
      thread.closed = true
      thread.reviews = []
    }
  } else if (update.type === 'cursor') {
    const place = thread.messages.findLast(m => m.type !== 'user' && (m.agent ?? thread.agent) === speaker &&
      (update.toolCallId ? m.tool?.toolCallId === update.toolCallId : m.messageId === update.messageId))
    if (place) place.cursorAfter = update.cursor
  } else if (update.type === 'review') {
    if (thread.reviews?.some(item => item.id === update.id)) return
    const source = update.source
    const matchedSub = source?.subagentId ? findSubagent(thread, source.subagentId) : undefined
    const tagged: TaggedReview = {
      ...update,
      agent: source?.agent ?? speaker,
      sessionId,
      ...(source?.subagentId && { subagentId: matchedSub?.id ?? source.subagentId }),
      ...(source?.subagentTitle && { subagentTitle: source.subagentTitle }),
      ...(source?.project && { project: source.project })
    }
    thread.reviews = [...thread.reviews ?? [], tagged]
    if (matchedSub && isSubagentActive(matchedSub)) matchedSub.status = 'waiting'
  } else if (update.type === 'dismiss') {
    dismissThreadReview(thread, update.id)
  } else if (update.type === 'divider') {
    thread.messages.push({
      id: crypto.randomUUID(),
      type: 'divider',
      text: update.text,
      agent: update.agent ?? meta?.agent,
      contextMode: update.contextMode,
      contextDetail: update.contextDetail,
      ...(update.linkedThreadId && { linkedThreadId: update.linkedThreadId })
    })
  } else if (update.type === 'tool') {
    const { tool } = update
    const linkedSession = toolSessionId(tool)
    const matchedSub =
      (linkedSession ? findSubagent(thread, linkedSession) : undefined) ??
      (tool.toolCallId ? thread.subagents?.find(s => s.parentToolCallId === tool.toolCallId) : undefined)
    const subagentId = matchedSub?.id ?? linkedSession
    appendMessage(thread.messages, update, {
      agent: speaker,
      sessionId,
      defaultAgent: thread.agent,
      defaultSessionId: thread.id,
      subagentId
    })
    if (matchedSub) linkSubagentAnchor(thread, matchedSub)
  } else {
    const coldRead = update.type === 'text' && targetSession?.role === 'cold-read'
    appendMessage(thread.messages, update, {
      agent: speaker,
      sessionId,
      defaultAgent: thread.agent,
      defaultSessionId: thread.id,
      coldRead
    })
  }
}

export function appendSubagentUpdate(thread: Thread, update: SubagentUpdate) {
  if (update.type === 'created') {
    const { run } = update
    thread.subagents ??= []
    let sub = thread.subagents.find(s =>
      s.id === run.id ||
      (run.nativeSessionId && s.nativeSessionId === run.nativeSessionId) ||
      (run.parentToolCallId && s.parentToolCallId === run.parentToolCallId)
    )
    if (sub) {
      Object.assign(sub, run)
    } else {
      sub = { ...run, messages: [] }
      thread.subagents.push(sub)
    }
    if (run.nativeSessionId) {
      for (const review of thread.reviews ?? []) {
        if (review.subagentId === run.nativeSessionId) review.subagentId = sub.id
      }
    }
    linkSubagentAnchor(thread, sub)
    return
  }

  if (update.type === 'removed') {
    const sub = findSubagent(thread, update.id)
    const id = sub?.id ?? update.id
    thread.subagents = thread.subagents?.filter(s => s.id !== id)
    for (let i = thread.messages.length - 1; i >= 0; i--) {
      const m = thread.messages[i]
      if (m.type === 'subagent' && m.subagentId === id) thread.messages.splice(i, 1)
      else if (m.type === 'tool' && m.subagentId === id) m.subagentId = undefined
    }
    thread.reviews = thread.reviews?.filter(item => item.subagentId !== id && item.sessionId !== id)
    return
  }

  const sub = findSubagent(thread, update.id)
  if (!sub) return

  if (update.type === 'patch') {
    Object.assign(sub, update.patch)
    if (update.patch.parentToolCallId || update.patch.nativeSessionId || update.patch.title) {
      linkSubagentAnchor(thread, sub)
    }
    if (sub.status === 'completed' || sub.status === 'failed' || sub.status === 'cancelled') {
      thread.reviews = thread.reviews?.filter(item => item.subagentId !== sub.id && item.sessionId !== sub.id)
      if (sub.status === 'cancelled') {
        for (const message of sub.messages) {
          if (isToolRunning(message.tool)) message.tool!.status = 'cancelled'
        }
      }
    }
    return
  }

  const inner = update.update
  if (inner.type === 'settings' || inner.type === 'commands' || inner.type === 'cursor') {
    return
  } else if (inner.type === 'steerable') {
    sub.steerable = true
  } else if (inner.type === 'usage') {
    sub.usage = { ...inner.usage, cost: inner.usage.cost ?? sub.usage?.cost }
  } else if (inner.type === 'title') {
    const clean = inner.title.replace(/\s+/g, ' ').trim()
    if (clean && (!sub.title || sub.title === sub.task)) {
      sub.title = clean.length > 120 ? clean.slice(0, 119) + '…' : clean
      linkSubagentAnchor(thread, sub)
    }
  } else if (inner.type === 'closed') {
    thread.reviews = thread.reviews?.filter(item => item.subagentId !== sub.id && item.sessionId !== sub.id)
    for (const message of sub.messages) {
      if (isToolRunning(message.tool)) message.tool!.status = 'cancelled'
    }
  } else if (inner.type === 'review') {
    if (thread.reviews?.some(item => item.id === inner.id)) return
    const tagged: TaggedReview = {
      ...inner,
      agent: inner.source?.agent ?? sub.agent,
      sessionId: sub.origin === 'native' ? sub.parentSessionId : sub.id,
      subagentId: sub.id,
      subagentTitle: inner.source?.subagentTitle ?? sub.title,
      project: inner.source?.project ?? sub.project
    }
    thread.reviews = [...thread.reviews ?? [], tagged]
    if (isSubagentActive(sub)) sub.status = 'waiting'
  } else if (inner.type === 'dismiss') {
    dismissThreadReview(thread, inner.id)
  } else {
    appendMessage(sub.messages, inner, {
      agent: sub.agent,
      sessionId: sub.id,
      defaultAgent: sub.agent,
      defaultSessionId: sub.id
    })
    if (inner.type === 'tool') {
      const files = new Set(sub.touchedFiles ?? [])
      collectToolPaths(inner.tool, files, 60)
      if (files.size) sub.touchedFiles = [...files]
      sub.currentStep = isToolRunning(inner.tool)
        ? (inner.tool.kind === 'execute' ? 'Running ' : '') + (inner.tool.title ?? inner.tool.name ?? 'Tool call')
        : subagentStep(sub).text
    } else if (inner.type === 'changes') {
      sub.changes = { files: inner.turn.files, added: inner.turn.added, removed: inner.turn.removed }
    }
  }
}

const longestTitle = 72

// A name for a thread until its agent suggests a better one.
export function titleFrom(prompt: string) {
  const lines = prompt.split('\n').map(line => line.trim())
  const line = lines.find(line => line && !/^(```|---|<)/.test(line)) ?? lines.find(Boolean) ?? 'New session'
  const plain = line
    // A reference from the paperclip is a whole path. The file's name is enough.
    .replace(/@"(?:[^"]*[\\/])?([^"\\/]+)"/g, '$1')
    .replace(/^(?:#{1,6}|>|[-*])\s+/, '')
    .replace(/\*\*|`/g, '')
    .replace(/\s+/g, ' ').trim()
  const direct = plain.replace(/^(?:(?:hi|hey|hello)[,!. ]+)?(?:(?:can|could|would) you (?:please )?|please |i(?:'|’)?d like you to |i want you to )/i, '')
  const title = (direct && direct !== plain ? direct[0].toUpperCase() + direct.slice(1) : plain) || line
  if (title.length <= longestTitle) return title
  const cut = title.slice(0, longestTitle - 1)
  const space = cut.lastIndexOf(' ')
  return (space > longestTitle / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:–—-]+$/, '') + '…'
}

export function acceptTitle(thread: Thread, agent: AgentId, title: string) {
  // Agents that join later only name their own part of the conversation.
  if (thread.titled === 'user' || agent !== threadParticipants(thread)[0]) return
  const clean = title.replace(/\s+/g, ' ').trim()
  const prompt = thread.messages.find(m => m.type === 'user')?.text.replace(/\s+/g, ' ').trim() ?? ''
  // Agents fall back to the prompt itself, the context Nimbus added to it, or the name of what they copied.
  if (!clean || clean.startsWith('<') || / \(fork\)$/.test(clean) || prompt.startsWith(clean.replace(/(…|\.\.\.)$/, ''))) return
  thread.title = clean.length > 120 ? clean.slice(0, 119) + '…' : clean
  thread.titled = 'agent'
}

export function parseTags(text: string) {
  const tags = text.split(',').map(tag => tag.trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 30)).filter(Boolean)
  return tags.filter((tag, i) => tags.findIndex(other => other.toLowerCase() === tag.toLowerCase()) === i)
}

// Where to branch so that the agent forgets a message and everything after it.
export function editPoint(thread: Thread, messageId: string) {
  const index = thread.messages.findIndex(m => m.id === messageId && m.type === 'user')
  if (index < 0) return
  const message = thread.messages[index]
  const agent = message.agent ?? thread.agent
  const earlier = thread.messages.slice(0, index).filter(
    m => m.type !== 'divider' && m.type !== 'subagent' && (m.agent ?? thread.agent) === agent
  )
  const previous = earlier.findLast(m => m.type === 'user' || !!m.messageId || !!m.tool)
  return {
    index, agent,
    // The agent had nothing before this, so a new session is the same thing.
    first: !earlier.some(m => m.type === 'user'),
    cursor: message.cursor ?? (previous?.type === 'user' ? undefined : previous?.cursorAfter)
  }
}

function sanitizeMessage({ expanded: _expanded, tool, ...message }: Message) {
  return {
    ...message,
    // Agents send a tool's result twice. The copy that's shown is in its content.
    ...(tool && { tool: { ...tool, rawOutput: tool.content?.length ? undefined : tool.rawOutput } })
  }
}

// What can't outlive the run: anything the agent sends again when it reconnects, and requests nobody can answer now.
export function threadRecord(thread: Thread) {
  const {
    settings: _settings, commands: _commands, steerable: _steerable, reviews: _reviews,
    configuring: _configuring, preloading: _preloading, stopping: _stopping,
    handoffSuggestions: _handoffSuggestions, subagents, rejectedReviews, ...rest
  } = thread
  return {
    ...rest,
    messages: thread.messages.map(sanitizeMessage),
    ...(subagents?.length && {
      subagents: subagents.map(({ expanded: _expanded, steerable: _steerable, messages, ...run }) => ({
        ...run,
        messages: messages.map(sanitizeMessage)
      }))
    }),
    ...(rejectedReviews?.length && {
      rejectedReviews: rejectedReviews.slice(-maxRejectedReviews)
    }),
    sessions: thread.sessions && Object.fromEntries(Object.entries(thread.sessions).map(([agent, session]) => {
      const {
        settings: _settings, commands: _commands, steerable: _steerable,
        configuring: _configuring, preloading: _preloading, stopping: _stopping, ...kept
      } = session
      // Nimbus restores these from its own record. They're here so that changing one counts as a change to the thread.
      const choices = session.settings && Object.fromEntries(Object.entries(session.settings).map(([key, setting]) => [key, setting.current]))
      return [agent, { ...kept, ...(choices && { choices }) }]
    }))
  }
}

export function restoreThread(saved: unknown, resumable: Set<string>): Thread {
  const thread = saved as Thread
  // Only a hand-off could make a worktree before, so it was kept there.
  const handoff = thread.handoff as (ThreadHandoffMeta & { worktree?: WorktreeInfo }) | undefined
  if (handoff?.worktree) {
    thread.worktree ??= handoff.worktree
    delete handoff.worktree
  }
  const interrupted = anySessionBusy(thread)
  for (const message of thread.messages) {
    if (isToolRunning(message.tool)) message.tool!.status = 'cancelled'
  }
  for (const subagent of thread.subagents ?? []) {
    subagent.messages ??= []
    for (const message of subagent.messages) {
      if (isToolRunning(message.tool)) message.tool!.status = 'cancelled'
    }
    if (isSubagentActive(subagent)) {
      subagent.status = 'cancelled'
      subagent.finishedAt ??= Date.now()
      subagent.currentStep = undefined
      subagent.outcome ??= 'incomplete'
    }
    subagent.expanded = undefined
    subagent.steerable = undefined
  }
  thread.handoffSuggestions = undefined
  if (interrupted) {
    thread.messages.push({
      id: crypto.randomUUID(), type: 'status', text: 'Nimbus closed before this turn finished.', agent: thread.agent
    })
    thread.outcome = 'incomplete'
  }
  thread.busy = false
  thread.closed = false
  if (thread.codeReview?.running) thread.codeReview = undefined
  // Nothing goes to an agent after a restart until the person says so.
  if (thread.queue?.length) thread.queuePaused = true
  for (const item of thread.queue ?? []) item.steering = false
  if (thread.attention === 'terminal') thread.attention = undefined
  for (const session of Object.values(ensureSessions(thread))) {
    session.busy = false
    session.closed = false
    // This agent can't pick up where it left off, so it needs to see what was said.
    if (!resumable.has(session.sessionId)) session.lastSeenTurnIndex = 0
  }
  if (!thread.pendingContextMode && startsOver(thread)) thread.pendingContextMode = 'full'
  return thread
}

// The current agent has spoken here before, but its session no longer has any of it.
export function startsOver(thread: Thread) {
  return thread.sessions?.[thread.agent]?.lastSeenTurnIndex === 0 && thread.sessions[thread.agent]?.role !== 'cold-read' &&
    thread.messages.some(m => m.type === 'user' && (m.agent ?? thread.agent) === thread.agent)
}

// The folder a thread worked in is gone, along with its agents' sessions. It carries on in another one.
export function moveThread(thread: Thread, project: Project) {
  thread.project = project
  for (const session of Object.values(ensureSessions(thread))) session.lastSeenTurnIndex = 0
  if (startsOver(thread)) thread.pendingContextMode ??= 'full'
}

// The end of a command's output is the useful part, and the page has to lay all of it out.
export const maxOutput = 100_000

export function plainOutput(output: string) {
  return output
    // Colors, cursor moves and window titles, including one that's still arriving.
    .replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\|$)|\[[0-?]*[ -/]*(?:[@-~]|$)|[ -/]*(?:[0-~]|$))/g, '')
    // A progress bar returns to the start of its line and writes over it.
    .split('\n').map(line => line.trimEnd()).map(line => line.slice(line.lastIndexOf('\r') + 1)).join('\n')
    .trimEnd()
}

export function isToolRunning(tool?: Tool) {
  return tool?.status === 'pending' || tool?.status === 'in_progress'
}

export function subagentStep(subagent: SubagentView): { text?: string; since?: number } {
  let since = 0
  for (const message of subagent.messages.toReversed()) {
    if (message.type === 'user' || message.type === 'text' || message.type === 'thought') {
      return {
        text: message.type === 'thought' && !since ? 'Thinking' : subagent.currentStep,
        since: since || message.since || subagent.startedAt
      }
    }
    if (isToolRunning(message.tool)) {
      return { text: (message.tool?.kind === 'execute' ? 'Running ' : '') + message.text, since: message.since ?? subagent.startedAt }
    }
    since = Math.max(since, message.since ?? 0)
  }
  return { text: subagent.currentStep, since: since || subagent.startedAt }
}

// What the agent is doing right now, and since when.
export function currentStep(thread: Thread) {
  const runningSubs = activeSubagents(thread).filter(s => s.status === 'starting' || s.status === 'running')
  if (runningSubs.length > 1) {
    const since = Math.min(...runningSubs.map(s => s.startedAt))
    return { text: `${runningSubs.length} subagents running`, since }
  }
  let since = 0
  for (const message of thread.messages.toReversed()) {
    // Anything still running from before the latest text is in the background.
    if (message.type === 'user' || message.type === 'text' || message.type === 'thought') {
      if (runningSubs.length === 1 && !thread.busy) {
        const sub = runningSubs[0]
        const step = subagentStep(sub)
        return { text: step.text ? `${sub.title}: ${step.text}` : `Running ${sub.title}`, since: sub.startedAt }
      }
      return { text: message.type === 'thought' && !since ? 'Thinking' : undefined, since: since || message.since }
    }
    if (message.type === 'subagent' || message.subagentId) {
      const sub = message.subagentId ? findSubagent(thread, message.subagentId) : undefined
      if (sub && (sub.status === 'starting' || sub.status === 'running')) {
        const step = subagentStep(sub)
        return { text: step.text ? `${sub.title}: ${step.text}` : `Running ${sub.title}`, since: sub.startedAt }
      }
    }
    if (isToolRunning(message.tool)) {
      return { text: (message.tool?.kind === 'execute' ? 'Running ' : '') + message.text, since: message.since }
    }
    since = Math.max(since, message.since ?? 0)
  }
  if (runningSubs.length === 1) {
    const sub = runningSubs[0]
    const step = subagentStep(sub)
    return { text: step.text ? `${sub.title}: ${step.text}` : `Running ${sub.title}`, since: sub.startedAt }
  }
  return { text: undefined, since: since || undefined }
}

export function duration(ms: number) {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  if (!minutes) return seconds + 's'
  return minutes < 60 ? minutes + 'm ' + seconds % 60 + 's' : Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm'
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : String(error)
}
