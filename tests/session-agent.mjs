// Simulate approval withdrawal, unresponsive turns and restart without a provider.
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const sessionId = 'original-session'
const scenario = process.env.SCENARIO
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
const update = update => send({ method: 'session/update', params: { sessionId, update } })
const request = (id, session = sessionId) => send({
  id, method: 'session/request_permission',
  params: {
    sessionId: session, toolCall: { toolCallId: 'pending' },
    options: [
      { kind: 'reject_once', optionId: 'no', name: 'Deny' },
      { kind: 'allow_once', optionId: 'yes', name: 'Grant for this turn' }
    ]
  }
})
let pending
let replace
let asked

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line)
  if (method === 'initialize') {
    asked = params.clientCapabilities
    const sessionCapabilities = scenario === 'unsupported' ? {} : { resume: {} }
    send({ id, result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities } } })
  } else if (method === 'session/new' || method === 'session/resume') {
    appendFileSync('calls', method + '\n')
    assert.equal(params.cwd, process.cwd())
    const resume = method === 'session/resume'
    if (resume) assert.equal(params.sessionId, sessionId)
    if (resume && (scenario === 'retry' || scenario === 'hang') && !existsSync('attempt')) {
      writeFileSync('attempt', '')
      if (scenario === 'retry') send({ id, error: { code: -32603, message: 'Internal error' } })
      continue
    }
    const modes = {
      currentModeId: resume && scenario === 'changed' ? 'auto' : 'ask',
      availableModes: [{ id: 'auto', name: 'Auto' }, { id: 'ask', name: 'Ask' }]
    }
    send({ id, result: resume ? { modes } : { sessionId, modes } })
  } else if (method === 'session/set_mode') {
    assert.equal(params.sessionId, sessionId)
    appendFileSync('calls', method + ' ' + params.modeId + '\n')
    send({ id, result: {} })
  } else if (method === 'session/prompt') {
    assert.equal(params.sessionId, sessionId)
    const prompt = params.prompt[0].text
    appendFileSync('calls', prompt + '\n')
    if (prompt === 'command') {
      const command = (fields, _meta) => update({ sessionUpdate: 'tool_call_update', toolCallId: 'command', ...fields, _meta })
      assert.equal(asked?._meta?.terminal_output_delta, true)
      update({ sessionUpdate: 'tool_call', toolCallId: 'command', title: 'pnpm test', status: 'in_progress', kind: 'execute' })
      for (let i = 1; i <= 500; i++) command({}, { terminal_output_delta: { terminal_id: 'command', data: 'line ' + i + '\n' } })
      command({ status: 'failed' }, { terminal_exit: { terminal_id: 'command', exit_code: 2, signal: null } })
      // A background command sends all of its output again at the end.
      command({}, { terminal_output: { terminal_id: 'command', data: 'whole output' } })
    }
    if (!['slow', 'crash', 'withdraw'].includes(prompt)) {
      send({ id, result: { stopReason: 'end_turn' } })
      continue
    }
    pending = id
    replace = prompt === 'withdraw'
    update({ sessionUpdate: 'tool_call', toolCallId: 'done', title: 'Read', status: 'completed' })
    update({
      sessionUpdate: 'tool_call', toolCallId: 'pending', title: 'Edit', status: 'in_progress',
      kind: 'edit', content: [{ type: 'diff', path: 'example', oldText: 'old', newText: 'new' }]
    })
    request('first')
    if (replace) {
      send({ method: '$/cancel_request', params: { requestId: 'first' } })
    } else if (prompt === 'crash') {
      // Wait for a response so the first request is in flight when we exit.
      request('probe', 'wrong-session')
    }
  } else if (method === 'session/cancel') {
    // Ignore cancellation to exercise the real timeout and resume path.
    appendFileSync('calls', method + '\n')
  } else if (id === 'probe') {
    assert.equal(result.outcome.outcome, 'cancelled')
    process.exit(17)
  } else if (id === 'first') {
    assert.equal(result.outcome.outcome, 'cancelled')
    if (replace) request('replacement')
  } else if (id === 'replacement') {
    appendFileSync('calls', result.outcome.optionId + '\n')
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'pending', status: 'completed' })
    send({ id: pending, result: { stopReason: 'end_turn' } })
  }
}
