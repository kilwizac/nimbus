import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import type { McpServer } from '@agentclientprotocol/sdk/unstable'
import { z } from 'zod'
import { agentIds, type AgentId, type HandoffMode, type SubagentMode } from '../shared/bridge'
import type { SessionMcpCapabilities } from './session'

const MAX_BODY_BYTES = 2 * 1024 * 1024
const DEFAULT_PROTOCOL_VERSION = '2025-03-26'
const MCP_PATH = '/mcp'

export interface McpSessionContext {
  sessionId: string
  threadId: string
  agent: AgentId
  project: string
  depth: number
  readOnly?: boolean
}

export interface SpawnSubagentToolArgs {
  agent?: AgentId
  task: string
  title?: string
  mode: SubagentMode
  isolateWorktree?: boolean
  seedDirtyChanges?: boolean
  wait: boolean
  timeoutSeconds: number
}

export interface GetSubagentToolArgs {
  id: string
  wait: boolean
  timeoutSeconds: number
}

export interface MessageSubagentToolArgs {
  id: string
  message: string
  wait: boolean
  timeoutSeconds: number
}

export interface CancelSubagentToolArgs {
  id: string
}

export interface ApplySubagentToolArgs {
  id: string
}

export interface SuggestHandoffToolArgs {
  goal: string
  reason: string
  targetAgent?: AgentId | 'claude-terminal'
  mode?: HandoffMode
  isolateWorktree?: boolean
  seedDirtyChanges?: boolean
  brief?: string
}

export interface NimbusMcpToolHandlers {
  spawnSubagent(ctx: McpSessionContext, args: SpawnSubagentToolArgs): Promise<unknown>
  listSubagents(ctx: McpSessionContext): Promise<unknown>
  getSubagent(ctx: McpSessionContext, args: GetSubagentToolArgs): Promise<unknown>
  messageSubagent(ctx: McpSessionContext, args: MessageSubagentToolArgs): Promise<unknown>
  cancelSubagent(ctx: McpSessionContext, args: CancelSubagentToolArgs): Promise<unknown>
  applySubagent(ctx: McpSessionContext, args: ApplySubagentToolArgs): Promise<unknown>
  suggestHandoff(ctx: McpSessionContext, args: SuggestHandoffToolArgs): Promise<unknown>
}

const handoffModes = ['capsule', 'fork', 'cold-read', 'full'] as const
const subagentModes = ['read-only', 'edit'] as const

const spawnArgsSchema = z.object({
  agent: z.enum(agentIds).optional(),
  task: z.string().trim().min(1).max(50_000),
  title: z.string().trim().min(1).max(120).optional(),
  mode: z.enum(subagentModes).default('read-only'),
  isolateWorktree: z.boolean().optional(),
  seedDirtyChanges: z.boolean().optional(),
  wait: z.boolean().default(true),
  timeoutSeconds: z.number().min(5).max(900).default(300)
})

const getArgsSchema = z.object({
  id: z.string().trim().min(1).max(300),
  wait: z.boolean().default(false),
  timeoutSeconds: z.number().min(5).max(900).default(300)
})

const messageArgsSchema = z.object({
  id: z.string().trim().min(1).max(300),
  message: z.string().trim().min(1).max(50_000),
  wait: z.boolean().default(true),
  timeoutSeconds: z.number().min(5).max(900).default(300)
})

const idArgsSchema = z.object({
  id: z.string().trim().min(1).max(300)
})

const suggestHandoffArgsSchema = z.object({
  goal: z.string().trim().min(1).max(4_000),
  reason: z.string().trim().min(1).max(2_000),
  targetAgent: z.union([z.enum(agentIds), z.literal('claude-terminal')]).optional(),
  mode: z.enum(handoffModes).optional(),
  isolateWorktree: z.boolean().optional(),
  seedDirtyChanges: z.boolean().optional(),
  brief: z.string().trim().max(20_000).optional()
})

