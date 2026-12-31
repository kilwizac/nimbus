// Shared JSON-RPC 2.0 / ACP framing helpers for non-copied mock peer scripts.
import { createInterface } from 'node:readline'

export const send = message => console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))

export const emitUpdate = (sessionId, update) =>
  send({ method: 'session/update', params: { sessionId, update } })

export const say = (sessionId, text, messageId) =>
  emitUpdate(sessionId, {
    sessionUpdate: 'agent_message_chunk',
    ...(messageId !== undefined && { messageId }),
    content: { type: 'text', text }
  })

export async function serveAcp(onMessage) {
  for await (const line of createInterface({ input: process.stdin })) {
    onMessage(JSON.parse(line))
  }
}
