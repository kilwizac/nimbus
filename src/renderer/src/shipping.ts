import { maxAttachmentText, type Attachment, type CheckRun, type IssueRef, type PullComment, type PullRequest, type ReviewThread } from '../../shared/bridge'

const plural = (count: number, one: string) => count + ' ' + one + (count === 1 ? '' : 's')

export function placeOf({ path, line }: Pick<ReviewThread, 'path' | 'line'>) {
  return line === undefined ? path : path + ':' + line
}

export function checkAttachment({ name, url }: CheckRun, text: string): Attachment {
  return { id: crypto.randomUUID(), kind: 'checks', name: name.slice(0, 300), text: text.slice(0, maxAttachmentText), url }
}

export function feedbackAttachment(pull: PullRequest, threads: ReviewThread[], comments: PullComment[]): Attachment {
  const say = ({ author, text }: PullComment) => author + ': ' + (text || '(no comment)')
  const parts = [
    ...threads.map(thread => [
      placeOf(thread) + (thread.outdated ? ' (the code has changed since)' : ''),
      ...thread.code.map(line => '> ' + line), ...thread.comments.map(say)
    ].join('\n')),
    ...comments.map(say)
  ]
  return {
    id: crypto.randomUUID(), kind: 'feedback', name: `${plural(parts.length, 'comment')} on #${pull.number}`,
    text: parts.join('\n\n').slice(0, maxAttachmentText), url: pull.url
  }
}

export function feedbackRequest(pull: PullRequest, count: number) {
  return count === 1 ? `Address this comment from pull request #${pull.number}.` : `Address these ${count} comments from pull request #${pull.number}.`
}

// GitHub and Linear close an issue when a pull request that says this is merged.
export function withIssue(body: string, issue?: IssueRef) {
  if (!issue || body.includes(issue.key)) return body
  const line = issue.tracker === 'github' ? 'Closes ' + issue.key : issue.tracker === 'linear' ? 'Fixes ' + issue.key : `Jira: [${issue.key}](${issue.url})`
  return [body.trim(), line].filter(Boolean).join('\n\n')
}
