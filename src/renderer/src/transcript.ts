import { agents, findSubagent, threadParticipants, type Message, type SubagentView, type Thread } from './workspace'

function step({ tool, text }: Message) {
  const status = tool?.status && tool.status !== 'completed' ? ` (${tool.status.replaceAll('_', ' ')})` : ''
  return '- ' + text.replace(/\s+/g, ' ').trim() + status
}

function normalizeSlashes(value: string) {
  return value.replaceAll('\\', '/').replace(/\/+$/, '')
}

function isAbsolutePath(value: string) {
  return value.startsWith('/') || /^[a-zA-Z]:/.test(value)
}

function safeTranscriptPath(file: string, roots: (string | undefined)[]): string | undefined {
  const normalized = normalizeSlashes(file.trim())
  if (!normalized) return
  const normalizedRoots = roots
    .map(root => root ? normalizeSlashes(root.trim()) : '')
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  for (const root of normalizedRoots) {
    const winRoot = /^[a-zA-Z]:/.test(root)
    const fileMatch = winRoot ? normalized.toLowerCase() : normalized
    const rootMatch = winRoot ? root.toLowerCase() : root
    if (fileMatch === rootMatch) return
    if (fileMatch.startsWith(rootMatch + '/')) {
      const rel = normalized.slice(root.length + 1)
      if (!rel || rel === '..' || rel.startsWith('../') || rel.includes('/../')) return
      return rel
    }
  }
  if (isAbsolutePath(normalized)) return
  const rel = normalized.replace(/^(?:\.\/)+/, '')
  if (!rel || rel === '..' || rel.startsWith('../') || rel.includes('/../')) return
  return rel
}

function renderSubagent(sub: SubagentView, thread: Thread): string[] {
  const heading = (sub.title || sub.task || 'Subagent').replace(/\s+/g, ' ').trim()
  const meta: string[] = [
    agents[sub.agent].name,
    sub.mode === 'read-only' ? 'read-only' : 'edit',
    sub.status
  ]
  if (sub.worktree?.branch) meta.push(`branch \`${sub.worktree.branch}\``)
  const out = ['', `### Subagent: ${heading}`, '', `_${meta.join(' · ')}_`]
  const task = sub.task.trim()
  if (task && task !== heading) {
    out.push('', '**Task:** ' + task)
  }
  const summary = sub.result?.trim()
    || sub.messages
        .filter(m => m.type === 'text' && m.text.trim())
        .map(m => m.text.trim())
        .join('\n\n')
  if (summary) {
    out.push('', summary)
  }
  if (sub.error?.trim()) {
    out.push('', ...sub.error.trim().split('\n').map(line => '> ' + line))
  }
  const steps = sub.messages
    .filter(m => (m.type === 'tool' || m.type === 'changes') && m.text.trim())
    .map(step)
  if (steps.length) {
    out.push('', '**Steps**', '', ...steps)
  }
  if (sub.touchedFiles?.length) {
    const roots = [sub.worktree?.path, sub.project, thread.worktree?.path, thread.project.path]
    const safeFiles = [...new Set(
      sub.touchedFiles
        .map(file => safeTranscriptPath(file, roots))
        .filter((file): file is string => !!file)
    )]
    if (safeFiles.length) {
      out.push('', '**Touched files:** ' + safeFiles.map(file => `\`${file}\``).join(', '))
    }
  }
  return out
}

// Reasoning and tool output stay out. They're long, and they're where private file contents end up.
export function transcript(thread: Thread, now = new Date()) {
  const lines = [
    '# ' + thread.title, '',
    '- **Project:** ' + thread.project.name,
    '- **Agents:** ' + threadParticipants(thread).map(agent => agents[agent].name).join(', ')
  ]
  if (thread.handoff) {
    const fromAgents = thread.handoff.parentAgents.map(agent => agents[agent].name).join(', ')
    lines.push(`- **Handed off from:** “${thread.handoff.parentTitle}”${fromAgents ? ` (${fromAgents})` : ''}`)
  }
  if (thread.worktree?.branch) {
    lines.push(`- **Worktree branch:** \`${thread.worktree.branch}\``)
  }
  lines.push('- **Exported from Nimbus:** ' + now.toLocaleDateString('en-US', { dateStyle: 'long' }))
  let speaker = ''
  let listing = false
  const renderedSubagents = new Set<string>()
  for (const message of thread.messages) {
    if (message.type === 'subagent') {
      const sub = message.subagentId ? findSubagent(thread, message.subagentId) : undefined
      if (sub) {
        if (!renderedSubagents.has(sub.id)) {
          renderedSubagents.add(sub.id)
          lines.push(...renderSubagent(sub, thread))
          speaker = ''
          listing = false
        }
      } else if (message.text.trim()) {
        lines.push('', `### Subagent: ${message.text.replace(/\s+/g, ' ').trim()}`)
        speaker = ''
        listing = false
      }
      continue
    }
    if (message.type === 'tool' && message.subagentId) {
      const sub = findSubagent(thread, message.subagentId)
      if (sub) {
        if (!renderedSubagents.has(sub.id)) {
          renderedSubagents.add(sub.id)
          lines.push(...renderSubagent(sub, thread))
          speaker = ''
          listing = false
        }
        continue
      }
    }
    const attached = message.attachments?.map(item => item.name).join(', ')
    if (message.type === 'thought' || !(message.text.trim() || attached)) continue
    const isStep = message.type === 'tool' || message.type === 'changes'
    const next = message.type === 'user' ? 'You' : agents[message.agent ?? thread.agent].name
    if (message.type === 'divider') {
      lines.push('', '---', '', `_${message.text}_`)
      speaker = ''
      listing = false
      continue
    }
    if (next !== speaker) {
      lines.push('', '## ' + next)
      speaker = next
      listing = false
    }
    if (!isStep || !listing) lines.push('')
    listing = isStep
    if (isStep) lines.push(step(message))
    else if (message.plan?.type === 'items') {
      lines.push('**Plan**', '')
      for (const { content, status } of message.plan.entries) lines.push(`- [${status === 'completed' ? 'x' : ' '}] ${content}`)
    } else if (message.type === 'error' || message.type === 'status') {
      lines.push(...message.text.trim().split('\n').map(line => '> ' + line))
    } else lines.push([message.text.trim(), attached && `_Attached: ${attached}_`].filter(Boolean).join('\n\n'))
  }
  for (const sub of thread.subagents ?? []) {
    if (!renderedSubagents.has(sub.id)) {
      renderedSubagents.add(sub.id)
      lines.push(...renderSubagent(sub, thread))
    }
  }
  return lines.join('\n') + '\n'
}