export const NIMBUS_MCP_TOOLS = [
  {
    name: 'nimbus_spawn_subagent',
    description: 'Spawn a Nimbus-managed subagent (Codex, Claude, or Antigravity) to perform a focused task in this project or an isolated Git worktree. Use wait=false to fan out multiple subagents in parallel and check them later with nimbus_get_subagent or nimbus_list_subagents.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: {
          type: 'string',
          enum: [...agentIds],
          description: 'Provider to run the subagent on. Defaults to the current session agent.'
        },
        task: {
          type: 'string',
          description: 'Self-contained instructions and context for the subagent.'
        },
        title: {
          type: 'string',
          description: 'Short human-readable label for the subagent card in Nimbus.'
        },
        mode: {
          type: 'string',
          enum: [...subagentModes],
          default: 'read-only',
          description: 'Use "read-only" for research/reviews (auto-refuses edits) or "edit" for code changes (isolates in a Git worktree by default).'
        },
        isolateWorktree: {
          type: 'boolean',
          description: 'Run the subagent in its own Git worktree. Defaults to true for agent-spawned "edit" subagents in Git repositories with a commit, and false for "read-only".'
        },
        seedDirtyChanges: {
          type: 'boolean',
          description: 'Copy uncommitted parent changes into the new worktree when isolateWorktree is true. Defaults to true.'
        },
        wait: {
          type: 'boolean',
          default: true,
          description: 'Wait for the subagent turn to finish before returning. Set false to spawn asynchronously for parallel work.'
        },
        timeoutSeconds: {
          type: 'number',
          minimum: 5,
          maximum: 900,
          default: 300,
          description: 'Maximum seconds to wait when wait=true.'
        }
      },
      required: ['task'],
      additionalProperties: false
    }
  },
  {
    name: 'nimbus_list_subagents',
    description: 'List all managed and native subagents associated with the current Nimbus thread, including their status, branch, touched files, and result preview.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'nimbus_get_subagent',
    description: 'Read full status, result, touched files, and worktree diff summary for a subagent in the current thread. Pass wait=true to block until a running subagent finishes.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Subagent ID returned by nimbus_spawn_subagent or nimbus_list_subagents.' },
        wait: { type: 'boolean', default: false, description: 'If true, wait for an active subagent turn to finish before returning.' },
        timeoutSeconds: { type: 'number', minimum: 5, maximum: 900, default: 300, description: 'Maximum seconds to wait when wait=true.' }
      },
      required: ['id'],
      additionalProperties: false
    }
  },
  {
    name: 'nimbus_message_subagent',
    description: 'Send a follow-up instruction to an existing managed subagent in this thread (steers mid-turn if supported, otherwise starts a new turn).',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Subagent ID to message.' },
        message: { type: 'string', description: 'Follow-up instruction or feedback for the subagent.' },
        wait: { type: 'boolean', default: true, description: 'Wait for the subagent turn to complete before returning.' },
        timeoutSeconds: { type: 'number', minimum: 5, maximum: 900, default: 300, description: 'Maximum seconds to wait when wait=true.' }
      },
      required: ['id', 'message'],
      additionalProperties: false
    }
  },
  {
    name: 'nimbus_cancel_subagent',
    description: 'Cancel an active managed or native subagent in the current thread.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Subagent ID to cancel.' }
      },
      required: ['id'],
      additionalProperties: false
    }
  },
  {
    name: 'nimbus_apply_subagent',
    description: 'Apply an idle subagent’s isolated Git worktree edits back into the parent project using Nimbus’s atomic 3-way merge. Reports conflicts without modifying files if any overlap.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Subagent ID whose worktree changes should be applied.' }
      },
      required: ['id'],
      additionalProperties: false
    }
  },
  {
    name: 'nimbus_suggest_handoff',
    description: 'Propose handing off the current thread to another agent or fresh session. Surfaces a consent card in Nimbus for the user to review, edit, or dismiss — never executes without user approval.',
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'Clear next goal for the handed-off session.' },
        reason: { type: 'string', description: 'Brief rationale explaining why a handoff helps right now.' },
        targetAgent: {
          type: 'string',
          enum: [...agentIds, 'claude-terminal'],
          description: 'Recommended target agent.'
        },
        mode: {
          type: 'string',
          enum: [...handoffModes],
          description: 'Recommended handoff mode (capsule, fork, cold-read, or full).'
        },
        isolateWorktree: { type: 'boolean', description: 'Suggest isolating the handed-off session in a new Git worktree.' },
        seedDirtyChanges: { type: 'boolean', description: 'Suggest copying uncommitted changes into the isolated worktree.' },
        brief: { type: 'string', description: 'Optional drafted handoff brief in Markdown.' }
      },
      required: ['goal', 'reason'],
      additionalProperties: false
    }
  }
] as const

