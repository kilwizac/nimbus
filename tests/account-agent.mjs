// The ACP peer and CLI subprocesses share one ordered script of replies.
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const replies = JSON.parse(process.env.REPLIES)
function nextReply(method) {
  const index = readFileSync(process.env.CALLS, 'utf8').split('\n').length - 1
  appendFileSync(process.env.CALLS, method + '\n')
  if (!replies[index]) throw new Error('Unexpected request: ' + method)
  return replies[index]
}

function send(message) {
  console.log(JSON.stringify({ jsonrpc: '2.0', ...message }))
}

if (process.argv.includes('--cli')) {
  const cliCommand = process.argv.slice(-4).join(' ')
  if (cliCommand === '--cli auth status --json') {
    const reply = nextReply('cli-status')
    console.log(reply.stdout ?? JSON.stringify(reply))
    process.exitCode = reply.exitCode ?? (reply.loggedIn === false ? 1 : 0)
  } else if (cliCommand === '--cli auth login --claudeai') {
    const reply = nextReply('cli-login')
    if (reply === 'pending') {
      setInterval(() => {}, 10_000)
    } else {
      process.exitCode = reply.exitCode ?? 0
    }
  } else {
    throw new Error('Unexpected CLI command: ' + cliCommand)
  }
} else {
  for await (const line of createInterface({ input: process.stdin })) {
    const { id, method, params } = JSON.parse(line)
    const reply = nextReply(method === 'authenticate' ? method + ' ' + params.methodId : method)
    if (reply === 'pending') continue
    if (reply.error) send({ id, error: reply.error })
    else if (reply.delayed) {
      send({ id, result: { state: 'unknown' } })
      setImmediate(() => send({ method: 'auth/status_update', params: reply.delayed }))
    } else send({ id, result: reply })
  }
}
