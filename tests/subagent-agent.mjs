// Mock ACP v1 peer exercising Nimbus MCP (HTTP & stdio bridge), managed subagents,
// native ACP RFD subagents, read-only/plan modes, steering, and session/fork with cursorId + worktree cwd.
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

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
let receivedClientCaps = null
let pendingPromptId = null
let pendingPermAction = null
let activeNativeChild = null

function record(entry) {
  if (!logFile) return
  appendFileSync(logFile, JSON.stringify(entry) + '\n')
}

function send(message) {
  console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
}

function emitUpdate(update, sessionId = rootSessionId) {
  send({ method: 'session/update', params: { sessionId, update } })
}

function modesForPreset() {
  if (modePreset === 'claude') {
    return {
      currentModeId: 'acceptEdits',
      availableModes: [
        { id: 'acceptEdits', name: 'Accept edits' },
        { id: 'default', name: 'Manual' },
        { id: 'plan', name: 'Plan' }
      ]
    }
  }
  if (modePreset === 'unrestricted') {
    return {
      currentModeId: 'auto',
      availableModes: [{ id: 'auto', name: 'Auto' }]
    }
  }
  return {
    currentModeId: 'ask',
    availableModes: [
      { id: 'ask', name: 'Ask' },
      { id: 'read-only', name: 'Read-only' }
    ]
  }
}

async function callMcpTool(server, name, args) {
  if (server.type === 'http') {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' }
    for (const h of server.headers ?? []) headers[h.name] = h.value
    const rpc = async (body) => {
      const res = await fetch(server.url, { method: 'POST', headers, body: JSON.stringify(body) })
      return { status: res.status, text: await res.text() }
    }
    const call = await rpc({
      jsonrpc: '2.0',
      id: Math.random().toString(36).slice(2),
      method: 'tools/call',
      params: { name, arguments: args }
    })
    return JSON.parse(call.text)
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
    const raw = await nextLine()
    return JSON.parse(raw)
  } finally {
    child.stdin.end()
    child.kill()
  }
}

