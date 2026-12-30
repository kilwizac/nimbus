// An ACP peer that edits files the way a script tells it to. Never contacts a provider.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { dirname } from 'node:path'

if (process.argv.includes('--help')) {
  console.log('Usage: agy acp [flags]')
  process.exit(0)
}

const sessionId = 'editing'
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
const say = text => send({ method: 'session/update', params: { sessionId, update: {
  sessionUpdate: 'agent_message_chunk', messageId: 'a', content: { type: 'text', text }
} } })
let mode = 'ask'
let pending

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  } else if (method === 'session/new') {
    send({ id, result: { sessionId, modes: { currentModeId: mode, availableModes: [{ id: 'ask', name: 'Ask first' }, { id: 'plan', name: 'Plan' }] } } })
  } else if (method === 'session/set_mode') {
    mode = params.modeId
    send({ id, result: {} })
  } else if (method === 'session/prompt') {
    const blocks = params.prompt.map(block => block.text ?? '')
    const text = blocks.join('\n\n')
    appendFileSync(process.env.PROMPTS, JSON.stringify({ mode, text }) + '\n')
    // Read again every time, so a test can change what happens next.
    const steps = JSON.parse(readFileSync(process.env.SCRIPT, 'utf8'))
    const { files = {}, reply = 'Done.', hang, crash } = steps.find(step => blocks.at(-1).includes(step.when)) ?? {}
    for (const [path, content] of Object.entries(files)) {
      if (content === null) rmSync(path)
      else {
        if (!existsSync(dirname(path))) mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, content)
      }
    }
    if (crash) process.exit(1)
    say(reply)
    if (hang) pending = id
    else send({ id, result: { stopReason: 'end_turn' } })
  } else if (method === 'session/cancel') {
    send({ id: pending, result: { stopReason: 'cancelled' } })
  }
}
