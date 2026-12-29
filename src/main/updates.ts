import { app } from 'electron'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AppUpdater } from 'electron-updater'
import type { UpdateStatus } from '../shared/bridge'

const interval = 6 * 60 * 60_000
let status: UpdateStatus = { state: 'unsupported' }
let updater: AppUpdater | undefined

// Only the Windows installer can replace a copy of Nimbus. The zip has no uninstaller beside the app.
function canUpdate() {
  return process.platform === 'win32' && app.isPackaged &&
    existsSync(join(dirname(app.getPath('exe')), `Uninstall ${app.getName()}.exe`))
}

export function getUpdate() {
  return status
}

export async function checkForUpdate() {
  if (!updater || ['checking', 'downloading', 'ready'].includes(status.state)) return
  try {
    const result = await updater.checkForUpdates()
    await result?.downloadPromise
  } catch {
    // The error event has already updated the status. Never forward URLs or paths to the renderer.
  }
}

// Downloads in the background and installs when Nimbus quits. Restarting ends every session, so only the user starts that.
export async function startUpdates(onChange: (status: UpdateStatus) => void) {
  if (!canUpdate()) return
  const change = (next: UpdateStatus) => {
    // Once an update has been downloaded, nothing that follows makes it less ready.
    if (status.state === 'ready') return
    status = next
    onChange(next)
  }
  const { default: { autoUpdater } } = await import('electron-updater')
  updater = autoUpdater
  updater.logger = null
  updater.on('checking-for-update', () => change({ state: 'checking' }))
  updater.on('update-not-available', () => change({ state: 'current' }))
  updater.on('update-available', ({ version }) => change({ state: 'downloading', version }))
  updater.on('update-downloaded', ({ version }) => change({ state: 'ready', version }))
  updater.on('error', () => change({ state: 'failed' }))
  void checkForUpdate()
  setInterval(() => void checkForUpdate(), interval)
}

export function installUpdate() {
  if (status.state === 'ready') updater?.quitAndInstall(true, true)
}
