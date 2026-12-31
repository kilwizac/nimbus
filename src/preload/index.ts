import { contextBridge, ipcRenderer } from 'electron'
import type { Nimbus } from '../shared/bridge'

function subscribe<Args extends unknown[]>(channel: string, callback: (...args: Args) => void) {
  const listener = (_event: Electron.IpcRendererEvent, ...args: Args) => callback(...args)
  ipcRenderer.on(channel, listener)
  return () => { ipcRenderer.removeListener(channel, listener) }
}

type SpecialKey = 'flushHistory' | 'promoteSubagent'
  | 'onAgentSetup' | 'onLimits' | 'onUpdateStatus' | 'onOpenSession'
  | 'onClaudeTerminal' | 'onHandoffSuggestion' | 'onSubagentUpdate' | 'onUpdate'

const channels: Record<Exclude<keyof Nimbus, SpecialKey>, string> = {
  workspace: 'workspace',
  loadHistory: 'history:load', saveThread: 'history:save', deleteThread: 'history:delete',
  saveDraft: 'history:draft', pastSessions: 'history:past', importSession: 'history:import', exportTranscript: 'history:export',
  checkClis: 'agent:check-clis', cancelCliCheck: 'agent:cancel-check', account: 'agent:account',
  cancelAccount: 'agent:cancel', limits: 'agent:limits', setClaudeLimits: 'agent:claude-limits', agentDocs: 'agent:docs',
  openLink: 'app:link', setScale: 'app:scale', setBadge: 'app:badge', copyText: 'app:copy', openPage: 'app:page',
  checkForUpdate: 'update:check', installUpdate: 'update:install',
  notify: 'session:notify', dismissNotification: 'session:dismiss-notification',
  preload: 'session:preload', configure: 'session:configure', prompt: 'session:prompt', steer: 'session:steer',
  answer: 'session:answer', cancel: 'session:cancel', parkSession: 'session:park', closeSession: 'session:close',
  forkSession: 'session:fork', rewindSession: 'session:rewind', renameSession: 'session:rename',
  openClaudeTerminal: 'terminal:open', writeClaudeTerminal: 'terminal:write', resizeClaudeTerminal: 'terminal:resize',
  openProject: 'project:open', useProject: 'project:use', forgetProject: 'project:forget', revealProject: 'project:reveal',
  pickFiles: 'project:files', searchFiles: 'project:search', readDiff: 'project:diff', readLink: 'project:link',
  prepareHandoff: 'handoff:prepare', distillHandoff: 'handoff:distill', auditReview: 'handoff:audit', cancelAsk: 'ask:cancel',
  spawnSubagent: 'subagent:spawn', messageSubagent: 'subagent:message', cancelSubagent: 'subagent:cancel',
  createWorktree: 'worktree:create', diffWorktree: 'worktree:diff', applyWorktree: 'worktree:apply',
  worktreeWork: 'worktree:work', discardWorktree: 'worktree:discard',
  changes: 'changes:read', changedFile: 'changes:file', toggleTurn: 'changes:toggle', rejectChange: 'changes:reject', reviewChanges: 'changes:review',
  gitStatus: 'git:status', fetchRemote: 'git:fetch', stageFiles: 'git:stage', fileDiff: 'git:diff',
  commit: 'git:commit', push: 'git:push', pull: 'git:pull', createBranch: 'git:branch', writeDraft: 'git:draft',
  pullStatus: 'pull:status', pullDefaults: 'pull:defaults', createPull: 'pull:create', markReady: 'pull:ready',
  readCheck: 'pull:check', replyToThread: 'pull:reply', resolveThread: 'pull:resolve',
  commentOnPull: 'pull:comment', mergePull: 'pull:merge', cleanUp: 'pull:clean-up',
  issues: 'issue:list', issue: 'issue:read', connections: 'issue:connections', connect: 'issue:connect', disconnect: 'issue:disconnect'
}

const invoke = Object.fromEntries(
  Object.entries(channels).map(([name, channel]) => [name, (...args: unknown[]) => ipcRenderer.invoke(channel, ...args)])
) as Omit<Nimbus, SpecialKey>

const nimbus: Nimbus = {
  ...invoke,
  flushHistory: (threads, draft) => { ipcRenderer.sendSync('history:flush', threads, draft) },
  promoteSubagent: (id, newThreadId) => ipcRenderer.invoke('subagent:promote', { id, newThreadId }),
  onAgentSetup: callback => subscribe('agent:setup-update', callback),
  onLimits: callback => subscribe('agent:limits-update', callback),
  onUpdateStatus: callback => subscribe('update:status', callback),
  onOpenSession: callback => subscribe('session:open', callback),
  onClaudeTerminal: (id, callback) => subscribe('terminal:data:' + id, callback),
  onHandoffSuggestion: callback => subscribe('handoff:suggestion', callback),
  onSubagentUpdate: callback => subscribe('subagent:update', callback),
  onUpdate: callback => subscribe('session:update', callback)
}

contextBridge.exposeInMainWorld('nimbus', nimbus)
