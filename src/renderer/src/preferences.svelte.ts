import { agentIds } from '../../shared/bridge'

export const terminalSizes = [12, 14, 16, 18]

const keys = {
  defaultAgent: 'default-agent',
  modifiedEnter: 'modified-enter',
  confirmIdleClose: 'confirm-idle-close',
  notifications: 'notifications',
  terminalSize: 'terminal-size'
}

const saved = (key: keyof typeof keys) => localStorage.getItem(keys[key])

export const preferences = $state({
  defaultAgent: agentIds.find(id => id === saved('defaultAgent')) ?? 'codex',
  modifiedEnter: saved('modifiedEnter') === 'true',
  confirmIdleClose: saved('confirmIdleClose') !== 'false',
  notifications: saved('notifications') === 'true',
  terminalSize: terminalSizes.find(size => String(size) === saved('terminalSize')) ?? 14
})

export function setPreference<K extends keyof typeof keys>(key: K, value: (typeof preferences)[K]) {
  preferences[key] = value
  localStorage.setItem(keys[key], String(value))
}
