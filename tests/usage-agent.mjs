// Stand in for "agy" and the Codex and Claude adapters. Records each command it receives.
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const { usage, help = 'Usage: agy usage [flags]', login = 0, auth, quota, log } = JSON.parse(process.env.FIXTURE)
const command = process.argv.slice(2).join(' ')
if (command) appendFileSync(log, command + '\n')

if (command === 'usage --help') console.log(help)
else if (command === 'login --status') process.exitCode = login
else if (command === 'usage --json') console.log(usage)
else if (command === '--cli auth status --json') console.log(auth)
else if (command) process.exitCode = 2
else for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  appendFileSync(log, method + (method === 'session/new' ? ' ' + JSON.stringify(params) : '') + '\n')
  const reply = method === 'initialize' ? { result: { protocolVersion: 1, agentCapabilities: {} } }
    : method === 'session/new' ? { result: { sessionId: 'limits' } } : quota
  console.log(JSON.stringify({ jsonrpc: '2.0', id, ...reply }))
}
