// Mock ACP v1 peer exercising Nimbus MCP (HTTP & stdio bridge), managed subagents,
// native ACP RFD subagents, read-only/plan modes, steering, and session/fork with cursorId + worktree cwd.
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { emitUpdate as emit, say as sayChunk, send, serveAcp } from './acp-peer.mjs'

const logFile = process.env.LOG_FILE || ''
const mcpTransport = process.env.MCP_TRANSPORT || 'http' // 'http' | 'stdio' | 'none'
const canSystemPrompt = process.env.CAN_SYSTEM_PROMPT !== '0'
const canFork = process.env.CAN_FORK !== '0'
const canSteer = process.env.CAN_STEER === '1'
const modePreset = process.env.MODE_PRESET || 'codex' // 'codex' | 'claude' | 'unrestricted'
const behavior = process.env.BEHAVIOR || 'echo'

const rootSessionId = `acp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
let currentCwd = process.cwd()
let receivedMcpServers = []
let receivedSystemPrompt = ''
let pendingPromptId = null
let pendingPermAction = null
let activeNativeChild = null

const record = entry => { if (logFile) appendFileSync(logFile, JSON.stringify(entry) + '\n') }
const emitUpdate = (update, sessionId = rootSessionId) => emit(sessionId, update)
const say = (text, sessionId = rootSessionId) => sayChunk(sessionId, text)
const endTurn = id => send({ id, result: { stopReason: 'end_turn' } })
const reply = (id, text) => { say(text); endTurn(id) }

const PERM_OPTIONS = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
]

const MODE_PRESETS = {
  claude: {
    currentModeId: 'acceptEdits',
    availableModes: [
      { id: 'acceptEdits', name: 'Accept edits' },
      { id: 'default', name: 'Manual' },
      { id: 'plan', name: 'Plan' }
    ]
  },
  unrestricted: { currentModeId: 'auto', availableModes: [{ id: 'auto', name: 'Auto' }] },
  codex: {
    currentModeId: 'ask',
    availableModes: [{ id: 'ask', name: 'Ask' }, { id: 'read-only', name: 'Read-only' }]
  }
}

const BEHAVIOR_REPLIES = {
  'distill-json': '```json\n' + JSON.stringify({
    objective: 'Distilled auth hardening objective',
    brief: '## Current state\nAuth token check hardened.\n\n## Next step\nAdd edge-case tests.',
    decisions: ['Use constant-time comparison'],
    negativeSpace: ['Avoid local bypass flag'],
    openQuestions: ['Should expired tokens emit metrics?']
  }) + '\n```',
  'distill-markdown': '## Distilled Brief\nPlain Markdown fallback without JSON.',
  'audit-safe': 'VERDICT: SAFE — read-only inspection only.'
}

const modesForPreset = () => MODE_PRESETS[modePreset] ?? MODE_PRESETS.codex

async function callMcpTool(server, name, args) {
  if (server.type === 'http') {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' }
    for (const h of server.headers ?? []) headers[h.name] = h.value
    const res = await fetch(server.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: Math.random().toString(36).slice(2),
        method: 'tools/call',
        params: { name, arguments: args }
      })
    })
    return JSON.parse(await res.text())
  }

  // Stdio MCP server (McpServerStdio has NO `type` field).
  const env = { ...process.env }
  for (const item of server.env ?? []) env[item.name] = item.value
  const child = spawn(server.command, server.args ?? [], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  const lines = createInterface({ input: child.stdout })
  const nextLine = () => new Promise((resolve, reject) => {
    const onLine = line => { cleanup(); resolve(line) }
    const onClose = () => { cleanup(); reject(new Error('Stdio bridge closed early')) }
    const cleanup = () => { lines.off('line', onLine); child.off('close', onClose) }
    lines.once('line', onLine)
    child.once('close', onClose)
  })
  try {
    child.stdin.write(JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args }
    }) + '\n')
    return JSON.parse(await nextLine())
  } finally {
    child.stdin.end()
    child.kill()
  }
}

function promptTextFrom(blocks) {
  return (blocks ?? [])
    .map(b => b.type === 'text' ? b.text : b.type === 'resource' && 'text' in b.resource ? b.resource.text : '')
    .filter(Boolean)
    .join('\n')
}

function userInstructionFrom(blocks) {
  const last = blocks?.at(-1)
  return last?.type === 'text' ? last.text : promptTextFrom(blocks)
}

