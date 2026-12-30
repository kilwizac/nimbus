import { app, screen, type BrowserWindow, type Rectangle } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { scales, type Scale } from '../shared/bridge'

// The renderer's sizes match the designs, which are drawn larger than the default interface.
const base = 0.8
const schema = z.object({
  scale: z.literal(scales).catch(100),
  bounds: z.object({ x: z.int(), y: z.int(), width: z.int().positive(), height: z.int().positive() }).optional().catch(undefined),
  maximized: z.boolean().optional().catch(undefined)
})
let current: z.infer<typeof schema> | undefined

// Kept in the main process, so the window opens at the right size instead of resizing after it loads.
function file() {
  return join(app.getPath('userData'), 'window.json')
}

function read() {
  if (current) return current
  try {
    current = schema.parse(JSON.parse(readFileSync(file(), 'utf8')))
  } catch {
    // Missing on first launch. An unreadable file shouldn't stop the app from opening.
    current = { scale: 100 }
  }
  return current
}

function save(change: Partial<z.infer<typeof schema>>) {
  const next = { ...read(), ...change }
  writeFileSync(file(), JSON.stringify(next))
  current = next
}

export function getScale(): Scale {
  return read().scale
}

export function saveScale(scale: Scale) {
  save({ scale })
}

// Enough of the title bar has to be on a screen to drag the window back. Displays come and go.
function reachable({ x, y, width }: Rectangle) {
  return screen.getAllDisplays().some(({ workArea }) =>
    Math.min(x + width, workArea.x + workArea.width) - Math.max(x, workArea.x) >= 120 &&
    y >= workArea.y - 8 && y <= workArea.y + workArea.height - 60)
}

export function savedBounds() {
  const { bounds, maximized = false } = read()
  return { bounds: bounds && reachable(bounds) ? bounds : undefined, maximized }
}

export function rememberBounds(window: BrowserWindow) {
  // A display scaled by 125% or 150% rounds these up a little. Saving that every time would slowly grow the window.
  const opened = JSON.stringify(window.getNormalBounds())
  window.on('close', () => {
    try {
      const bounds = window.getNormalBounds()
      save({ ...(JSON.stringify(bounds) !== opened && { bounds }), maximized: window.isMaximized() })
    } catch {
      // The window opens in its usual place next time.
    }
  })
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