const SERVER_INSTRUCTIONS = [
  'Nimbus exposes orchestration tools for spawning cross-provider subagents and proposing session handoffs.',
  'Use nimbus_spawn_subagent with mode="read-only" for parallel research or independent reviews, and mode="edit" (isolated in a Git worktree by default) for delegated code changes.',
  'Use nimbus_suggest_handoff when another provider or a fresh session is better suited for the next phase; the user approves every handoff.'
].join(' ')

interface RegisteredSession {
  digest: Buffer
  ctx: McpSessionContext
}

interface JsonRpcRequest {
  jsonrpc: string
  id?: string | number | null
  method: string
  params?: unknown
}

export function resolveBridgePath(): string | undefined {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  const candidates = [
    resolve(import.meta.dirname, '../../resources/nimbus-mcp-bridge.mjs'),
    ...(resourcesPath ? [
      join(resourcesPath, 'resources', 'nimbus-mcp-bridge.mjs'),
      join(resourcesPath, 'app', 'resources', 'nimbus-mcp-bridge.mjs'),
      join(resourcesPath, 'nimbus-mcp-bridge.mjs')
    ] : []),
    resolve(process.cwd(), 'resources/nimbus-mcp-bridge.mjs')
  ]
  return candidates.find(path => existsSync(path))
}

function sendJson(res: ServerResponse, status: number, payload: unknown, close = false) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...(close && { Connection: 'close' })
  })
  res.end(body)
}

const MAX_DRAIN_BYTES = 8 * 1024 * 1024
const DRAIN_TIMEOUT_MS = 500

function drainAndRejectTooLarge(req: IncomingMessage, initialSize = 0): Promise<never> {
  const err = Object.assign(new Error('Request body exceeds 2 MB limit.'), { status: 413 })
  if (req.complete || req.readableEnded) return Promise.reject(err)
  return new Promise<never>((_resolve, reject) => {
    let drained = initialSize
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      req.removeListener('data', onData)
      req.removeListener('end', finish)
      req.removeListener('close', finish)
      req.removeListener('error', finish)
      reject(err)
    }
    const onData = (chunk: Buffer) => {
      drained += chunk.length
      if (drained > MAX_DRAIN_BYTES) finish()
    }
    const timer = setTimeout(finish, DRAIN_TIMEOUT_MS)
    timer.unref?.()
    req.on('data', onData)
    req.once('end', finish)
    req.once('close', finish)
    req.once('error', finish)
    req.resume()
  })
}

function readBody(req: IncomingMessage): Promise<string> {
  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return drainAndRejectTooLarge(req, 0)
  }
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    let size = 0
    let failed = false
    const onData = (chunk: Buffer) => {
      if (failed) return
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        failed = true
        chunks.length = 0
        req.removeListener('data', onData)
        req.removeListener('end', onEnd)
        req.removeListener('error', onError)
        drainAndRejectTooLarge(req, size).catch(rejectBody)
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      if (!failed) resolveBody(Buffer.concat(chunks).toString('utf8'))
    }
    const onError = (error: Error) => {
      if (!failed) {
        failed = true
        rejectBody(error)
      }
    }
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

function formatZodError(error: z.ZodError) {
  return error.issues.map(issue => `${issue.path.join('.') || 'arguments'}: ${issue.message}`).join('; ')
}

export class NimbusMcpServer {
  private server?: Server
  private starting?: Promise<string>
  private _url?: string
  private generation = 0
  private sessions = new Map<string, RegisteredSession>()
  private handlers?: NimbusMcpToolHandlers

  constructor(handlers?: NimbusMcpToolHandlers) {
    this.handlers = handlers
  }

