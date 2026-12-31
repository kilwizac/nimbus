import { contextBridge, ipcRenderer } from 'electron'
import type { AgentId, AgentSetupUpdate, HandoffSuggestion, Limits, Nimbus, SessionUpdate, SubagentUpdate, UpdateStatus } from '../shared/bridge'

const nimbus: Nimbus = {
  workspace: () => ipcRenderer.invoke('workspace'),
  loadHistory: () => ipcRenderer.invoke('history:load'),
  saveThread: thread => ipcRenderer.invoke('history:save', thread),
  deleteThread: id => ipcRenderer.invoke('history:delete', id),
  saveDraft: draft => ipcRenderer.invoke('history:draft', draft),
  flushHistory: (threads, draft) => { ipcRenderer.sendSync('history:flush', threads, draft) },
  pastSessions: agent => ipcRenderer.invoke('history:past', agent),
  importSession: request => ipcRenderer.invoke('history:import', request),
  exportTranscript: (name, text) => ipcRenderer.invoke('history:export', name, text),
  checkClis: () => ipcRenderer.invoke('agent:check-clis'),
  cancelCliCheck: () => ipcRenderer.invoke('agent:cancel-check'),
  onAgentSetup(callback) {
    const listener = (_event: Electron.IpcRendererEvent, update: AgentSetupUpdate) => callback(update)
    ipcRenderer.on('agent:setup-update', listener)
    return () => ipcRenderer.removeListener('agent:setup-update', listener)
  },
  account: (agent, action) => ipcRenderer.invoke('agent:account', agent, action),
  cancelAccount: agent => ipcRenderer.invoke('agent:cancel', agent),
  limits: agent => ipcRenderer.invoke('agent:limits', agent),
  onLimits(callback) {
    const listener = (_event: Electron.IpcRendererEvent, agent: AgentId, limits: Limits) => callback(agent, limits)
    ipcRenderer.on('agent:limits-update', listener)
    return () => ipcRenderer.removeListener('agent:limits-update', listener)
  },
  setClaudeLimits: on => ipcRenderer.invoke('agent:claude-limits', on),
  agentDocs: agent => ipcRenderer.invoke('agent:docs', agent),
  openLink: link => ipcRenderer.invoke('app:link', link),
  setScale: scale => ipcRenderer.invoke('app:scale', scale),
  checkForUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateStatus(callback) {
    const listener = (_event: Electron.IpcRendererEvent, status: UpdateStatus) => callback(status)
    ipcRenderer.on('update:status', listener)
    return () => ipcRenderer.removeListener('update:status', listener)
  },
  notify: alert => ipcRenderer.invoke('session:notify', alert),
  dismissNotification: id => ipcRenderer.invoke('session:dismiss-notification', id),
  setBadge: count => ipcRenderer.invoke('app:badge', count),
  onOpenSession(callback) {
    const listener = (_event: Electron.IpcRendererEvent, id: string) => callback(id)
    ipcRenderer.on('session:open', listener)
    return () => ipcRenderer.removeListener('session:open', listener)
  },
  openClaudeTerminal: request => ipcRenderer.invoke('terminal:open', request),
  writeClaudeTerminal: (id, data) => ipcRenderer.invoke('terminal:write', id, data),
  resizeClaudeTerminal: (id, size) => ipcRenderer.invoke('terminal:resize', id, size),
  onClaudeTerminal(id, callback) {
    const channel = 'terminal:data:' + id
    const listener = (_event: Electron.IpcRendererEvent, data: string | null) => callback(data)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  },
  openProject: () => ipcRenderer.invoke('project:open'),
  useProject: path => ipcRenderer.invoke('project:use', path),
  forgetProject: path => ipcRenderer.invoke('project:forget', path),
  revealProject: (path) => ipcRenderer.invoke('project:reveal', path),
  pickFiles: (project) => ipcRenderer.invoke('project:files', project),
  searchFiles: (project, query) => ipcRenderer.invoke('project:search', project, query),
  readDiff: (project) => ipcRenderer.invoke('project:diff', project),
  readLink: (project, link) => ipcRenderer.invoke('project:link', project, link),
  preload: request => ipcRenderer.invoke('session:preload', request),
  configure: request => ipcRenderer.invoke('session:configure', request),
  prompt: (request) => ipcRenderer.invoke('session:prompt', request),
  steer: (request) => ipcRenderer.invoke('session:steer', request),
  answer: (id, requestId, answer) => ipcRenderer.invoke('session:answer', id, requestId, answer),
  cancel: (id) => ipcRenderer.invoke('session:cancel', id),
  parkSession: (id) => ipcRenderer.invoke('session:park', id),
  closeSession: (id) => ipcRenderer.invoke('session:close', id),
  prepareHandoff: (request) => ipcRenderer.invoke('handoff:prepare', request),
  distillHandoff: (request) => ipcRenderer.invoke('handoff:distill', request),
  cancelDistill: (id) => ipcRenderer.invoke('handoff:cancel-distill', id),
  onHandoffSuggestion(callback) {
    const listener = (_event: Electron.IpcRendererEvent, suggestion: HandoffSuggestion) => callback(suggestion)
    ipcRenderer.on('handoff:suggestion', listener)
    return () => ipcRenderer.removeListener('handoff:suggestion', listener)
  },
  forkSession: (request) => ipcRenderer.invoke('session:fork', request),
  rewindSession: request => ipcRenderer.invoke('session:rewind', request),
  renameSession: (id, title) => ipcRenderer.invoke('session:rename', id, title),
  auditReview: (request) => ipcRenderer.invoke('handoff:audit', request),
  cancelAudit: (id) => ipcRenderer.invoke('handoff:cancel-audit', id),
  spawnSubagent: (request) => ipcRenderer.invoke('subagent:spawn', request),
  messageSubagent: (request) => ipcRenderer.invoke('subagent:message', request),
  cancelSubagent: (id) => ipcRenderer.invoke('subagent:cancel', id),
  closeSubagent: (id) => ipcRenderer.invoke('subagent:close', id),
  listSubagents: (parentThreadId) => ipcRenderer.invoke('subagent:list', parentThreadId),
  promoteSubagent: (id, newThreadId) => ipcRenderer.invoke('subagent:promote', { id, newThreadId }),
  onSubagentUpdate(callback) {
    const listener = (_event: Electron.IpcRendererEvent, update: SubagentUpdate) => callback(update)
    ipcRenderer.on('subagent:update', listener)
    return () => ipcRenderer.removeListener('subagent:update', listener)
  },
  copyText: (text) => ipcRenderer.invoke('app:copy', text),
  createWorktree: (project, label, options) => ipcRenderer.invoke('worktree:create', project, label, options),
  diffWorktree: (worktreePath) => ipcRenderer.invoke('worktree:diff', worktreePath),
  applyWorktree: (worktreePath, resolution) => ipcRenderer.invoke('worktree:apply', worktreePath, resolution),
  worktreeWork: path => ipcRenderer.invoke('worktree:work', path),
  discardWorktree: (worktreePath) => ipcRenderer.invoke('worktree:discard', worktreePath),
  changes: request => ipcRenderer.invoke('changes:read', request),
  changedFile: request => ipcRenderer.invoke('changes:file', request),
  toggleTurn: (threadId, id) => ipcRenderer.invoke('changes:toggle', threadId, id),
  rejectChange: request => ipcRenderer.invoke('changes:reject', request),
  reviewChanges: request => ipcRenderer.invoke('changes:review', request),
  cancelReview: id => ipcRenderer.invoke('changes:cancel-review', id),
  gitStatus: project => ipcRenderer.invoke('git:status', project),
  fetchRemote: project => ipcRenderer.invoke('git:fetch', project),
  stageFiles: (project, paths, on) => ipcRenderer.invoke('git:stage', project, paths, on),
  fileDiff: (project, file) => ipcRenderer.invoke('git:diff', project, file),
  commit: (project, message, files) => ipcRenderer.invoke('git:commit', project, message, files),
  push: project => ipcRenderer.invoke('git:push', project),
  pull: project => ipcRenderer.invoke('git:pull', project),
  createBranch: (project, name) => ipcRenderer.invoke('git:branch', project, name),
  writeDraft: request => ipcRenderer.invoke('git:draft', request),
  cancelDraft: id => ipcRenderer.invoke('git:cancel-draft', id),
  pullStatus: project => ipcRenderer.invoke('pull:status', project),
  pullDefaults: project => ipcRenderer.invoke('pull:defaults', project),
  createPull: request => ipcRenderer.invoke('pull:create', request),
  markReady: (project, number) => ipcRenderer.invoke('pull:ready', project, number),
  readCheck: (project, check) => ipcRenderer.invoke('pull:check', project, check),
  replyToThread: (project, thread, text) => ipcRenderer.invoke('pull:reply', project, thread, text),
  resolveThread: (project, thread, resolved) => ipcRenderer.invoke('pull:resolve', project, thread, resolved),
  commentOnPull: (project, pull, text) => ipcRenderer.invoke('pull:comment', project, pull, text),
  mergePull: request => ipcRenderer.invoke('pull:merge', request),
  cleanUp: project => ipcRenderer.invoke('pull:clean-up', project),
  issues: (project, tracker, query) => ipcRenderer.invoke('issue:list', project, tracker, query),
  issue: (project, tracker, key) => ipcRenderer.invoke('issue:read', project, tracker, key),
  connections: () => ipcRenderer.invoke('issue:connections'),
  connect: connection => ipcRenderer.invoke('issue:connect', connection),
  disconnect: tracker => ipcRenderer.invoke('issue:disconnect', tracker),
  openPage: url => ipcRenderer.invoke('app:page', url),
  onUpdate(callback) {
    const listener = (_event: Electron.IpcRendererEvent, id: string, update: SessionUpdate) =>
      callback(id, update)
    ipcRenderer.on('session:update', listener)
    return () => ipcRenderer.removeListener('session:update', listener)
  }
}

contextBridge.exposeInMainWorld('nimbus', nimbus)
