import type { AgentId, Changes } from '../../shared/bridge'
import { codeAt, findingText, type CodeReview } from './changes'
import { errorText, type Thread } from './workspace'

// Belongs to the thread and not to the screen that started it, because it can take minutes.
export async function startReview(thread: Thread, agent: AgentId, changes: Changes & { state: 'ready' }) {
  const id = crypto.randomUUID()
  thread.codeReview = { id, agent, at: Date.now(), running: true, findings: [] }
  const current = () => thread.codeReview?.id === id
  try {
    const { from, to, files } = changes
    const { summary, findings } = await window.nimbus.reviewChanges(
      { id, threadId: thread.id, project: thread.project.path, from, to, reviewer: agent })
    if (current()) {
      thread.codeReview = { id, agent, at: Date.now(), summary, findings: findings.map(finding => ({ ...finding, code: codeAt(files, finding) })) }
    }
  } catch (e) {
    if (current()) thread.codeReview = { id, agent, at: Date.now(), error: errorText(e), findings: [] }
  }
  return current()
}

export function stopReview(thread: Thread) {
  if (!thread.codeReview?.running) return
  void window.nimbus.cancelReview(thread.codeReview.id).catch(() => {})
  thread.codeReview = undefined
}

export function dismissFinding(thread: Thread, id: string) {
  if (thread.codeReview) thread.codeReview.findings = thread.codeReview.findings.filter(finding => finding.id !== id)
}

// Makes a finding a comment, which goes to the agent with the next message.
export function commentOn(thread: Thread, finding: CodeReview['findings'][number]) {
  const { path, side, line, code } = finding
  thread.comments = [...thread.comments ?? [], { id: crypto.randomUUID(), path, side, line, code, text: findingText(finding), agent: thread.codeReview?.agent }]
  dismissFinding(thread, finding.id)
}
