import type { SavedThread } from '../../shared/bridge'
import { threadRecord, threadSessionIds, type Thread } from './workspace'

// The last saved copy of each thread. One that was only loaded has an empty copy.
export const stored = new Map<string, string>()
// Threads with changes that may not be on disk yet.
export const unsaved = new Set<string>()

export function savedThread(thread: Thread): SavedThread {
  return { id: thread.id, sessionIds: threadSessionIds(thread), data: JSON.stringify(threadRecord(thread)) }
}
