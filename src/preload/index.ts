import { contextBridge, ipcRenderer } from 'electron'
import type { AgentId, AgentSetupUpdate, Limits, Nimbus, SessionUpdate, UpdateStatus } from '../shared/bridge'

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
  forkSession: (request) => ipcRenderer.invoke('session:fork', request),
  rewindSession: request => ipcRenderer.invoke('session:rewind', request),
  renameSession: (id, title) => ipcRenderer.invoke('session:rename', id, title),
  auditReview: (request) => ipcRenderer.invoke('handoff:audit', request),
  copyText: (text) => ipcRenderer.invoke('app:copy', text),
  createWorktree: (project, label) => ipcRenderer.invoke('worktree:create', project, label),
  diffWorktree: (worktreePath) => ipcRenderer.invoke('worktree:diff', worktreePath),
  applyWorktree: (worktreePath, resolution) => ipcRenderer.invoke('worktree:apply', worktreePath, resolution),
  discardWorktree: (worktreePath) => ipcRenderer.invoke('worktree:discard', worktreePath),
  changes: request => ipcRenderer.invoke('changes:read', request),
  changedFile: request => ipcRenderer.invoke('changes:file', request),
  toggleTurn: (threadId, id) => ipcRenderer.invoke('changes:toggle', threadId, id),
  rejectChange: request => ipcRenderer.invoke('changes:reject', request),
  reviewChanges: request => ipcRenderer.invoke('changes:review', request),
  cancelReview: id => ipcRenderer.invoke('changes:cancel-review', id),
  onUpdate(callback) {
    const listener = (_event: Electron.IpcRendererEvent, id: string, update: SessionUpdate) =>
      callback(id, update)
    ipcRenderer.on('session:update', listener)
    return () => ipcRenderer.removeListener('session:update', listener)
  }
}

contextBridge.exposeInMainWorld('nimbus', nimbus)
