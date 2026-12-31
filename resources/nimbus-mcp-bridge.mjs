#!/usr/bin/env node
// Minimal zero-dependency stdio-to-HTTP JSON-RPC 2.0 bridge for Nimbus's loopback MCP server.
import { createInterface } from 'node:readline'

const url = process.env.NIMBUS_MCP_URL
const token = process.env.NIMBUS_MCP_TOKEN

if (!url || !token) {
  process.stderr.write('Nimbus MCP bridge requires NIMBUS_MCP_URL and NIMBUS_MCP_TOKEN.\n')
  process.exit(1)
}

process.stdout.on('error', () => process.exit(0))

function writeResponse(payload) {
  try {
    process.stdout.write(JSON.stringify(payload) + '\n')
  } catch {
    // Ignore broken stdout pipes during shutdown.
  }
}

const inFlight = new Set()

async function forward(rawLine) {
  let message
  try {
    message = JSON.parse(rawLine)
  } catch {
    writeResponse({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
    return
  }

  const hasId = message !== null && typeof message === 'object' && Object.hasOwn(message, 'id') && message.id !== undefined

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify(message)
    })

    if (!hasId) return

    if (response.status === 202 || response.status === 204) return

    const text = await response.text()
    if (!response.ok) {
      let parsed
      try {
        parsed = JSON.parse(text)
      } catch {
        // Not JSON; fall through to synthetic JSON-RPC error.
      }
      if (parsed && typeof parsed === 'object' && parsed.jsonrpc === '2.0') {
        writeResponse(parsed)
      } else {
        writeResponse({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32603, message: `Nimbus MCP HTTP ${response.status}` }
        })
      }
      return
    }

    if (!text.trim()) return
    const parsed = JSON.parse(text)
    writeResponse(parsed)
  } catch (error) {
    if (!hasId) return
    writeResponse({
      jsonrpc: '2.0',
      id: message.id,
      error: { code: -32603, message: error instanceof Error ? error.message : 'Nimbus MCP bridge request failed' }
    })
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', line => {
  const trimmed = line.trim()
  if (!trimmed) return
  const task = forward(trimmed).finally(() => inFlight.delete(task))
  inFlight.add(task)
})

rl.on('close', () => {
  void Promise.allSettled(inFlight).then(() => process.exit(0))
})
