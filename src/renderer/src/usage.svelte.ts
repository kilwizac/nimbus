import {
  agentIds, type AgentId, type LimitPool, type LimitWindow, type Limits, type Settings, type Workspace
} from '../../shared/bridge'
import { preferences, setPreference } from './preferences.svelte'
import { agents } from './workspace'

type Ready = Extract<Limits, { state: 'ready' }>
export interface Reading {
  limits?: Ready
  readAt?: number
  issue?: Exclude<Limits['state'], 'ready'>
  loading: boolean
}

const minute = 60_000
const maxAge = 5 * minute
const storageKey = 'limit-agents'

export const readings = $state<Record<AgentId, Reading>>({
  codex: { loading: false }, claude: { loading: false }, antigravity: { loading: false }
})
export const clock = $state({ now: Date.now() })

// Claude's limits are opt-in.
export function shownAgents() {
  return agentIds.filter(id => id !== 'claude' || preferences.claudeLimits)
}

// The plan belongs to Claude, not to the agent that uses it.
export function planName(agent: AgentId) {
  return agent === 'claude' ? 'Claude' : agents[agent].name
}

// Read in the background only for agents that have reported limits before, so
// opening Nimbus doesn't start a CLI you don't use.
const known = new Set((localStorage.getItem(storageKey) ?? '').split(',').filter(Boolean))

function remember(agent: AgentId, reports: boolean) {
  if (known.has(agent) === reports) return
  if (reports) known.add(agent)
  else known.delete(agent)
  localStorage.setItem(storageKey, [...known].join())
}

export function applyLimits(agent: AgentId, result: Limits) {
  if (!shownAgents().includes(agent)) return
  const reading = readings[agent]
  clock.now = Date.now()
  if (result.state === 'ready') {
    Object.assign(reading, { limits: result, readAt: clock.now, issue: undefined })
    remember(agent, true)
  } else {
    reading.issue = result.state
    // Keep the last reading when a refresh fails. Anything else means it no longer applies.
    if (result.state === 'failed') return
    reading.limits = undefined
    remember(agent, false)
  }
}

const triedAt = { codex: 0, claude: 0, antigravity: 0 }

async function read(agent: AgentId) {
  const reading = readings[agent]
  if (reading.loading) return
  triedAt[agent] = Date.now()
  reading.loading = true
  try {
    applyLimits(agent, await window.nimbus.limits(agent))
  } catch {
    reading.issue = 'failed'
  } finally {
    reading.loading = false
  }
}

export function readAll(workspace: Workspace, age = 0) {
  for (const agent of shownAgents()) {
    // Hovering can open the panel often, so a failed read waits its turn as well.
    const last = Math.max(triedAt[agent], readings[agent].readAt ?? 0)
    if (workspace.launchers[agent].source === 'installed' && Date.now() - last >= age) void read(agent)
  }
}

// Hovering over the sidebar bars opens the panel until the pointer leaves both. A click keeps it open.
export const panel = $state({ open: false })
let hoverOpened = false
let hoverTimer: ReturnType<typeof setTimeout> | undefined

export function panelToggled(open: boolean) {
  clearTimeout(hoverTimer)
  panel.open = open
  if (!open) hoverOpened = false
}

export function enterPanel(event: PointerEvent) {
  clearTimeout(hoverTimer)
  if (panel.open || event.pointerType === 'touch' || event.buttons) return
  hoverTimer = setTimeout(() => {
    // Opening this would close a menu that's in use.
    if (document.querySelector(':popover-open')) return
    hoverOpened = true
    document.getElementById('usage')?.showPopover()
  }, 120)
}

export function leavePanel() {
  clearTimeout(hoverTimer)
  // Leave time to cross the gap between the bars and the panel.
  if (hoverOpened) hoverTimer = setTimeout(() => document.getElementById('usage')?.hidePopover(), 250)
}

export function keepPanel(event: MouseEvent) {
  if (!hoverOpened) return
  event.preventDefault()
  clearTimeout(hoverTimer)
  hoverOpened = false
}

export async function setClaudeLimits(on: boolean, workspace: Workspace) {
  setPreference('claudeLimits', on)
  if (!on) {
    readings.claude = { loading: false }
    remember('claude', false)
  }
  await window.nimbus.setClaudeLimits(on)
  if (on && preferences.claudeLimits && workspace.launchers.claude.source === 'installed') void read('claude')
}