  get url(): string | undefined {
    return this._url
  }

  get running(): boolean {
    return !!this._url && !!this.server?.listening
  }

  setHandlers(handlers: NimbusMcpToolHandlers) {
    this.handlers = handlers
  }

  async start(): Promise<string> {
    if (this._url && this.server?.listening) return this._url
    if (this.starting) return this.starting
    const gen = this.generation
    this.starting = new Promise<string>((resolveStart, rejectStart) => {
      const server = createServer((req, res) => {
        void this.handleRequest(req, res)
      })
      server.once('error', error => {
        if (this.generation === gen) this.starting = undefined
        rejectStart(error)
      })
      server.listen(0, '127.0.0.1', () => {
        if (this.generation !== gen) {
          server.close()
          server.closeAllConnections?.()
          rejectStart(new Error('Nimbus MCP server closed while starting.'))
          return
        }
        const address = server.address() as AddressInfo | null
        if (!address || typeof address === 'string') {
          this.starting = undefined
          server.close()
          rejectStart(new Error('Could not bind Nimbus MCP server.'))
          return
        }
        this.server = server
        this._url = `http://127.0.0.1:${address.port}${MCP_PATH}`
        this.starting = undefined
        resolveStart(this._url)
      })
    })
    return this.starting
  }

  registerSession(ctx: McpSessionContext): {
    token: string
    update: (patch: Partial<McpSessionContext>) => void
    dispose: () => void
  } {
    const token = randomBytes(32).toString('hex')
    const digest = createHash('sha256').update(token).digest()
    this.sessions.set(token, { digest, ctx: { ...ctx } })
    return {
      token,
      update: patch => {
        this.updateSession(token, patch)
      },
      dispose: () => {
        this.sessions.delete(token)
      }
    }
  }

  updateSession(token: string, patch: Partial<McpSessionContext>): boolean {
    const entry = this.sessions.get(token)
    if (!entry) return false
    entry.ctx = { ...entry.ctx, ...patch }
    return true
  }

  revokeSession(token: string) {
    this.sessions.delete(token)
  }

  serverConfigFor(token: string, mcpCapabilities?: Partial<SessionMcpCapabilities>): McpServer | undefined {
    if (!this._url) return undefined
    if (mcpCapabilities?.http) {
      return {
        type: 'http',
        name: 'nimbus',
        url: this._url,
        headers: [{ name: 'Authorization', value: `Bearer ${token}` }]
      }
    }
    const bridgePath = resolveBridgePath()
    if (!bridgePath) return undefined
    // ACP v1 McpServerStdio MUST omit the `type` field.
    return {
      name: 'nimbus',
      command: process.execPath,
      args: [bridgePath],
      env: [
        { name: 'NIMBUS_MCP_URL', value: this._url },
        { name: 'NIMBUS_MCP_TOKEN', value: token },
        ...(process.versions.electron ? [{ name: 'ELECTRON_RUN_AS_NODE', value: '1' }] : [])
      ]
    }
  }

  async close(): Promise<void> {
    this.generation++
    this.sessions.clear()
    this._url = undefined
    const server = this.server
    this.server = undefined
    this.starting = undefined
    if (!server) return
    await new Promise<void>(resolveClose => {
      server.close(() => resolveClose())
      server.closeAllConnections?.()
    })
  }