function startNativeSubagent(id, {
  childId, toolCallId, spawnTitle, title, description, childTool, childText, usage, parentText, postTurnPerm
}) {
  activeNativeChild = childId
  emitUpdate({
    sessionUpdate: 'tool_call',
    toolCallId,
    title: spawnTitle,
    status: 'in_progress',
    content: [{ type: 'session', sessionId: childId }]
  })
  emitUpdate({
    sessionUpdate: 'subagent_update',
    sessionId: childId,
    title,
    ...(description && { description }),
    capabilities: { cancel: {} },
    state: { state: 'running' },
    cwd: currentCwd
  })
  if (childTool) emitUpdate({ sessionUpdate: 'tool_call', status: 'completed', ...childTool }, childId)
  if (childText) say(childText, childId)
  if (usage) emitUpdate({ sessionUpdate: 'usage_update', ...usage }, childId)
  if (parentText) say(parentText)
  endTurn(id)

  if (postTurnPerm) {
    setTimeout(() => {
      emitUpdate({ sessionUpdate: 'subagent_update', sessionId: childId, state: { state: 'requires_action' } })
      send({
        id: 'native-perm-1',
        method: 'session/request_permission',
        params: { sessionId: childId, toolCall: postTurnPerm, options: PERM_OPTIONS }
      })
    }, 30)
  }
}

async function handlePrompt(id, params) {
  const fullText = promptTextFrom(params.prompt)
  const instruction = userInstructionFrom(params.prompt)
  record({
    event: 'prompt',
    sessionId: params.sessionId,
    instruction,
    hasBriefTag: fullText.includes('<subagent_brief>'),
    hasHandoffReturn: fullText.includes('<handoff_return>'),
    cwd: currentCwd
  })

  if (behavior in BEHAVIOR_REPLIES) return reply(id, BEHAVIOR_REPLIES[behavior])

  if (behavior === 'hang' || instruction === 'slow-wait') {
    pendingPromptId = id
    emitUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: behavior === 'hang' ? 'hang-1' : 'slow-1',
      title: behavior === 'hang' ? 'Waiting indefinitely' : 'Long running check',
      status: 'in_progress'
    })
    return
  }

  if (instruction.startsWith('mcp:')) {
    const actions = JSON.parse(instruction.slice(4))
    const nimbusServer = receivedMcpServers.find(s => s.name === 'nimbus')
    if (!nimbusServer) return reply(id, JSON.stringify({ error: 'no-nimbus-mcp' }))
    const results = []
    for (const action of actions) {
      const args = { ...action.arguments }
      // Allow referencing previous step's returned id via "$prevId"
      if (args.id === '$prevId') {
        const prev = results.at(-1)
        const parsed = prev?.result?.content?.[0]?.text ? JSON.parse(prev.result.content[0].text) : undefined
        args.id = parsed?.id
      }
      results.push(await callMcpTool(nimbusServer, action.name, args))
    }
    return reply(id, JSON.stringify(results))
  }

  if (instruction.startsWith('edit-file:')) {
    const [, relPath, ...rest] = instruction.split(':')
    const content = rest.join(':')
    const fullPath = join(currentCwd, relPath)
    mkdirSync(dirname(fullPath), { recursive: true })
    emitUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'edit-' + relPath,
      title: `Edit ${relPath}`,
      kind: 'edit',
      status: 'in_progress',
      locations: [{ path: relPath }]
    })
    writeFileSync(fullPath, content, 'utf8')
    emitUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'edit-' + relPath,
      status: 'completed',
      locations: [{ path: relPath }],
      content: [{ type: 'diff', path: relPath, oldText: '', newText: content }]
    })
    return reply(id, `Edited ${relPath}`)
  }

  if (instruction.startsWith('ask-permission:')) {
    const [, relPath, ...rest] = instruction.split(':')
    const content = rest.join(':')
    pendingPromptId = id
    pendingPermAction = { relPath, content }
    const toolCall = {
      toolCallId: 'perm-edit-1',
      title: `Write ${relPath}`,
      kind: 'edit',
      locations: [{ path: relPath }],
      content: [{ type: 'diff', path: relPath, oldText: '', newText: content }]
    }
    emitUpdate({ sessionUpdate: 'tool_call', status: 'in_progress', ...toolCall })
    send({
      id: 'perm-req-1',
      method: 'session/request_permission',
      params: { sessionId: params.sessionId, toolCall, options: PERM_OPTIONS }
    })
    return
  }

  if (instruction === 'native-subagent') {
    return startNativeSubagent(id, {
      childId: 'native-child-1',
      toolCallId: 'spawn-native-1',
      spawnTitle: 'Delegate to native explorer',
      title: 'Native Explorer',
      description: 'Inspect auth module',
      childTool: { toolCallId: 'native-tool-1', title: 'Read src/native.ts', locations: [{ path: 'src/native.ts' }] },
      childText: 'Native child scanned src/native.ts. ',
      usage: { used: 500, size: 10000 },
      parentText: 'Spawned native explorer in background.',
      postTurnPerm: { toolCallId: 'native-perm-tool', title: 'Run native verification', kind: 'execute', rawInput: { command: 'pnpm test' } }
    })
  }

  if (instruction === 'native-cancel') {
    return startNativeSubagent(id, {
      childId: 'native-child-cancel',
      toolCallId: 'spawn-native-cancel',
      spawnTitle: 'Background native task',
      title: 'Cancellable Native Worker'
    })
  }

  if (instruction === 'native-ui-cancel') {
    return startNativeSubagent(id, {
      childId: 'native-ui-scanner-1',
      toolCallId: 'spawn-native-scanner',
      spawnTitle: 'Delegate native scan',
      title: 'Native Code Scanner',
      description: 'Scan repository files for security issues',
      childTool: { toolCallId: 'native-scan-tool', title: 'Read src/scanner.ts', locations: [{ path: 'src/scanner.ts' }] },
      childText: 'Scanning repository files for security issues...',
      parentText: 'Started native code scanner.'
    })
  }

  const meta = []
  if (receivedSystemPrompt) meta.push(`sys:${receivedSystemPrompt.slice(0, 40)}`)
  if (fullText.includes('<subagent_brief>')) meta.push('brief-fallback')
  reply(id, `Echo(${instruction})${meta.length ? ' [' + meta.join(',') + ']' : ''}`)
}

