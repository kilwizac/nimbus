import { agentIds } from '../../shared/bridge'

export const terminalSizes = [12, 14, 16, 18]
export const threadSizes = [15, 17, 19, 21]
export const threadWidths = ['Adaptive', 'Compact', 'Full width'] as const
export const notificationModes = ['off', 'attention', 'all'] as const
export type NotificationMode = (typeof notificationModes)[number]

const keys = {
  defaultAgent: 'default-agent',
  modifiedEnter: 'modified-enter',
  confirmIdleClose: 'confirm-idle-close',
  notifications: 'notifications',
  terminalSize: 'terminal-size',
  threadSize: 'thread-size',
  threadWidth: 'thread-width',
  claudeLimits: 'claude-limits',
  groupThreads: 'group-threads',
  splitDiff: 'split-diff',
  gitPanel: 'git-panel',
  cleanUp: 'clean-up'
}

const saved = (key: keyof typeof keys) => localStorage.getItem(keys[key])

function savedNotifications(): NotificationMode {
  const value = saved('notifications')
  if (value === 'true' || value === 'all') return 'all'
  if (value === 'attention') return 'attention'
  return 'off'
}

export const preferences = $state({
  defaultAgent: agentIds.find(id => id === saved('defaultAgent')) ?? 'codex',
  modifiedEnter: saved('modifiedEnter') === 'true',
  confirmIdleClose: saved('confirmIdleClose') !== 'false',
  notifications: savedNotifications(),
  terminalSize: terminalSizes.find(size => String(size) === saved('terminalSize')) ?? 14,
  threadSize: threadSizes.find(size => String(size) === saved('threadSize')) ?? 0,
  threadWidth: threadWidths.find(width => width === saved('threadWidth')) ?? 'Adaptive',
  claudeLimits: saved('claudeLimits') === 'true',
  groupThreads: saved('groupThreads') !== 'false',
  splitDiff: saved('splitDiff') === 'true',
  gitPanel: saved('gitPanel') === 'true',
  // Delete a branch and its worktree once they're merged.
  cleanUp: saved('cleanUp') !== 'false'
})

export function setPreference<K extends keyof typeof keys>(key: K, value: (typeof preferences)[K]) {
  preferences[key] = value
  localStorage.setItem(keys[key], String(value))
}
