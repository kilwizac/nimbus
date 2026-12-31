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

const handoffModes = ['capsule', 'fork', 'cold-read', 'full'] as const satisfies readonly HandoffMode[]
const subagentModes = ['read-only', 'edit'] as const satisfies readonly SubagentMode[]
const targetAgents = [...agentIds, 'claude-terminal'] as const

const subagentId = (description: string) => z.string().trim().min(1).max(300).describe(description)
const timeoutSeconds = z.number().min(5).max(900).default(300).describe('Maximum seconds to wait when wait=true.')
const idArgs = (description: string) => z.object({ id: subagentId(description) })

const spawnArgsSchema = z.object({
  agent: z.enum(agentIds).optional().describe('Provider to run the subagent on. Defaults to the current session agent.'),
  task: z.string().trim().min(1).max(50_000).describe('Self-contained instructions and context for the subagent.'),
  title: z.string().trim().min(1).max(120).optional().describe('Short human-readable label for the subagent card in Nimbus.'),
  mode: z.enum(subagentModes).default('read-only')
    .describe('Use "read-only" for research/reviews (auto-refuses edits) or "edit" for code changes (isolates in a Git worktree by default).'),
  isolateWorktree: z.boolean().optional()
    .describe('Run the subagent in its own Git worktree. Defaults to true for agent-spawned "edit" subagents in Git repositories with a commit, and false for "read-only".'),
  seedDirtyChanges: z.boolean().optional()
    .describe('Copy uncommitted parent changes into the new worktree when isolateWorktree is true. Defaults to true.'),
  wait: z.boolean().default(true)
    .describe('Wait for the subagent turn to finish before returning. Set false to spawn asynchronously for parallel work.'),
  timeoutSeconds
})

const getArgsSchema = z.object({
  id: subagentId('Subagent ID returned by nimbus_spawn_subagent or nimbus_list_subagents.'),
  wait: z.boolean().default(false).describe('If true, wait for an active subagent turn to finish before returning.'),
  timeoutSeconds
})

const messageArgsSchema = z.object({
  id: subagentId('Subagent ID to message.'),
  message: z.string().trim().min(1).max(50_000).describe('Follow-up instruction or feedback for the subagent.'),
  wait: z.boolean().default(true).describe('Wait for the subagent turn to complete before returning.'),
  timeoutSeconds
})

const cancelArgsSchema = idArgs('Subagent ID to cancel.')
const applyArgsSchema = idArgs('Subagent ID whose worktree changes should be applied.')

const suggestHandoffArgsSchema = z.object({
  goal: z.string().trim().min(1).max(4_000).describe('Clear next goal for the handed-off session.'),
  reason: z.string().trim().min(1).max(2_000).describe('Brief rationale explaining why a handoff helps right now.'),
  targetAgent: z.enum(targetAgents).optional().describe('Recommended target agent.'),
  mode: z.enum(handoffModes).optional().describe('Recommended handoff mode (capsule, fork, cold-read, or full).'),
  isolateWorktree: z.boolean().optional().describe('Suggest isolating the handed-off session in a new Git worktree.'),
  seedDirtyChanges: z.boolean().optional().describe('Suggest copying uncommitted changes into the isolated worktree.'),
  brief: z.string().trim().max(20_000).optional().describe('Optional drafted handoff brief in Markdown.')
})

export type SpawnSubagentToolArgs = z.infer<typeof spawnArgsSchema>
export type GetSubagentToolArgs = z.infer<typeof getArgsSchema>
export type MessageSubagentToolArgs = z.infer<typeof messageArgsSchema>
export type CancelSubagentToolArgs = z.infer<typeof cancelArgsSchema>
export type ApplySubagentToolArgs = z.infer<typeof applyArgsSchema>
export type SuggestHandoffToolArgs = z.infer<typeof suggestHandoffArgsSchema>

export interface NimbusMcpToolHandlers {
  spawnSubagent(ctx: McpSessionContext, args: SpawnSubagentToolArgs): Promise<unknown>
  listSubagents(ctx: McpSessionContext): Promise<unknown>
  getSubagent(ctx: McpSessionContext, args: GetSubagentToolArgs): Promise<unknown>
  messageSubagent(ctx: McpSessionContext, args: MessageSubagentToolArgs): Promise<unknown>
  cancelSubagent(ctx: McpSessionContext, args: CancelSubagentToolArgs): Promise<unknown>
  applySubagent(ctx: McpSessionContext, args: ApplySubagentToolArgs): Promise<unknown>
  suggestHandoff(ctx: McpSessionContext, args: SuggestHandoffToolArgs): Promise<unknown>
}