await serveAcp(msg => {
  if (msg.result && msg.id === 'perm-req-1') {
    record({ event: 'perm-result', outcome: msg.result.outcome })
    const allowed = msg.result.outcome?.outcome === 'selected' && msg.result.outcome?.optionId === 'allow'
    if (allowed && pendingPermAction) {
      const fullPath = join(currentCwd, pendingPermAction.relPath)
      mkdirSync(dirname(fullPath), { recursive: true })
      writeFileSync(fullPath, pendingPermAction.content, 'utf8')
      emitUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'perm-edit-1', status: 'completed' })
      say(`ALLOWED:${pendingPermAction.relPath}`)
    } else {
      emitUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'perm-edit-1', status: 'failed' })
      say('PERMISSION_REJECTED')
    }
    const doneId = pendingPromptId
    pendingPromptId = null
    pendingPermAction = null
    if (doneId !== null) endTurn(doneId)
    return
  }

  if (msg.result && msg.id === 'native-perm-1') {
    record({ event: 'native-perm-result', outcome: msg.result.outcome })
    const childId = activeNativeChild
    if (childId) {
      const allowed = msg.result.outcome?.outcome === 'selected' && msg.result.outcome?.optionId === 'allow'
      say(allowed ? 'Native permission granted and finished.' : 'Native permission denied.', childId)
      emitUpdate({ sessionUpdate: 'subagent_update', sessionId: childId, state: { state: 'idle', stopReason: 'end_turn' } })
    }
    return
  }

  const { id, method, params } = msg
  if (method === 'initialize') {
    record({ event: 'initialize', clientCapabilities: params?.clientCapabilities ?? null })
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          sessionCapabilities: {
            resume: {},
            ...(canFork ? { fork: {} } : {}),
            ...(canSystemPrompt ? { systemPrompt: {} } : {})
          },
          promptCapabilities: { embeddedContext: true },
          mcpCapabilities: { http: mcpTransport === 'http', sse: false, acp: false }
        },
        ...(canSteer ? { _meta: { steering: { supported: true } } } : {})
      }
    })
  } else if (method === 'session/new') {
    currentCwd = params?.cwd || process.cwd()
    receivedMcpServers = params?.mcpServers ?? []
    receivedSystemPrompt = params?.systemPrompt?.content?.map(c => c.text).join('\n') ?? ''
    record({
      event: 'session/new',
      cwd: currentCwd,
      mcpServers: receivedMcpServers.map(s => ({ name: s.name, hasType: 'type' in s, type: s.type })),
      hasSystemPrompt: !!receivedSystemPrompt
    })
    send({ id, result: { sessionId: rootSessionId, modes: modesForPreset() } })
  } else if (method === 'session/fork') {
    currentCwd = params?.cwd || process.cwd()
    record({ event: 'session/fork', sourceSessionId: params?.sessionId, cursorId: params?.cursorId ?? null, cwd: currentCwd })
    send({ id, result: { sessionId: 'forked-' + rootSessionId, modes: modesForPreset() } })
  } else if (method === 'session/set_mode') {
    record({ event: 'session/set_mode', modeId: params?.modeId })
    send({ id, result: {} })
  } else if (method === 'session/prompt') {
    void handlePrompt(id, params)
  } else if (method === '_session/steering') {
    const steered = promptTextFrom(params?.prompt)
    record({ event: 'steer', text: steered })
    send({ id, result: { outcome: 'injected' } })
    if (pendingPromptId !== null) {
      const doneId = pendingPromptId
      pendingPromptId = null
      reply(doneId, `Steered:${steered}`)
    }
  } else if (method === 'session/cancel') {
    record({ event: 'session/cancel', sessionId: params?.sessionId })
    if (params?.sessionId && params.sessionId === activeNativeChild) {
      emitUpdate({ sessionUpdate: 'subagent_update', sessionId: activeNativeChild, state: { state: 'idle', stopReason: 'cancelled' } })
    } else if (pendingPromptId !== null) {
      const doneId = pendingPromptId
      pendingPromptId = null
      send({ id: doneId, result: { stopReason: 'cancelled' } })
    }
  }
})
