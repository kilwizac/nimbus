// A local ACP peer. Only speaks JSON-RPC on stdin/stdout and never runs tools.
import { createInterface } from 'node:readline'

const sessionId = 'fixture'
const configOptions = [
  {
    type: 'select', id: 'model-id', name: 'Model', category: 'model', currentValue: 'pro',
    options: [{ name: 'Gemini 3 Pro', value: 'pro' }, { name: 'Gemini 3 Flash', value: 'flash' }]
  },
  {
    type: 'select', id: 'effort', name: 'Effort', category: 'thought_level', currentValue: 'high',
    options: [{ name: 'High', value: 'high' }, { name: 'Low', value: 'low' }]
  }
]
let turn = 0
let pending
function send(message) {
  console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
}
function update(update) {
  send({ method: 'session/update', params: { sessionId, update } })
}
function text(text) {
  update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  if (method === 'initialize') {
    send({ id, result: {
      protocolVersion: 1, agentCapabilities: {},
      authMethods: [{ id: 'oauth-personal', name: 'Fixture login' }]
    } })
  } else if (method === 'authenticate') {
    if (JSON.stringify(params) !== '{"methodId":"oauth-personal"}') throw new Error('Unexpected login payload')
    send({ id, result: {} })
  } else if (method === 'session/new') {
    if (params.cwd !== process.cwd()) throw new Error('Unexpected working directory')
    send({ id, result: { sessionId, configOptions } })
  } else if (method === 'session/set_config_option') {
    const option = configOptions.find(item => item.id === params.configId)
    if (!option.options.some(item => item.value === params.value)) throw new Error('Invalid option')
    option.currentValue = params.value
    send({ id, result: { configOptions } })
  } else if (method === 'session/prompt') {
    turn++
    const prompt = params.prompt[0].text
    pending = id
    if (prompt === 'wait') {
      text('Waiting for cancellation')
    } else if (prompt === 'permission') {
      send({
        id: 'permission', method: 'session/request_permission',
        params: {
          sessionId, toolCall: { toolCallId: 'example', title: 'Test permission' },
          options: [
            { kind: 'allow_once', optionId: 'yes', name: 'Allow' },
            { kind: 'reject_once', optionId: 'no', name: 'Deny' }
          ]
        }
      })
    } else {
      update({ sessionUpdate: 'tool_call', toolCallId: String(id), title: 'Checking files', status: 'in_progress' })
      update({ sessionUpdate: 'tool_call_update', toolCallId: String(id), status: 'completed' })
      text('Turn ' + turn)
      text(' received ' + prompt)
      text(' using ' + configOptions.map(item => item.currentValue).join('/'))
      send({ id, result: { stopReason: 'end_turn' } })
    }
  } else if (id === 'permission') {
    text('Permission choice ' + result.outcome.optionId)
    send({ id: pending, result: { stopReason: 'end_turn' } })
  } else if (method === 'session/cancel') {
    send({ id: pending, result: { stopReason: 'cancelled' } })
  }
}
