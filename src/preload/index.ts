import { contextBridge, ipcRenderer } from 'electron'
import type { Nimbus, SessionUpdate } from '../shared/bridge'

const nimbus: Nimbus = {
  workspace: () => ipcRenderer.invoke('workspace'),
  openProject: () => ipcRenderer.invoke('project:open'),
  revealProject: (path) => ipcRenderer.invoke('project:reveal', path),
  pickFiles: (project) => ipcRenderer.invoke('project:files', project),
  configure: request => ipcRenderer.invoke('session:configure', request),
  prompt: (request) => ipcRenderer.invoke('session:prompt', request),
  cancel: (id) => ipcRenderer.invoke('session:cancel', id),
  closeSession: (id) => ipcRenderer.invoke('session:close', id),
  onUpdate(callback) {
    const listener = (_event: Electron.IpcRendererEvent, id: string, update: SessionUpdate) =>
      callback(id, update)
    ipcRenderer.on('session:update', listener)
    return () => ipcRenderer.removeListener('session:update', listener)
  }
}

contextBridge.exposeInMainWorld('nimbus', nimbus)