  private authenticate(header?: string): McpSessionContext | undefined {
    if (!header) return undefined
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim())
    if (!match) return undefined
    const presented = createHash('sha256').update(match[1]).digest()
    let matched: McpSessionContext | undefined
    for (const entry of this.sessions.values()) {
      if (timingSafeEqual(presented, entry.digest)) matched = entry.ctx
    }
    return matched
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse) {
    const pathname = (req.url ?? '/').split('?', 1)[0]
    if (pathname !== MCP_PATH) {
      sendJson(res, 404, { error: 'Not found' })
      return
    }

    const ctx = this.authenticate(req.headers.authorization)
    if (!ctx) {
      sendJson(res, 401, { error: 'Unauthorized' })
      return
    }

    if (req.method === 'GET') {
      res.writeHead(405, { Allow: 'POST, DELETE' })
      res.end()
      return
    }
    if (req.method === 'DELETE') {
      res.writeHead(204)
      res.end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST, DELETE' })
      res.end()
      return
    }

    let rawBody: string
    try {
      rawBody = await readBody(req)
    } catch (error) {
      const status = (error as { status?: number })?.status === 413 ? 413 : 400
      sendJson(res, status, {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: error instanceof Error ? error.message : 'Could not read request body.' }
      }, status === 413)
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(rawBody)
    } catch {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendJson(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } })
      return
    }

    const message = parsed as Partial<JsonRpcRequest>
    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
      sendJson(res, 400, {
        jsonrpc: '2.0',
        id: message.id ?? null,
        error: { code: -32600, message: 'Invalid Request' }
      })
      return
    }

    const isNotification = !Object.hasOwn(message, 'id') || message.id === undefined
    if (isNotification) {
      res.writeHead(202)
      res.end()
      return
    }

    const id = message.id!
    try {
      const result = await this.dispatchRpc(ctx, message.method, message.params)
      sendJson(res, 200, { jsonrpc: '2.0', id, result })
    } catch (error) {
      const rpcError = error as { code?: number; message?: string }
      const code = typeof rpcError?.code === 'number' ? rpcError.code : -32603
      const msg = error instanceof Error ? error.message : 'Internal error'
      sendJson(res, 200, { jsonrpc: '2.0', id, error: { code, message: msg } })
    }
  }

  private async dispatchRpc(ctx: McpSessionContext, method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'initialize': {
        const requested = params && typeof params === 'object' && 'protocolVersion' in params
          && typeof (params as { protocolVersion?: unknown }).protocolVersion === 'string'
          ? (params as { protocolVersion: string }).protocolVersion
          : DEFAULT_PROTOCOL_VERSION
        return {
          protocolVersion: requested || DEFAULT_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'nimbus', version: '0.3.0' },
          instructions: SERVER_INSTRUCTIONS
        }
      }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: NIMBUS_MCP_TOOLS }
      case 'tools/call':
        return this.dispatchToolCall(ctx, params)
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 })
    }
  }

  private async dispatchToolCall(ctx: McpSessionContext, params: unknown) {
    if (!this.handlers) {
      return { content: [{ type: 'text', text: 'Nimbus orchestration handlers are unavailable.' }], isError: true }
    }
    if (!params || typeof params !== 'object') {
      return { content: [{ type: 'text', text: 'Missing tool call parameters.' }], isError: true }
    }
    const { name, arguments: rawArgs } = params as { name?: unknown; arguments?: unknown }
    if (typeof name !== 'string') {
      return { content: [{ type: 'text', text: 'Tool name must be a string.' }], isError: true }
    }
    const argsObj = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}

    try {
      let data: unknown
      switch (name) {
        case 'nimbus_spawn_subagent':
          data = await this.handlers.spawnSubagent(ctx, spawnArgsSchema.parse(argsObj))
          break
        case 'nimbus_list_subagents':
          data = await this.handlers.listSubagents(ctx)
          break
        case 'nimbus_get_subagent':
          data = await this.handlers.getSubagent(ctx, getArgsSchema.parse(argsObj))
          break
        case 'nimbus_message_subagent':
          data = await this.handlers.messageSubagent(ctx, messageArgsSchema.parse(argsObj))
          break
        case 'nimbus_cancel_subagent':
          data = await this.handlers.cancelSubagent(ctx, idArgsSchema.parse(argsObj))
          break
        case 'nimbus_apply_subagent':
          data = await this.handlers.applySubagent(ctx, idArgsSchema.parse(argsObj))
          break
        case 'nimbus_suggest_handoff':
          data = await this.handlers.suggestHandoff(ctx, suggestHandoffArgsSchema.parse(argsObj))
          break
        default:
          return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true }
      }
      return {
        content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }]
      }
    } catch (error) {
      const text = error instanceof z.ZodError
        ? 'Invalid arguments: ' + formatZodError(error)
        : error instanceof Error ? error.message : 'Tool call failed.'
      return { content: [{ type: 'text', text }], isError: true }
    }
  }
}