export function watchLimits(workspace: Workspace) {
  if (preferences.claudeLimits) void window.nimbus.setClaudeLimits(true)
  function refresh() {
    clock.now = Date.now()
    if (!document.hasFocus()) return
    for (const agent of shownAgents()) {
      const last = Math.max(triedAt[agent], readings[agent].readAt ?? 0)
      if (known.has(agent) && workspace.launchers[agent].source === 'installed' && clock.now - last >= maxAge) void read(agent)
    }
  }
  refresh()
  const timer = setInterval(refresh, minute / 2)
  window.addEventListener('focus', refresh)
  return () => {
    clearInterval(timer)
    window.removeEventListener('focus', refresh)
  }
}

// After its reset time, a window's last reading says nothing about what is left.
export function left(item: LimitWindow) {
  return item.resetsAt && item.resetsAt <= clock.now ? undefined : item.left
}

export function tightest(windows: LimitWindow[]) {
  return windows.filter(item => left(item) !== undefined)
    .sort((a, b) => a.left - b.left || (b.resetsAt ?? 0) - (a.resetsAt ?? 0)).at(0)
}

export function selectedModel(settings?: Settings) {
  const model = settings?.model
  return model?.options.find(item => item.value === model.current)?.name ?? model?.current
}

// Antigravity meters its models in separate pools, and only one applies to the next message.
// A Claude model with its own limit draws from the plan's limits as well.
export function poolsInUse(agent: AgentId, model?: string): LimitPool[] {
  const pools = readings[agent].limits?.pools ?? []
  const match = model && pools.find(pool => pool.models.some(name => model.toLowerCase().startsWith(name.toLowerCase())))
  if (agent === 'claude') return pools.filter(pool => !pool.models.length || pool === match)
  if (match) return [match]
  return agent === 'codex' || pools.length === 1 ? pools.slice(0, 1) : []
}

export function agentWindows(agent: AgentId, model?: string) {
  const pools = poolsInUse(agent, model)
  // Until a model is known, show the lowest limit instead of implying there's room.
  return (pools.length ? pools : readings[agent].limits?.pools ?? []).flatMap(item => item.windows)
}

export function untilReset(time?: number) {
  if (!time || !Number.isFinite(time) || time <= clock.now) return
  const minutes = Math.ceil((time - clock.now) / minute)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days) return days + 'd' + (hours % 24 ? ' ' + hours % 24 + 'h' : '')
  if (hours) return hours + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '')
  return minutes + 'm'
}

export function localReset(time: number) {
  return new Date(time).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
  })
}

export function clockTime(time: number) {
  return new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

function resetDay(time: number) {
  const days = (time - clock.now) / (24 * 60 * minute)
  if (days < 1) return 'at ' + clockTime(time)
  return new Date(time).toLocaleDateString(undefined, days < 6 ? { weekday: 'long' } : { month: 'long', day: 'numeric' }) +
    ' at ' + clockTime(time)
}

export interface Notice {
  reached: boolean
  message: string
  detail: string
  switchTo?: AgentId
}

// Speaks up only when the limit behind the next message is low or used up.
export function limitNotice(agent: AgentId, model: string | undefined, others: AgentId[]): Notice | undefined {
  const pools = poolsInUse(agent, model)
  const item = tightest(pools.flatMap(pool => pool.windows))
  if (!item || item.left > 20) return
  const limit = (pools.find(pool => pool.windows.includes(item))?.name ?? planName(agent)) + ' ' + item.label.toLowerCase() + ' limit'
  if (item.left > 0) {
    const reset = untilReset(item.resetsAt)
    return { reached: false, message: item.left + '% left in the ' + limit, detail: reset ? 'Resets in ' + reset : '' }
  }
  const room = (id: AgentId) => tightest(agentWindows(id))?.left ?? 0
  const other = shownAgents().filter(id => id !== agent && others.includes(id) && room(id) > 20)
    .sort((a, b) => room(b) - room(a)).at(0)
  return {
    reached: true, message: limit + ' reached',
    detail: [
      item.resetsAt && 'Resets ' + resetDay(item.resetsAt) + '.',
      readings[agent].limits?.credits ? 'Credits cover extra use.' : other && planName(other) + ' has room.'
    ].filter(Boolean).join(' '),
    ...(other && { switchTo: other })
  }
}