const toInputSchema = (schema: z.ZodType) => {
  const { $schema: _, ...json } = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>
  return { ...json, additionalProperties: false }
}

const defineTool = <S extends z.ZodType>(
  name: string,
  description: string,
  schema: S,
  call: (handlers: NimbusMcpToolHandlers, ctx: McpSessionContext, args: z.infer<S>) => Promise<unknown>
) => ({
  spec: { name, description, inputSchema: toInputSchema(schema) },
  invoke: (handlers: NimbusMcpToolHandlers, ctx: McpSessionContext, raw: unknown) => call(handlers, ctx, schema.parse(raw))
})

const TOOL_TABLE = [
  defineTool(
    'nimbus_spawn_subagent',
    'Spawn a Nimbus-managed subagent (Codex, Claude, or Antigravity) to perform a focused task in this project or an isolated Git worktree. Use wait=false to fan out multiple subagents in parallel and check them later with nimbus_get_subagent or nimbus_list_subagents.',
    spawnArgsSchema,
    (h, ctx, args) => h.spawnSubagent(ctx, args)
  ),
  defineTool(
    'nimbus_list_subagents',
    'List all managed and native subagents associated with the current Nimbus thread, including their status, branch, touched files, and result preview.',
    z.object({}),
    (h, ctx) => h.listSubagents(ctx)
  ),
  defineTool(
    'nimbus_get_subagent',
    'Read full status, result, touched files, and worktree diff summary for a subagent in the current thread. Pass wait=true to block until a running subagent finishes.',
    getArgsSchema,
    (h, ctx, args) => h.getSubagent(ctx, args)
  ),
  defineTool(
    'nimbus_message_subagent',
    'Send a follow-up instruction to an existing managed subagent in this thread (steers mid-turn if supported, otherwise starts a new turn).',
    messageArgsSchema,
    (h, ctx, args) => h.messageSubagent(ctx, args)
  ),
  defineTool(
    'nimbus_cancel_subagent',
    'Cancel an active managed or native subagent in the current thread.',
    cancelArgsSchema,
    (h, ctx, args) => h.cancelSubagent(ctx, args)
  ),
  defineTool(
    'nimbus_apply_subagent',
    'Apply an idle subagent’s isolated Git worktree edits back into the parent project using Nimbus’s atomic 3-way merge. Reports conflicts without modifying files if any overlap.',
    applyArgsSchema,
    (h, ctx, args) => h.applySubagent(ctx, args)
  ),
  defineTool(
    'nimbus_suggest_handoff',
    'Propose handing off the current thread to another agent or fresh session. Surfaces a consent card in Nimbus for the user to review, edit, or dismiss — never executes without user approval.',
    suggestHandoffArgsSchema,
    (h, ctx, args) => h.suggestHandoff(ctx, args)
  )
]

export const NIMBUS_MCP_TOOLS = TOOL_TABLE.map(entry => entry.spec)
const TOOL_DISPATCH = new Map(TOOL_TABLE.map(entry => [entry.spec.name, entry.invoke]))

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
        const entry = this.sessions.get(token)
        if (entry) entry.ctx = { ...entry.ctx, ...patch }
      },
      dispose: () => {
        this.sessions.delete(token)
      }
    }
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
    const toolError = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true })
    if (!this.handlers) return toolError('Nimbus orchestration handlers are unavailable.')
    if (!params || typeof params !== 'object') return toolError('Missing tool call parameters.')
    const { name, arguments: rawArgs } = params as { name?: unknown; arguments?: unknown }
    if (typeof name !== 'string') return toolError('Tool name must be a string.')
    const invoke = TOOL_DISPATCH.get(name)
    if (!invoke) return toolError(`Unknown tool: ${name}`)
    const argsObj = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}

    try {
      const data = await invoke(this.handlers, ctx, argsObj)
      return {
        content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }]
      }
    } catch (error) {
      return toolError(
        error instanceof z.ZodError
          ? 'Invalid arguments: ' + formatZodError(error)
          : error instanceof Error ? error.message : 'Tool call failed.'
      )
    }
  }
}
