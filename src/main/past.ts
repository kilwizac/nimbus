import { basename } from 'node:path'
import { methods, RequestError } from '@agentclientprotocol/sdk/unstable'
import type { PastSessions, PastSession } from '../shared/bridge'
import { connect, initializeChat } from './acp'
import type { Launch } from './agents'

const maxSessions = 500

// Asks an agent for the conversations in its own history. Never opens a project or sends a prompt.
export async function listPastSessions(launch: Launch, cwd: string): Promise<PastSessions> {
  const signal = AbortSignal.timeout(45_000)
  const connection = connect(launch, cwd)
  try {
    const { agentCapabilities } = await initializeChat(connection)
    const sessions = agentCapabilities?.sessionCapabilities
    if (!sessions?.list || !sessions.resume || !agentCapabilities?.loadSession) return { state: 'unsupported' }
    const found = new Map<string, PastSession>()
    let cursor: string | undefined
    do {
      const page = await connection.agent.request(methods.agent.session.list, { cursor }, {
        cancellationSignal: signal, stopWaitingOnCancel: true
      })
      for (const { sessionId, cwd, title, updatedAt } of page.sessions) {
        const time = updatedAt ? Date.parse(updatedAt) : NaN
        found.set(sessionId, {
          id: sessionId, title: title?.trim().slice(0, 200) || 'Untitled session',
          project: { name: basename(cwd) || cwd, path: cwd },
          ...(!Number.isNaN(time) && { updatedAt: time })
        })
      }
      // An agent that repeats itself would otherwise keep this going forever.
      cursor = page.nextCursor && page.nextCursor !== cursor ? page.nextCursor : undefined
    } while (cursor && found.size < maxSessions)
    return { state: 'ready', sessions: [...found.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)) }
  } catch (error) {
    return { state: error instanceof RequestError && error.code === RequestError.authRequired().code ? 'setup' : 'failed' }
  } finally {
    connection.close()
  }
}