function promptTextFrom(blocks) {
  return (blocks ?? [])
    .map(block => {
      if (block.type === 'text') return block.text
      if (block.type === 'resource' && 'text' in block.resource) return block.resource.text
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

function userInstructionFrom(blocks) {
  const last = blocks?.at(-1)
  return last?.type === 'text' ? last.text : promptTextFrom(blocks)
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

  if (behavior === 'distill-json') {
    const text = '```json\n' + JSON.stringify({
      objective: 'Distilled auth hardening objective',
      brief: '## Current state\nAuth token check hardened.\n\n## Next step\nAdd edge-case tests.',
      decisions: ['Use constant-time comparison'],
      negativeSpace: ['Avoid local bypass flag'],
      openQuestions: ['Should expired tokens emit metrics?']
    }) + '\n```'
    emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
    send({ id, result: { stopReason: 'end_turn' } })
    return
  }

  if (behavior === 'distill-markdown') {
    emitUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: '## Distilled Brief\nPlain Markdown fallback without JSON.' }
    })
    send({ id, result: { stopReason: 'end_turn' } })
    return
  }

  if (behavior === 'audit-safe') {
    emitUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'VERDICT: SAFE — read-only inspection only.' }
    })
    send({ id, result: { stopReason: 'end_turn' } })
    return
  }

  if (behavior === 'hang') {
    pendingPromptId = id
    emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 'hang-1', title: 'Waiting indefinitely', status: 'in_progress' })
    return
  }

  if (instruction.startsWith('mcp:')) {
    const actions = JSON.parse(instruction.slice(4))
    const nimbusServer = receivedMcpServers.find(s => s.name === 'nimbus')
    if (!nimbusServer) {
      emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ error: 'no-nimbus-mcp' }) } })
      send({ id, result: { stopReason: 'end_turn' } })
      return
    }
    const results = []
    for (const action of actions) {
      const args = { ...action.arguments }
      // Allow referencing previous step's returned id via "$prevId"
      if (args.id === '$prevId') {
        const prev = results.at(-1)
        const parsed = prev?.result?.content?.[0]?.text ? JSON.parse(prev.result.content[0].text) : undefined
        args.id = parsed?.id
      }
      const res = await callMcpTool(nimbusServer, action.name, args)
      results.push(res)
    }
    emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(results) } })
    send({ id, result: { stopReason: 'end_turn' } })
    return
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
    emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Edited ${relPath}` } })
    send({ id, result: { stopReason: 'end_turn' } })
    return
  }

  if (instruction.startsWith('ask-permission:')) {
    const [, relPath, ...rest] = instruction.split(':')
    const content = rest.join(':')
    pendingPromptId = id
    pendingPermAction = { relPath, content }
    emitUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'perm-edit-1',
      title: `Write ${relPath}`,
      kind: 'edit',
      status: 'in_progress',
      locations: [{ path: relPath }],
      content: [{ type: 'diff', path: relPath, oldText: '', newText: content }]
    })
    send({
      id: 'perm-req-1',
      method: 'session/request_permission',
      params: {
        sessionId: params.sessionId,
        toolCall: {
          toolCallId: 'perm-edit-1',
          title: `Write ${relPath}`,
          kind: 'edit',
          locations: [{ path: relPath }],
          content: [{ type: 'diff', path: relPath, oldText: '', newText: content }]
        },
        options: [
          { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
        ]
      }
    })
    return
  }

  if (instruction === 'slow-wait') {
    pendingPromptId = id
    emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 'slow-1', title: 'Long running check', status: 'in_progress' })
    return
  }

  if (instruction === 'native-subagent') {
    const childId = 'native-child-1'
    activeNativeChild = childId
    emitUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'spawn-native-1',
      title: 'Delegate to native explorer',
      status: 'in_progress',
      content: [{ type: 'session', sessionId: childId }]
    })
    emitUpdate({
      sessionUpdate: 'subagent_update',
      sessionId: childId,
      title: 'Native Explorer',
      description: 'Inspect auth module',
      capabilities: { cancel: {} },
      state: { state: 'running' },
      cwd: currentCwd
    })
    emitUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'native-tool-1',
      title: 'Read src/native.ts',
      status: 'completed',
      locations: [{ path: 'src/native.ts' }]
    }, childId)
    emitUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Native child scanned src/native.ts. ' }
    }, childId)
    emitUpdate({
      sessionUpdate: 'usage_update',
      used: 500,
      size: 10000
    }, childId)

    // Finish the PARENT turn while native child continues running and requests permission post-turn!
    emitUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Spawned native explorer in background.' }
    })
    send({ id, result: { stopReason: 'end_turn' } })

    setTimeout(() => {
      emitUpdate({
        sessionUpdate: 'subagent_update',
        sessionId: childId,
        state: { state: 'requires_action' }
      })
      send({
        id: 'native-perm-1',
        method: 'session/request_permission',
        params: {
          sessionId: childId,
          toolCall: {
            toolCallId: 'native-perm-tool',
            title: 'Run native verification',
            kind: 'execute',
            rawInput: { command: 'pnpm test' }
          },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' }
          ]
        }
      })
    }, 30)
    return
  }

  if (instruction === 'native-cancel') {
    const childId = 'native-child-cancel'
    activeNativeChild = childId
    emitUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'spawn-native-cancel',
      title: 'Background native task',
      status: 'in_progress',
      content: [{ type: 'session', sessionId: childId }]
    })
    emitUpdate({
      sessionUpdate: 'subagent_update',
      sessionId: childId,
      title: 'Cancellable Native Worker',
      capabilities: { cancel: {} },
      state: { state: 'running' },
      cwd: currentCwd
    })
    send({ id, result: { stopReason: 'end_turn' } })
    return
  }

  if (instruction === 'native-ui-cancel') {
    const childId = 'native-ui-scanner-1'
    activeNativeChild = childId
    emitUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'spawn-native-scanner',
      title: 'Delegate native scan',
      status: 'in_progress',
      content: [{ type: 'session', sessionId: childId }]
    })
    emitUpdate({
      sessionUpdate: 'subagent_update',
      sessionId: childId,
      title: 'Native Code Scanner',
      description: 'Scan repository files for security issues',
      capabilities: { cancel: {} },
      state: { state: 'running' },
      cwd: currentCwd
    })
    emitUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'native-scan-tool',
      title: 'Read src/scanner.ts',
      status: 'completed',
      locations: [{ path: 'src/scanner.ts' }]
    }, childId)
    emitUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Scanning repository files for security issues...' }
    }, childId)
    emitUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Started native code scanner.' }
    })
    send({ id, result: { stopReason: 'end_turn' } })
    return
  }

  const meta = []
  if (receivedSystemPrompt) meta.push(`sys:${receivedSystemPrompt.slice(0, 40)}`)
  if (fullText.includes('<subagent_brief>')) meta.push('brief-fallback')
  emitUpdate({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: `Echo(${instruction})${meta.length ? ' [' + meta.join(',') + ']' : ''}` }
  })
  send({ id, result: { stopReason: 'end_turn' } })
}

for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line)

  if (msg.result && msg.id === 'perm-req-1') {
    record({ event: 'perm-result', outcome: msg.result.outcome })
    const allowed = msg.result.outcome?.outcome === 'selected' && msg.result.outcome?.optionId === 'allow'
    if (allowed && pendingPermAction) {
      const fullPath = join(currentCwd, pendingPermAction.relPath)
      mkdirSync(dirname(fullPath), { recursive: true })
      writeFileSync(fullPath, pendingPermAction.content, 'utf8')
      emitUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'perm-edit-1', status: 'completed' })
      emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `ALLOWED:${pendingPermAction.relPath}` } })
    } else {
      emitUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'perm-edit-1', status: 'failed' })
      emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PERMISSION_REJECTED' } })
    }
    const doneId = pendingPromptId
    pendingPromptId = null
    pendingPermAction = null
    if (doneId !== null) send({ id: doneId, result: { stopReason: 'end_turn' } })
    continue
  }

  if (msg.result && msg.id === 'native-perm-1') {
    record({ event: 'native-perm-result', outcome: msg.result.outcome })
    const childId = activeNativeChild
    if (childId) {
      const allowed = msg.result.outcome?.outcome === 'selected' && msg.result.outcome?.optionId === 'allow'
      emitUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: allowed ? 'Native permission granted and finished.' : 'Native permission denied.' }
      }, childId)
      emitUpdate({
        sessionUpdate: 'subagent_update',
        sessionId: childId,
        state: { state: 'idle', stopReason: 'end_turn' }
      })
    }
    continue
  }

  const { id, method, params } = msg
  if (method === 'initialize') {
    receivedClientCaps = params?.clientCapabilities ?? null
    record({ event: 'initialize', clientCapabilities: receivedClientCaps })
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
          mcpCapabilities: {
            http: mcpTransport === 'http',
            sse: false,
            acp: false
          }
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
    record({
      event: 'session/fork',
      sourceSessionId: params?.sessionId,
      cursorId: params?.cursorId ?? null,
      cwd: currentCwd
    })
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
      emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Steered:${steered}` } })
      send({ id: doneId, result: { stopReason: 'end_turn' } })
    }
  } else if (method === 'session/cancel') {
    record({ event: 'session/cancel', sessionId: params?.sessionId })
    if (params?.sessionId && params.sessionId === activeNativeChild) {
      emitUpdate({
        sessionUpdate: 'subagent_update',
        sessionId: activeNativeChild,
        state: { state: 'idle', stopReason: 'cancelled' }
      })
    } else if (pendingPromptId !== null) {
      const doneId = pendingPromptId
      pendingPromptId = null
      send({ id: doneId, result: { stopReason: 'cancelled' } })
    }
  }
}
