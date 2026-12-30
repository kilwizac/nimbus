// An ACP peer that keeps its conversations on disk, like Codex and Claude do. Never contacts a provider.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { join } from 'node:path'

if (process.argv.includes('--help')) {
  console.log('Usage: agy acp [flags]')
  process.exit(0)
}

const store = process.env.STORE
const forgetful = process.env.FORGETFUL === '1'
mkdirSync(store, { recursive: true })
const file = id => join(store, id + '.json')
const read = id => JSON.parse(readFileSync(file(id), 'utf8'))
const write = session => writeFileSync(file(session.id), JSON.stringify(session))
const log = line => appendFileSync(process.env.CALLS, line + '\n')
const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
const update = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } })
// MODES=ask takes away the other mode, and MODES=none says nothing about modes at all.
const modes = current => process.env.MODES === 'none' ? undefined : {
  currentModeId: current,
  availableModes: [{ id: 'ask', name: 'Ask first' }, { id: 'auto', name: 'Auto' }].filter(item => process.env.MODES !== 'ask' || item.id === 'ask')
}
const cursor = (sessionId, cursorId, anchor) => update(sessionId, { sessionUpdate: 'cursor_update', cursorId, capabilities: { fork: {} }, anchor })
const chunk = (sessionId, kind, messageId, text) => update(sessionId, { sessionUpdate: kind, messageId, content: { type: 'text', text } })
// Several copies of this agent run at once, one for each conversation.
function newId() {
  for (let i = 1; ; i++) {
    try {
      writeFileSync(file('agent-' + i), '{"turns":[]}', { flag: 'wx' })
      return 'agent-' + i
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
}

let mode = 'ask'
let current

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: 1, agentCapabilities: forgetful ? {} : {
      loadSession: true, sessionCapabilities: { list: {}, resume: {}, fork: {}, title: {} }
    } } })
  } else if (method === 'session/new') {
    current = { id: newId(), cwd: params.cwd, title: '', turns: [] }
    write(current)
    log('new ' + current.id)
    send({ id, result: { sessionId: current.id, modes: modes(mode) } })
  } else if (method === 'session/resume') {
    log('resume ' + params.sessionId)
    current = read(params.sessionId)
    // Like a real agent, it starts in its default mode again.
    send({ id, result: { modes: modes(mode) } })
  } else if (method === 'session/load') {
    log('load ' + params.sessionId)
    current = read(params.sessionId)
    for (const [i, turn] of current.turns.entries()) {
      chunk(current.id, 'user_message_chunk', 'u' + i, '<handoff_context>\nprivate context\n</handoff_context>')
      chunk(current.id, 'user_message_chunk', 'u' + i, turn.prompt)
      // Codex and Claude also send this after the message, and only mark the end of the last reply.
      if (i) cursor(current.id, 'before-' + i, { type: 'user_message', messageId: 'u' + i, position: 'before' })
      update(current.id, { sessionUpdate: 'tool_call', toolCallId: 't' + i, title: 'Read notes.md', status: 'completed', kind: 'read' })
      chunk(current.id, 'agent_message_chunk', 'a' + i, turn.reply)
    }
    const last = current.turns.length - 1
    cursor(current.id, 'after-' + last, { type: 'agent_message', messageId: 'a' + last, position: 'after' })
    send({ id, result: { modes: modes(mode) } })
  } else if (method === 'session/fork') {
    log('fork ' + params.sessionId + ' ' + params.cursorId)
    const source = read(params.sessionId)
    const [, side, index] = /^(before|after)-(\d+)$/.exec(params.cursorId)
    current = { ...source, id: newId(), turns: source.turns.slice(0, Number(index) + (side === 'after' ? 1 : 0)) }
    write(current)
    send({ id, result: { sessionId: current.id, modes: modes(mode) } })
  } else if (method === 'session/list') {
    // Two pages, so the client has to ask for the rest.
    const all = readdirSync(store).map(name => read(name.slice(0, -5))).filter(session => session.turns.length)
    const page = params.cursor ? all.slice(1) : all.slice(0, 1)
    send({ id, result: {
      sessions: page.map(session => ({ sessionId: session.id, cwd: session.cwd, title: session.title || session.turns[0].prompt, updatedAt: session.updatedAt })),
      ...(!params.cursor && all.length > 1 && { nextCursor: 'rest' })
    } })
  } else if (method === 'session/set_title') {
    log('title ' + params.title)
    current.title = params.title
    write(current)
    send({ id, result: {} })
  } else if (method === 'session/set_mode') {
    log('mode ' + params.modeId)
    mode = params.modeId
    send({ id, result: {} })
  } else if (method === 'session/prompt') {
    const text = params.prompt.at(-1).text
    log('prompt ' + mode + ' ' + text)
    if (text === 'hang') {
      chunk(current.id, 'agent_message_chunk', 'hanging', 'Partial answer')
      continue
    }
    const index = current.turns.length
    // What the agent still knows about, which is the point of resuming and rewinding.
    const reply = 'I remember: ' + ([...current.turns.map(turn => turn.prompt), text].join(' > ')) +
      (params.prompt.length > 1 ? ' with context ' + params.prompt[0].text.includes('Recent transcript') : '')
    chunk(current.id, 'agent_message_chunk', 'a' + index, reply)
    cursor(current.id, 'after-' + index, { type: 'agent_message', messageId: 'a' + index, position: 'after' })
    if (text.includes('title')) update(current.id, { sessionUpdate: 'session_info_update', title: 'A title from the agent' })
    current.turns.push({ prompt: text, reply })
    current.updatedAt = new Date().toISOString()
    if (existsSync(file(current.id))) write(current)
    send({ id, result: { stopReason: 'end_turn' } })
  }
}
