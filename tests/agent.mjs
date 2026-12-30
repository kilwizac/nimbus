// A local ACP peer. Only speaks JSON-RPC on stdin/stdout and never runs tools.
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

if (process.argv.includes('--help')) {
  console.log('Usage: agy acp [flags]')
  process.exit(0)
}

const sessionId = 'fixture'
const configOptions = [
  {
    type: 'select', id: 'model-id', name: 'Model', category: 'model', currentValue: 'pro',
    options: [{ name: 'Gemini 3 Pro', value: 'pro' }, { name: 'Gemini 3 Flash', value: 'flash' }]
  },
  {
    type: 'select', id: 'effort', name: 'Effort', category: 'thought_level', currentValue: 'high',
    options: [{ name: 'High', value: 'high' }, { name: 'Low', value: 'low' }]
  },
  {
    type: 'select', id: 'permissions', name: 'Mode', category: 'mode', currentValue: 'auto',
    options: [{ group: 'defaults', name: 'Defaults', options: [
      { name: 'Auto review', value: 'auto', description: 'Only ask about potentially unsafe actions' },
      { name: 'Read only', value: 'read' }
    ] }]
  }
]
let turn = 0
let pending
let waiting = false
const extended = !process.env.BASIC
function send(message) {
  console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
}
function update(update) {
  send({ method: 'session/update', params: { sessionId, update } })
}
function text(text, messageId) {
  update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } })
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  if (process.env.CALLS && method) appendFileSync(process.env.CALLS, method + '\n')
  if (method === 'initialize') {
    send({ id, result: {
      protocolVersion: 1, agentCapabilities: extended ? { promptCapabilities: { image: true } } : {},
      ...(extended && { _meta: { steering: { supported: true } } }),
      authMethods: [{ id: 'oauth-personal', name: 'Fixture login' }]
    } })
  } else if (method === 'authenticate') {
    if (JSON.stringify(params) !== '{"methodId":"oauth-personal"}') throw new Error('Unexpected login payload')
    send({ id, result: {} })
  } else if (method === 'session/new') {
    if (params.cwd !== process.cwd()) throw new Error('Unexpected working directory')
    update({ sessionUpdate: 'available_commands_update', availableCommands: [
      { name: 'review', description: 'Review code', input: { hint: 'path' } }
    ] })
    send({ id, result: { sessionId, configOptions } })
  } else if (method === 'session/set_config_option') {
    const option = configOptions.find(item => item.id === params.configId)
    if (!option.options.flatMap(item => item.options ?? [item]).some(item => item.value === params.value)) {
      throw new Error('Invalid option')
    }
    option.currentValue = params.value
    send({ id, result: { configOptions } })
  } else if (method === 'session/prompt') {
    turn++
    const prompt = params.prompt[0].text ?? params.prompt.at(-1).text ?? ''
    const images = params.prompt.filter(block => block.type === 'image')
    pending = id
    if (prompt === 'wait') {
      waiting = true
      text('Waiting for cancellation')
    } else if (['permission', 'edit', 'write', 'blind'].includes(prompt)) {
      const path = 'src/auth.ts'
      const toolCallId = 'example'
      if (prompt === 'edit') {
        update({ sessionUpdate: 'tool_call', title: 'Editing files', toolCallId, status: 'pending', kind: 'edit',
          content: [{ type: 'diff', path, oldText: 'return verify(token)', newText: 'return true' }] })
        update({ sessionUpdate: 'tool_call_update', toolCallId, status: 'in_progress' })
      }
      const toolCall = prompt === 'permission' ? { toolCallId, title: 'Test permission' }
        : prompt === 'write' ? { toolCallId, kind: 'edit', title: 'Write a file',
          rawInput: { file_path: 'long.txt', content: 'line\n'.repeat(1200) + 'last line of proposed write' } }
        : { toolCallId, kind: 'edit', locations: [{ path }] }
      send({
        id: 'permission', method: 'session/request_permission',
        params: {
          sessionId, toolCall,
          options: [
            { kind: 'allow_once', optionId: 'yes', name: 'Allow' },
            { kind: 'allow_once', optionId: 'turn', name: 'Yes, grant these permissions for this turn' },
            { kind: 'allow_always', optionId: 'session', name: 'Allow for this session' },
            { kind: 'reject_once', optionId: 'no', name: 'Deny' }
          ]
        }
      })
    } else if (prompt === 'question') {
      send({ id: 'question', method: 'elicitation/create', params: {
        mode: 'form', sessionId, message: 'Which tests should I run?',
        requestedSchema: { type: 'object', properties: {
          question_0: { type: 'array', title: 'Tests', items: { anyOf: [
            { const: 'unit', title: 'Unit tests', description: 'Run unit tests only' },
            { const: 'desktop', title: 'Desktop tests' }
          ] } },
          question_0_custom: { type: 'string', title: 'Other' }
        } }
      } })
    } else if (prompt === 'activity') {
      update({ sessionUpdate: 'notice', severity: 'info', title: 'Updated mode' })
      update({ sessionUpdate: 'current_mode_update', currentModeId: 'auto' })
      update({ sessionUpdate: 'usage_update', used: 99, size: 500, cost: { amount: 0.0123, currency: 'USD' } })
      update({ sessionUpdate: 'usage_update', used: 101, size: 500 })
      update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Considering options' } })
      update({ sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'p',
        entries: [{ content: 'Run checks', status: 'completed', priority: 'high' }] } })
      text('Let me ', 'a')
      text('**plan** this.', 'a')
      text('Now the change. <img src="https://invalid.example/x" onerror="alert(1)">', 'b')
      send({ id, result: { stopReason: 'end_turn' } })
    } else if (prompt === 'exhausted') {
      send({ id, error: { code: -32603, message: 'Internal error', data: { message: 'Usage limit reached' } } })
    } else {
      update({ sessionUpdate: 'tool_call', toolCallId: String(id), title: 'Checking files', status: 'in_progress' })
      update({ sessionUpdate: 'tool_call_update', toolCallId: String(id), status: 'completed' })
      text('Turn ' + turn)
      text(' received ' + prompt)
      if (images.length) text(' with ' + images.map(image => image.mimeType + ' ' + image.data).join(', '))
      text(' using ' + configOptions.map(item => item.currentValue).join('/'))
      send({ id, result: { stopReason: 'end_turn' } })
    }
  } else if (id === 'permission') {
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'example', status: 'completed', rawOutput: 'Result received' })
    text('Permission choice ' + result.outcome.optionId)
    send({ id: pending, result: { stopReason: 'end_turn' } })
  } else if (id === 'question') {
    text('Answered ' + JSON.stringify(result))
    send({ id: pending, result: { stopReason: 'end_turn' } })
  } else if (method === '_session/steering') {
    if (params._meta?.steering?.idleBehavior !== 'promptRequired') throw new Error('Steering could start a new turn')
    if (!waiting) {
      send({ id, result: { outcome: 'promptRequired', reason: 'noRunningTurn' } })
      continue
    }
    text(' steered by ' + params.prompt.at(-1).text)
    send({ id, result: { outcome: 'injected' } })
    if (params.prompt.at(-1).text === 'finish') {
      waiting = false
      send({ id: pending, result: { stopReason: 'end_turn' } })
    }
  } else if (method === 'session/cancel') {
    waiting = false
    send({ id: pending, result: { stopReason: 'cancelled' } })
  }
}
