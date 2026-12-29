import { app, type BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { scales, type Scale } from '../shared/bridge'

// The renderer's sizes match the designs, which are drawn larger than the default interface.
const base = 0.8
const schema = z.object({ scale: z.literal(scales) })
let current: Scale | undefined

// Kept in the main process, so the window opens at the right size instead of resizing after it loads.
function file() {
  return join(app.getPath('userData'), 'window.json')
}

export function getScale(): Scale {
  if (current) return current
  try {
    current = schema.parse(JSON.parse(readFileSync(file(), 'utf8'))).scale
  } catch {
    // Missing on first launch. An unreadable file shouldn't stop the app from opening.
    current = 100
  }
  return current
}

export function saveScale(scale: Scale) {
  writeFileSync(file(), JSON.stringify({ scale }))
  current = scale
}

export function scaledWindow() {
  const zoomFactor = base * getScale() / 100
  const header = 50 * zoomFactor
  return {
    zoomFactor,
    // Native controls align with the zoomed 50px header, excluding its bottom border.
    titleBarOverlay: { color: '#111216', symbolColor: '#c3c8cf', height: Math.round(header) - 1 },
    trafficLightPosition: { x: 14, y: Math.round(header / 2) - 7 }
  }
}

export function applyScale(window: BrowserWindow) {
  const { zoomFactor, titleBarOverlay, trafficLightPosition } = scaledWindow()
  window.webContents.setZoomFactor(zoomFactor)
  if (process.platform === 'darwin') window.setWindowButtonPosition(trafficLightPosition)
  else window.setTitleBarOverlay(titleBarOverlay)
}
