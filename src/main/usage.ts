import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { methods, RequestError } from '@agentclientprotocol/sdk/unstable'
import { z } from 'zod'
import type { AgentId, LimitPool, LimitWindow, Limits } from '../shared/bridge'
import { runAccountAction } from './accounts'
import { connect, initialize } from './acp'
import type { Launch } from './agents'

const exec = promisify(execFile)

// Only numbers, reset times and short names leave the main process. Drop the
// rest of the reply, including descriptions, links and anything about the account.
const name = z.string().trim().min(1).max(60)

function remaining(percent: number) {
  // Don't call a limit reached, or untouched, because of rounding.
  if (percent <= 0) return 0
  return percent >= 100 ? 100 : Math.min(99, Math.max(1, Math.round(percent)))
}

function limitWindow(label: string, percent: number, reset?: string | null): LimitWindow {
  const left = remaining(percent)
  const time = reset ? Date.parse(reset) : NaN
  // An untouched window hasn't started, so any reset time reported for it is a placeholder.
  return left < 100 && time > Date.now() ? { label, left, resetsAt: time } : { label, left }
}

// The Codex and Claude adapters both answer quota/status in this shape.
const quotaStatus = z.object({
  pools: z.array(z.object({
    poolId: z.string(),
    label: name.nullish().catch(undefined),
    state: z.string().nullish(),
    meters: z.array(z.object({
      label: name.nullish().catch(undefined),
      usedPercent: z.number().nullish(),
      window: z.string().nullish(),
      resetsAt: z.string().nullish(),
      remaining: z.number().nullish(),
      unit: z.string().nullish()
    }))
  }))
})

// Name a window by its length. Which slot it arrives in differs between plans.
function windowName(duration?: string | null) {
  const [, count, unit] = /^PT?(\d{1,4})([DHM])$/.exec(duration ?? '') ?? []
  if (!count) return
  if (unit === 'D' && count === '7') return 'Weekly'
  if (unit === 'D' && count === '1') return 'Daily'
  if (unit === 'M') return duration!.startsWith('PT') ? count + '-min' : 'Monthly'
  return count + (unit === 'D' ? '-day' : '-hour')
}

export function parseCodex(value: unknown): Limits {
  const { pools } = quotaStatus.parse(value)
  const limits: LimitPool[] = []
  let credits: number | undefined
  for (const pool of pools) {
    if (pool.poolId === 'credits') {
      const balance = pool.meters.find(meter => meter.unit === 'credits' && meter.remaining != null)?.remaining
      if (balance && balance >= 1 && pool.state === 'available') credits = Math.floor(balance)
      continue
    }
    const windows = pool.meters.flatMap(meter => {
      const label = windowName(meter.window) ?? meter.label
      return label && meter.usedPercent != null ? [limitWindow(label, 100 - meter.usedPercent, meter.resetsAt)] : []
    })
    if (!windows.length) continue
    // The plan's own limits have no name. Extra pools are named after the model they cover.
    if (pool.poolId === 'codex') limits.unshift({ windows, models: [] })
    else limits.push({ name: pool.label ?? pool.poolId.slice(0, 60), windows, models: pool.label ? [pool.label] : [] })
  }
  return limits.length ? { state: 'ready', pools: limits, credits } : { state: 'unsupported' }
}

export function parseClaude(value: unknown): Limits {
  const limits: LimitPool[] = []
  for (const pool of quotaStatus.parse(value).pools) {
    // Extra usage is a spending cap, not a plan limit.
    if (pool.poolId === 'extra_usage') continue
    const windows: LimitWindow[] = []
    for (const meter of pool.meters) {
      const label = windowName(meter.window)
      if (!label || meter.usedPercent == null || windows.some(item => item.label === label)) continue
      windows.push(limitWindow(label, 100 - meter.usedPercent, meter.resetsAt))
    }
    if (!windows.length) continue
    if (pool.poolId === 'plan') limits.unshift({ windows, models: [] })
    else if (pool.label) {
      const model = pool.label.replace(/ weekly$/i, '')
      limits.push({ name: model, windows, models: [model] })
    }
  }
  // The adapter hides a failed read behind an empty reply.
  return limits.length ? { state: 'ready', pools: limits } : { state: 'failed' }
}

const antigravityUsage = z.object({
  status: z.literal('SUCCESS'),
  command: z.object({
    data: z.object({
      groups: z.array(z.object({
        name,
        description: z.string().nullish(),
        buckets: z.array(z.object({
          window: z.string(),
          remaining_fraction: z.number().nullish(),
          reset_time: z.string().nullish()
        })).nullish()
      })).nullish()
    })
  })
})

