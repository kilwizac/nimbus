import {
  meteredAgents, type AgentId, type LimitPool, type LimitWindow, type Limits, type MeteredAgent, type Settings, type Workspace
} from '../../shared/bridge'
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

export const readings = $state<Record<MeteredAgent, Reading>>({
  codex: { loading: false }, antigravity: { loading: false }
})
export const clock = $state({ now: Date.now() })

// Read in the background only for agents that have reported limits before, so
// opening Nimbus doesn't start a CLI you don't use.
const known = new Set((localStorage.getItem(storageKey) ?? '').split(',').filter(Boolean))

function remember(agent: MeteredAgent, reports: boolean) {
  if (known.has(agent) === reports) return
  if (reports) known.add(agent)
  else known.delete(agent)
  localStorage.setItem(storageKey, [...known].join())
}

export function applyLimits(agent: MeteredAgent, result: Limits) {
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

const triedAt = { codex: 0, antigravity: 0 }

async function read(agent: MeteredAgent) {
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
  for (const agent of meteredAgents) {
    if (workspace.launchers[agent].source && Date.now() - (readings[agent].readAt ?? 0) >= age) void read(agent)
  }
}

export function watchLimits(workspace: Workspace) {
  function refresh() {
    clock.now = Date.now()
    if (!document.hasFocus()) return
    for (const agent of meteredAgents) {
      const last = Math.max(triedAt[agent], readings[agent].readAt ?? 0)
      if (known.has(agent) && workspace.launchers[agent].source && clock.now - last >= maxAge) void read(agent)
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

// Antigravity meters its models in separate pools. Only one of them applies to the next message.
export function poolInUse(agent: MeteredAgent, model?: string): LimitPool | undefined {
  const pools = readings[agent].limits?.pools ?? []
  const match = model && pools.find(pool => pool.models.some(name => model.toLowerCase().startsWith(name.toLowerCase())))
  return match || (agent === 'codex' || pools.length === 1 ? pools[0] : undefined)
}

export function agentWindows(agent: MeteredAgent, model?: string) {
  const pool = poolInUse(agent, model)
  // Until a model is known, show the lowest limit instead of implying there's room.
  return pool ? pool.windows : readings[agent].limits?.pools.flatMap(item => item.windows) ?? []
}

export function untilReset(time?: number) {
  if (!time || time <= clock.now) return
  const minutes = Math.ceil((time - clock.now) / minute)
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  if (days) return days + 'd' + (hours % 24 ? ' ' + hours % 24 + 'h' : '')
  if (hours) return hours + 'h' + (minutes % 60 ? ' ' + minutes % 60 + 'm' : '')
  return minutes + 'm'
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
export function limitNotice(agent: MeteredAgent, model: string | undefined, canSwitch: boolean): Notice | undefined {
  const pool = poolInUse(agent, model)
  const item = pool && tightest(pool.windows)
  if (!item || item.left > 20) return
  const limit = (pool.name ?? agents[agent].name) + ' ' + item.label.toLowerCase() + ' limit'
  if (item.left > 0) {
    const reset = untilReset(item.resetsAt)
    return { reached: false, message: item.left + '% left in the ' + limit, detail: reset ? 'Resets in ' + reset : '' }
  }
  const other = meteredAgents.find(id => id !== agent)!
  const room = canSwitch && (tightest(agentWindows(other))?.left ?? 0) > 20
  return {
    reached: true, message: limit + ' reached',
    detail: [
      item.resetsAt && 'Resets ' + resetDay(item.resetsAt) + '.',
      readings[agent].limits?.credits ? 'Credits cover extra use.' : room && agents[other].name + ' has room.'
    ].filter(Boolean).join(' '),
    ...(room && { switchTo: other })
  }
}
