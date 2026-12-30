import { agents, threadParticipants, type Message, type Thread } from './workspace'

function step({ tool, text }: Message) {
  const status = tool?.status && tool.status !== 'completed' ? ` (${tool.status.replaceAll('_', ' ')})` : ''
  return '- ' + text.replace(/\s+/g, ' ').trim() + status
}

// Reasoning and tool output stay out. They're long, and they're where private file contents end up.
export function transcript(thread: Thread, now = new Date()) {
  const lines = [
    '# ' + thread.title, '',
    '- **Project:** ' + thread.project.name,
    '- **Agents:** ' + threadParticipants(thread).map(agent => agents[agent].name).join(', '),
    '- **Exported from Nimbus:** ' + now.toLocaleDateString('en-US', { dateStyle: 'long' })
  ]
  let speaker = ''
  let listing = false
  for (const message of thread.messages) {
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
  return lines.join('\n') + '\n'
}