export function parseAntigravity(value: unknown): Limits {
  const { groups } = antigravityUsage.parse(value).command.data
  const pools = (groups ?? []).flatMap((group): LimitPool[] => {
    const windows = (group.buckets ?? []).flatMap(bucket => {
      const label = bucket.window === 'weekly' ? 'Weekly' : windowName('PT' + bucket.window.toUpperCase())
      return label && bucket.remaining_fraction != null
        ? [{ order: label === 'Weekly' ? 1 : 0, ...limitWindow(label, bucket.remaining_fraction * 100, bucket.reset_time) }] : []
    }).sort((a, b) => a.order - b.order).map(({ order: _, ...item }) => item)
    if (!windows.length) return []
    const short = group.name.replace(/\s+models$/i, '')
    // Every group meters different models. Its description lists them, and its name covers the rest.
    const listed = /models within this group:(.*)/i.exec(group.description ?? '')?.[1].split(',') ?? []
    const models = [...listed, ...short.split(/,| and /)].map(item => item.trim()).filter(item => item && item.length <= 60)
    return [{ name: short, windows, models }]
  })
  // Google hides these limits for accounts that an organization manages.
  return pools.length ? { state: 'ready', pools } : { state: 'unsupported' }
}

async function readQuota(launch: Launch, cwd: string, signal: AbortSignal, claude = false): Promise<Limits> {
  const connection = connect(launch, cwd)
  const options = { cancellationSignal: signal, stopWaitingOnCancel: true }
  try {
    await initialize(connection, signal)
    // Claude Code only reports limits inside a session. This one gets no prompt, tools, hooks,
    // MCP servers or user settings, and leaves no history.
    if (claude) await connection.agent.request(methods.agent.session.new, {
      cwd, mcpServers: [], _meta: { claudeCode: { options: {
        settingSources: [], strictMcpConfig: true, tools: [], persistSession: false, allowDangerouslySkipPermissions: false
      } } }
    }, options)
    return (claude ? parseClaude : parseCodex)(await connection.agent.request('quota/status', {}, options))
  } catch (error) {
    if (error instanceof RequestError) {
      if (error.code === RequestError.authRequired().code) return { state: 'setup' }
      if (error.code === RequestError.methodNotFound('').code) return { state: 'unsupported' }
    }
    throw error
  } finally {
    connection.close()
  }
}

async function readClaude(launch: Launch, cwd: string, signal: AbortSignal): Promise<Limits> {
  const account = await runAccountAction('claude', 'check', launch, cwd, signal)
  if (account === 'subscription') return readQuota(launch, cwd, signal, true)
  if (account === 'setup') return { state: 'setup' }
  // API keys and cloud providers have no plan limits.
  return { state: account === 'api-key' || account === 'cloud' ? 'unsupported' : 'failed' }
}

async function readAntigravity(launch: Launch, cwd: string, signal: AbortSignal): Promise<Limits> {
  const run = (...args: string[]) => {
    const result = exec(launch.file, args, {
      cwd, env: launch.env, signal, windowsHide: true, maxBuffer: 256 * 1024
    })
    result.child.stdin?.end()
    return result
  }
  // An older CLI could take "usage" for a prompt. Asking for help is always safe.
  const help = await run('usage', '--help').catch(() => undefined)
  signal.throwIfAborted()
  if (!help || !/^[ \t]*usage:\s+agy(?:\.exe)?\s+usage(?:\s|$)/im.test(help.stdout + '\n' + help.stderr)) {
    return { state: 'outdated' }
  }
  // Check first, so a background read never opens a sign-in page.
  const account = await runAccountAction('antigravity', 'check', launch, cwd, signal)
  if (account === 'setup') return { state: 'setup' }
  if (account !== 'signed-in') return { state: 'failed' }
  return parseAntigravity(JSON.parse((await run('usage', '--json')).stdout))
}

// Every read uses the user's own CLI and sign-in, and sends no prompt. Claude's
// limits are opt-in, and the caller checks for that. See docs/agents.md.
export async function readLimits(
  agent: AgentId, launch: Launch, cwd: string, cancel: AbortSignal
): Promise<Limits> {
  // Google's service can take more than a minute to answer.
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(agent === 'antigravity' ? 120_000 : 45_000)])
  try {
    signal.throwIfAborted()
    if (agent === 'codex') return await readQuota(launch, cwd, signal)
    return await (agent === 'claude' ? readClaude : readAntigravity)(launch, cwd, signal)
  } catch {
    // Never forward command output or child-process errors over IPC.
    return { state: 'failed' }
  }
}
