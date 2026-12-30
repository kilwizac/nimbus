import { randomUUID } from 'node:crypto'
import type { PermissionOption } from '@agentclientprotocol/sdk/unstable'
import type { Answer, Review, SessionUpdate, Tool } from '../shared/bridge'
import { validAnswers } from './forms'

interface Pending {
  id: string
  review: Review
  toolCallId?: string
  options?: PermissionOption[]
  finish: (answer?: Answer) => void
}

function permission(tool: Tool, options: PermissionOption[]): Review {
  const input = tool.rawInput
  const preview = tool.content?.some(c => c.type === 'diff' ||
    (c.type === 'content' && c.content.type === 'text' && c.content.text.trim()))
  // A path by itself cannot tell the user what an edit will change.
  const hasInput = typeof input === 'string'
    ? input.trim() && !tool.locations?.some(location => location.path === input)
    : input && typeof input === 'object' && Object.keys(input).some(key => !/^(file_?)?paths?$/i.test(key))
  const missingEdit = tool.kind === 'edit' && !preview && !hasInput
  return {
    kind: 'permission', tool, missingEdit,
    options: missingEdit ? options.filter(o => o.kind.startsWith('reject_')) : options
  }
}

// One queue per session. A tool can ask more than once in a single turn.
export class Reviews {
  private pending = new Map<string, Pending>()

  constructor(private readonly emit: (update: SessionUpdate) => void) {}

  permission(tool: Tool, options: PermissionOption[], signal: AbortSignal) {
    if (new Set(options.map(o => o.optionId)).size !== options.length) return
    return this.ask(permission(tool, options), signal, tool.toolCallId, options)
  }

  // Invalidate clicks on the old preview if details arrive during review.
  refresh(tool: Tool) {
    for (const request of [...this.pending.values()]) {
      if (request.toolCallId !== tool.toolCallId || !request.options) continue
      this.dismiss(request)
      request.id = randomUUID()
      request.review = permission(tool, request.options)
      this.show(request, true)
    }
  }

  private show(request: Pending, refreshed = false) {
    this.pending.set(request.id, request)
    this.emit(refreshed
      ? { type: 'review', id: request.id, review: request.review, refreshed: true }
      : { type: 'review', id: request.id, review: request.review })
  }

  private dismiss(request: Pending) {
    this.pending.delete(request.id)
    this.emit({ type: 'dismiss', id: request.id })
  }

  ask(review: Review, signal: AbortSignal, toolCallId?: string, options?: PermissionOption[]): Promise<Answer | undefined> {
    if (signal.aborted) return Promise.resolve(undefined)
    return new Promise(resolve => {
      const abort = () => finish()
      const finish = (answer?: Answer) => {
        signal.removeEventListener('abort', abort)
        this.dismiss(request)
        resolve(answer)
      }
      const request = { id: randomUUID(), review, toolCallId, options, finish }
      signal.addEventListener('abort', abort, { once: true })
      this.show(request)
    })
  }

  answer(id: string, answer: Answer) {
    const request = this.pending.get(id)
    if (!request) throw new Error('This request is no longer active.')
    const { review } = request
    if (answer !== null) {
      const valid = review.kind === 'permission'
        ? 'optionId' in answer && review.options.some(o => o.optionId === answer.optionId)
        : 'answers' in answer && validAnswers(review.form, answer.answers)
      if (!valid) throw new Error('Invalid response to this request.')
    }
    request.finish(answer)
  }

  cancel(toolCallId?: string) {
    for (const request of this.pending.values()) {
      if (toolCallId === undefined || request.toolCallId === toolCallId) request.finish()
    }
  }
}
