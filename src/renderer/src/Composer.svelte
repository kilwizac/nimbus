<script lang="ts" module>
  export interface OutputSource {
    id: string
    name: string
    detail: string
    read: () => string
  }
</script>

<script lang="ts">
  import { tick, type Snippet } from 'svelte'
  import {
    ArrowRight, ArrowUp, Bot, ChartNoAxesColumn, Check, ChevronDown, CircleDot, FileText, Folder, FolderOpen, LoaderCircle, MessageSquareText, MessagesSquare, Paperclip,
    Shield, Square, Terminal
  } from '@lucide/svelte'
  import {
    agentIds,
    agentInstalled,
    chatAvailable,
    maxAttachments,
    maxAttachmentText,
    type AgentId,
    type AgentSetup,
    type Attachment,
    type Command,
    type Configuration,
    type ContextMode,
    type Project,
    type Setting,
    type Settings
  } from '../../shared/bridge'
  import { agents, contextModes, errorText, hasContent, type AttachedThreadRef, type Thread } from './workspace'
  import { isImage, isLongPaste, pageText, pastedText, readImage, splitReferences } from './attachments'
  import { nextBlank, saved } from './prompts.svelte'
  import type { Notice } from './usage.svelte'
  import AgentIcon from './AgentIcon.svelte'
  import AttachmentChip from './AttachmentChip.svelte'
  import Attachments from './Attachments.svelte'
  import ContextTag from './ContextTag.svelte'
  import Queue from './Queue.svelte'
  import blueHour from './blue-hour.png'

  const groups = { model: 'Available models', thought_level: 'Effort levels', mode: 'Permission modes' }

  type List = 'thread' | 'output' | 'link'
  type SlashItem = Command & { builtIn?: 'handoff' | 'diff' | 'prompts' | 'saved' | List }
  // What's being typed after a / or an @, up to the cursor.
  type Token = { sign: '/' | '@'; query: string; start: number }

  let {
    id, thread, project, launchers, agent, notice, settings, commands = [], configuring, preloading = false, configure, onagent, value = $bindable(), attachments = $bindable(),
    history = [], listOutputs, onprompts, onsteer, onedit, onremove, onresume,
    modifiedEnter, onproject, onsend, oncancel, onnew, onsetup, onterminal,
    contextMode, oncontextmode,
    attachedThreads = [], onattach, ondetach, attachableThreads = [], comments = 0, oncomments, onclearcomments,
    onhandoff, oncontinuewith, otherAvailableAgents = [], onissue, modifier, shortcuts
  }: {
    id: string
    thread?: Thread
    project?: Project
    launchers: AgentSetup['launchers']
    agent: AgentId
    notice?: Notice
    settings?: Settings
    commands?: Command[]
    configuring: boolean
    preloading?: boolean
    configure: (change?: Configuration['change']) => Promise<void>
    onagent: (agent: AgentId) => void
    value: string
    attachments?: Attachment[]
    history?: string[]
    listOutputs: () => OutputSource[]
    onprompts: () => void
    onsteer: (id: string) => void
    onedit: (id: string) => void
    onremove: (id: string) => void
    onresume: () => void
    modifiedEnter: boolean
    onproject: (path?: string) => void
    onsend: (steer?: boolean) => void
    oncancel: () => void
    onnew: () => void
    onsetup: () => void
    onterminal?: () => void
    contextMode?: ContextMode
    oncontextmode?: (mode: ContextMode) => void
    attachedThreads?: AttachedThreadRef[]
    onattach?: (threadId: string) => void
    ondetach?: (threadId: string) => void
    attachableThreads?: { id: string; title: string; agents: AgentId[]; project: string }[]
    // Comments on lines of the diff, which go with the next message.
    comments?: number
    oncomments?: () => void
    onclearcomments?: () => void
    onhandoff?: () => void
    oncontinuewith?: (agent: AgentId) => void
    otherAvailableAgents?: AgentId[]
    onissue?: () => void
    modifier: string
    shortcuts?: Snippet
  } = $props()

  let input = $state<HTMLTextAreaElement>()
  let marks = $state<HTMLDivElement>()
  let messageParts = $derived(splitReferences(value))
  let error = $state<{ message: string; setup?: boolean }>()
  let picker = $state<Setting>()
  let typing = $state.raw<Token>()
  let pick = $state<List>()
  let outputs = $state.raw<OutputSource[]>([])
  let link = $state('')
  // What's still being read, and the session it's for. More than one can be under way.
  let reading = $state.raw<{ session: string; status: string }[]>([])
  let attaching = $derived(reading.filter(({ session }) => session === id))
  let dragging = $state(false)
  let recalled: { index: number; draft: string } | undefined
  // Tab moves between blanks only after a saved prompt adds some.
  let filling = false
  let box = $state<HTMLDivElement>()
  // A thread with settings already has a running adapter, even if its CLI has since been removed.
  let started = $derived(!!thread && !!settings)
  let shown = $derived(agentIds.filter(id => agentInstalled(launchers[id]) || (started && id === agent)))
  let providers = $derived(shown.map(id => ({
    id, active: agent === id, name: agents[id].name
  })))
  let choices = $derived(picker && settings?.[picker])
  let mode = $derived(selected('mode') ?? (settings ? 'Mode unknown' : 'Permissions'))
  let sendKey = $derived(modifiedEnter ? `${modifier}+Enter` : 'Enter')
  let builtInCommands = $derived.by((): SlashItem[] => {
    const items: SlashItem[] = []
    if (thread && onhandoff) {
      items.push({ name: 'handoff', description: 'Hand off this thread to another agent', builtIn: 'handoff' })
    }
    if (attachableThreads.length && onattach) {
      items.push({ name: 'thread', description: 'Attach another thread as context', builtIn: 'thread' })
    }
    items.push(
      { name: 'diff', description: 'Attach your uncommitted changes', builtIn: 'diff' },
      { name: 'output', description: 'Attach output from a command or terminal', builtIn: 'output' },
      { name: 'link', description: 'Attach an issue or web page', builtIn: 'link' },
      { name: 'prompts', description: 'Add or edit saved prompts', builtIn: 'prompts' },
      ...saved.prompts.map(({ name, text }): SlashItem => ({ name, description: text, builtIn: 'saved' }))
    )
    return items
  })
  // The box can change without typing, such as after sending.
  let token = $derived(typing && value.startsWith(typing.sign + typing.query, typing.start) ? typing : undefined)
  let wholeCommand = $derived(token?.sign === '/' && value === '/' + token.query)
  let matches = $derived.by((): SlashItem[] => {
    if (token?.sign !== '/' || picker || pick) return []
    const prefix = token.query.toLowerCase()
    // Agents only run a command at the start of a message. Attachments and saved prompts work anywhere.
    const combined: SlashItem[] = wholeCommand ? [...builtInCommands, ...commands]
      : builtInCommands.filter(command => command.builtIn !== 'handoff' && command.builtIn !== 'prompts')
    return combined.filter(command => command.name.toLowerCase().startsWith(prefix))
  })
  let mentionMatches = $derived.by(() => {
    if (token?.sign !== '@' || picker || value !== '@' + token.query) return []
    const prefix = token.query.toLowerCase()
    return shown.filter(id => id.startsWith(prefix) || agents[id].name.toLowerCase().startsWith(prefix))
  })
  let available = $derived(started || chatAvailable(launchers[agent]))
  let hasEffort = $derived(available && (!settings || !!settings.thought_level))
  let canSend = $derived(!configuring && !attaching.length && (comments > 0 || hasContent({ draft: value, attachments })) && available)
  let showCommands = $derived(
    available && !picker && (!!pick || (token?.sign === '/' && (value === '/' || matches.length > 0)))
  )
  let fileSearch = $derived(token?.sign === '@' && project ? { query: token.query, path: project.path, id } : undefined)
  let fileResult = $state.raw<{ search: typeof fileSearch; paths: string[] | null }>()
  let files = $derived(fileResult?.search === fileSearch ? fileResult?.paths : undefined)
  let pickOnLoad: typeof fileSearch
  let showMentions = $derived(token?.sign === '@' && !picker && !pick && (mentionMatches.length > 0 || !!fileSearch))

  function closeLists() {
    typing = undefined
    pick = undefined
  }

  $effect(() => {
    const search = fileSearch
    if (!search) return
    const timer = setTimeout(async () => {
      const paths = await window.nimbus.searchFiles(search.path, search.query).catch(() => null)
      syncMention()
      if (fileSearch !== search) return
      fileResult = { search, paths }
      if (pickOnLoad === search && paths?.length && input === document.activeElement) selectFile(paths[0])
    }, 40)
    return () => clearTimeout(timer)
  })

  // One composer serves every session, so switching doesn't rebuild the page.
  // Clear what belonged to the last session. Async work below checks the ID too.
  $effect.pre(() => {
    void id
    picker = undefined
    closeLists()
    error = undefined
    recalled = undefined
    filling = false
  })

  export function focus() {
    picker = undefined
    closeLists()
    input?.focus()
  }

  function show(node: HTMLElement) {
    node.showPopover()
  }

  function selected(key: Setting) {
    const option = settings?.[key]
    return option?.options.find(item => item.value === option.current)?.name ?? option?.current
  }

  async function toggle(key: Setting) {
    error = undefined
    closeLists()
    if (picker === key) {
      picker = undefined
      return
    }
    if (!project) return onproject()
    picker = key
    const session = id
    try {
      if (!settings) await configure()
      await tick()
      if (id === session && picker === key) {
        const selected = box?.querySelector<HTMLButtonElement>('.options [aria-pressed="true"]')
        const option = selected ?? box?.querySelector<HTMLButtonElement>('.options button')
        option?.focus({ preventScroll: true })
        option?.scrollIntoView({ block: 'nearest' })
      }
    } catch (e) {
      if (id !== session) return
      picker = undefined
      error = { message: errorText(e), setup: true }
    }
  }

  async function loadCommands() {
    if (!project) return onproject()
    error = undefined
    const session = id
    try {
      await configure()
      if (id === session) input?.focus()
    } catch (e) {
      if (id !== session) return
      closeLists()
      error = { message: errorText(e), setup: true }
    }
  }

  // Swaps what was typed after a / or an @ for something else, and keeps the rest of the message.
  function replaceToken(text = '') {
    if (!token) return 0
    const { start, query } = token
    const caret = start + text.length
    value = value.slice(0, start) + text + value.slice(start + 1 + query.length)
    focus()
    tick().then(() => input?.setSelectionRange(caret, caret))
    return start
  }

  function selectBlank(from: number) {
    const blank = nextBlank(value, from)
    filling = !!blank
    if (blank) tick().then(() => input?.setSelectionRange(blank.start, blank.end))
    return !!blank
  }

  function selectSlashCommand(command: SlashItem) {
    const { builtIn } = command
    if (!builtIn) {
      value = '/' + command.name + ' '
      focus()
      return
    }
    if (builtIn === 'saved') {
      selectBlank(replaceToken(saved.prompts.find(item => item.name === command.name)?.text))
      return
    }
    replaceToken()
    if (builtIn === 'handoff') onhandoff?.()
    else if (builtIn === 'prompts') onprompts()
    else if (builtIn === 'diff') attachDiff()
    else {
      if (builtIn === 'link' && !project) return onproject()
      if (builtIn === 'output') outputs = listOutputs()
      link = ''
      pick = builtIn
      tick().then(() => box?.querySelector<HTMLElement>('.commands :is(button, input)')?.focus())
    }
  }

  async function attach(status: string, read: () => Promise<Attachment[]>) {
    const session = id
    error = undefined
    const pending = { session, status }
    reading = [...reading, pending]
    try {
      const items = await read()
      if (id !== session) return
      const next = [...attachments ?? [], ...items]
      if (next.length > maxAttachments) throw new Error(`You can attach up to ${maxAttachments} items to a message.`)
      attachments = next
    } catch (e) {
      if (id === session) error = { message: errorText(e) }
    } finally {
      reading = reading.filter(item => item !== pending)
    }
  }

  function attachDiff() {
    if (!project) return onproject()
    const { path } = project
    void attach('Reading changes…', async () =>
      [{ id: crypto.randomUUID(), kind: 'diff', name: 'Uncommitted changes', text: await window.nimbus.readDiff(path) }])
  }

  function attachOutput(source: OutputSource) {
    focus()
    void attach('Reading output…', async () => {
      const text = source.read().slice(-maxAttachmentText)
      if (!text) throw new Error('There’s no output to attach yet.')
      return [{ id: crypto.randomUUID(), kind: 'output', name: source.name.slice(0, 300), text }]
    })
  }

  function attachLink(event: SubmitEvent) {
    event.preventDefault()
    const target = link.trim()
    if (!target || !project) return
    const { path } = project
    focus()
    void attach('Opening link…', async () => {
      const page = await window.nimbus.readLink(path, target)
      const { title, text } = page.html ? pageText(page.body) : { title: '', text: page.body }
      if (!text) throw new Error('That link has no text to attach.')
      return [{ id: crypto.randomUUID(), kind: 'link', name: (title || page.name).slice(0, 300), url: page.url, text }]
    })
  }

  function attachImages(images: File[]) {
    if (images.some(file => !isImage(file))) {
      error = { message: 'Only PNG, JPEG, GIF and WebP images can be attached. Type @ to reference a project file.' }
      return
    }
    void attach('Adding image…', () => Promise.all(images.map(readImage)))
  }

  function paste(event: ClipboardEvent) {
    const { files: pasted } = event.clipboardData!
    const text = event.clipboardData!.getData('text/plain').replaceAll('\r\n', '\n')
    // Office apps copy text along with a picture of it.
    if (!text) {
      if (!pasted.length) return
      event.preventDefault()
      attachImages([...pasted])
    } else if (isLongPaste(text)) {
      event.preventDefault()
      if (text.length > maxAttachmentText) {
        error = { message: `That’s too long to paste. The limit is ${maxAttachmentText.toLocaleString()} characters.` }
        return
      }
      const { selectionStart: start, selectionEnd: end } = input!
      if (start !== end) {
        value = value.slice(0, start) + value.slice(end)
        tick().then(() => input?.setSelectionRange(start, start))
      }
      void attach('Adding text…', async () => [pastedText(text)])
    }
  }

  // Turns an attached paste back into ordinary text.
  function putInMessage(item: string) {
    const pasted = attachments?.find(({ id }) => id === item)
    if (pasted?.kind !== 'text') return
    const text = (value.trim() ? value.trimEnd() + '\n\n' : '') + pasted.text
    if (text.length > 100_000) {
      error = { message: 'That’s too long to put in the message.' }
      return
    }
    value = text
    attachments = attachments?.filter(({ id }) => id !== item)
    focus()
  }

  function drag(event: DragEvent) {
    if (thread?.closed || !event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    dragging = true
  }

  function drop(event: DragEvent) {
    if (!dragging) return
    event.preventDefault()
    dragging = false
    if (event.dataTransfer?.files.length) attachImages([...event.dataTransfer.files])
  }

  // Steps through sent messages, and back to what was being written.
  function recall(step: 1 | -1) {
    if (!input || input.selectionStart !== input.selectionEnd) return false
    const browsing = recalled && value === history[recalled.index] ? recalled : undefined
    const caret = input.selectionStart
    if (caret !== 0 && !(browsing && caret === value.length)) return false
    if (!browsing && step === 1) return false
    const index = (browsing?.index ?? history.length) + step
    if (index < 0) return !!browsing
    const draft = browsing?.draft ?? value
    recalled = index < history.length ? { index, draft } : undefined
    value = recalled ? history[index] : draft
    tick().then(() => input?.setSelectionRange(value.length, value.length))
    return true
  }

  function selectMention(target: AgentId) {
    value = ''
    focus()
    if (target !== agent) {
      onagent(target)
      if (thread) oncontextmode?.('cold-read')
    }
  }

  function commandKey(event: KeyboardEvent & { currentTarget: HTMLButtonElement }) {
    if (event.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const buttons = [...box?.querySelectorAll<HTMLButtonElement>('.options button') ?? []]
      const index = buttons.indexOf(event.currentTarget) + (event.key === 'ArrowDown' ? 1 : -1)
      const next = buttons[picker ? (index + buttons.length) % buttons.length : index]
      if (next) next.focus()
      else input?.focus()
    } else if (event.key === 'Escape') {
      event.stopPropagation()
      focus()
    }
  }

  async function choose(setting: Setting, value: string) {
    const session = id
    try {
      if (value !== settings?.[setting]?.current) await configure({ setting, value })
      if (id === session) focus()
    } catch (e) {
      if (id !== session) return
      picker = undefined
      error = { message: errorText(e), setup: true }
    }
  }

  function submit(steer = false) {
    error = undefined
    picker = undefined
    filling = false
    recalled = undefined
    closeLists()
    onsend(steer)
  }

  function handleInput(event: Event & { currentTarget: HTMLTextAreaElement }) {
    pick = undefined
    readToken(event.currentTarget)
  }

  function syncMention() {
    if (!input || typing?.sign !== '@') return
    const caret = typing.start + typing.query.length + 1
    if (input.selectionStart !== caret || input.selectionEnd !== caret) readToken(input)
  }

  function readToken({ value: text, selectionStart, selectionEnd }: HTMLTextAreaElement) {
    const match = selectionStart === selectionEnd && /(?:^|\s)(?:(\/)([^\s/]*)|(@)([^\s"@]*))$/.exec(text.slice(0, selectionStart))
    if (!match) {
      typing = undefined
      return
    }
    const query = match[2] ?? match[4]
    typing = { sign: match[1] ? '/' : '@', query, start: selectionStart - query.length - 1 }
  }

  // Enter or Tab picks from an open list. Enter only picks a command once its whole name is typed.
  function pickFirst(key: string) {
    if (!token) return false
    const { sign, query } = token
    if (showCommands && !pick) {
      const command = key === 'Tab' ? matches[0] : matches.find(item => item.name.toLowerCase() === query.toLowerCase())
      if (!command || (key === 'Enter' && (!command.builtIn || (wholeCommand && commands.some(item => item.name === command.name))))) return false
      selectSlashCommand(command)
      return true
    }
    if (!showMentions || sign !== '@') return false
    if (mentionMatches.length) selectMention(mentionMatches[0])
    else if (files?.length) selectFile(files[0])
    else if (files === undefined) pickOnLoad = fileSearch
    else return key === 'Enter'
    return true
  }

  function selectFile(path: string) {
    replaceToken(`@"${path}" `)
  }

  function handleKey(event: KeyboardEvent) {
    if (event.isComposing) return
    syncMention()
    if (event.key === 'Enter' && event.shiftKey && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      if (canSend) submit(true)
      return
    }
    if (event.shiftKey) return
    if ((showCommands || showMentions) && event.key === 'Escape') {
      event.stopPropagation()
      closeLists()
      return
    }
    if ((showCommands || showMentions) && event.key === 'ArrowDown' && !event.ctrlKey && !event.metaKey) {
      const first = box?.querySelector<HTMLButtonElement>('.commands button')
      if (!first) return
      event.preventDefault()
      first.focus()
      return
    }
    if (!event.ctrlKey && !event.metaKey && !event.altKey) {
      if ((event.key === 'Enter' || event.key === 'Tab') && pickFirst(event.key)) return event.preventDefault()
      if (event.key === 'Tab' && filling && selectBlank(input?.selectionEnd ?? 0)) return event.preventDefault()
      if (event.key === 'ArrowUp' && recall(-1)) return event.preventDefault()
      if (event.key === 'ArrowDown' && recall(1)) return event.preventDefault()
    }
    if (event.key !== 'Enter') return
    if (modifiedEnter && !event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    if (canSend) submit()
  }

  async function referenceFiles() {
    if (!project) return onproject()
    error = undefined
    const session = id
    try {
      const paths = await window.nimbus.pickFiles(project.path)
      if (paths.length && id === session) {
        const references = paths.map(path => '@"' + path + '"').join(' ')
        value = (value ? value.trimEnd() + ' ' : '') + references + ' '
        focus()
      }
    } catch (e) {
      if (id === session) error = { message: errorText(e) }
    }
  }
</script>

{#snippet keys(complete = false)}
  <div class="keys">
    <span><kbd class="keycap">↓</kbd> Browse</span>
    {#if complete}
      <span class="complete"><kbd class="keycap">Tab</kbd> Complete</span>
    {/if}
    <span class="choose"><kbd class="keycap">Enter</kbd> Select</span>
    <span><kbd class="keycap">Esc</kbd> Close</span>
  </div>
{/snippet}

<svelte:window
  onpointerdown={event => {
    if (!box?.contains(event.target as Node)) {
      picker = undefined
      closeLists()
    }
  }}
  ondragover={drag}
  ondragleave={event => { if (!event.relatedTarget) dragging = false }}
  ondrop={drop}
  onkeydown={event => {
    if (picker && event.key === 'Escape') {
      picker = undefined
      focus()
    }
  }}
/>

<section class={{ welcome: !thread }} aria-label="Prompt">
  {#if !thread}
    <img src={blueHour} class="sky" width="792" height="250" alt="" draggable="false" decoding="sync" />
    <h1>What shall we build?</h1>
  {/if}

  {#if thread?.queue?.length}
    <Queue {thread} {onsteer} {onedit} {onremove} {onresume} />
  {/if}
  {#if thread?.closed}
    <div class="closed">
      <span>Session ended</span>
      <button onclick={onnew}>New session</button>
      {#if oncontinuewith && otherAvailableAgents.length}
        {#each otherAvailableAgents as other (other)}
          <button class="relay" onclick={() => oncontinuewith(other)}>Continue with {agents[other].name}</button>
        {/each}
      {/if}
    </div>
  {:else}
    <div class={['composer', { dragging }]} bind:this={box}>
      {#if contextMode || attachedThreads.length || comments || attachments?.length || attaching.length}
        <div class="context">
          {#if contextMode}
            <ContextTag {agent} mode={contextMode} onmode={next => {
              oncontextmode?.(next)
              focus()
            }} />
          {/if}
          {#if attachedThreads.length}
            <div class="attached" aria-label="Attached threads">
              {#each attachedThreads as ref (ref.threadId)}
                <AttachmentChip name={ref.title} title={ref.summary}
                  removeLabel={'Detach ' + ref.title} onremove={ondetach && (() => ondetach(ref.threadId))}>
                  {#snippet icon()}<MessagesSquare size={12} />{/snippet}
                </AttachmentChip>
              {/each}
            </div>
          {/if}
          {#if comments}
            <AttachmentChip name={comments + (comments === 1 ? ' comment' : ' comments')} title="Comments on the changes" removeLabel="Remove comments"
              onopen={oncomments} openLabel="Show comments" onremove={onclearcomments}>
              {#snippet icon()}<MessageSquareText size={12} />{/snippet}
            </AttachmentChip>
          {/if}
          {#if attachments?.length}
            <div class="attached" role="group" aria-label="Attachments">
              <Attachments items={attachments} onremove={removed => {
                attachments = attachments?.filter(item => item.id !== removed)
                focus()
              }} oninline={putInMessage} />
            </div>
          {/if}
          {#each attaching as pending (pending)}
            <div role="status">
              <AttachmentChip name={pending.status}>
                {#snippet icon()}<LoaderCircle class="spin" size={12} />{/snippet}
              </AttachmentChip>
            </div>
          {/each}
        </div>
      {/if}
      <div class="message">
        {#if messageParts.length > 1}
          <!-- A textarea can't style its text, so this copy behind it draws the highlights. -->
          <div class="marks" aria-hidden="true" bind:this={marks} {@attach node => { node.scrollTop = input?.scrollTop ?? 0 }}>{#each messageParts as part, i (i)}{#if part.reference}<mark>{part.text}</mark>{:else}{part.text}{/if}{/each}{'\u200b'}</div>
        {/if}
        <textarea
          bind:this={input}
          bind:value
          onscroll={event => { if (marks) marks.scrollTop = event.currentTarget.scrollTop }}
          onkeydown={handleKey}
          oninput={handleInput}
          onpaste={paste}
          onclick={event => { if (typing?.sign === '/') readToken(event.currentTarget) }}
          onselectionchange={syncMention}
          oncompositionstart={() => pickOnLoad = undefined}
          onblur={event => {
            if (showMentions && !(event.relatedTarget instanceof Element && event.relatedTarget.closest('.mentions'))) closeLists()
          }}
          onfocus={() => picker = undefined}
          rows="2"
          maxlength="100000"
          placeholder={(thread?.busy ? 'Queue a follow-up…' : thread ? 'Send a follow-up…' : 'Describe a task…') + (available && project ? '  @ for files, / for commands' : '')}
          aria-label="Message"
          spellcheck="false"
        ></textarea>
      </div>
      {#if showCommands}
        <div class={['ui-popover', 'options', 'commands', { slash: !pick }]} popover="manual" {@attach show} role="group"
          aria-label={pick === 'thread' ? 'Attach thread' : pick === 'output' ? 'Attach output' : pick === 'link' ? 'Attach link' : 'Slash commands'}>
          {#if pick === 'link'}
            <form onsubmit={attachLink}>
              <input bind:value={link} aria-label="Issue number or link" placeholder="Issue number or link, such as #12 or https://…"
                maxlength="2000" spellcheck="false" onkeydown={event => {
                  if (event.key !== 'Escape') return
                  event.stopPropagation()
                  focus()
                }} />
              <button type="submit" class="ui-button primary" onkeydown={commandKey} disabled={!link.trim()}>Attach</button>
            </form>
          {:else if pick === 'output'}
            {#each outputs as source (source.id)}
              <button aria-label={source.name} onkeydown={commandKey} onclick={() => attachOutput(source)}>
                <span class="thread-option">
                  <Terminal size={14} />
                  <span class="truncate">{source.name}</span>
                  <small class="truncate">{source.detail}</small>
                </span>
              </button>
            {:else}
              <p class="ui-empty" role="status">No command output yet. You can paste output from another terminal.</p>
            {/each}
          {:else if pick === 'thread'}
            {#each attachableThreads as item (item.id)}
              <button aria-label={item.title} onkeydown={commandKey} onclick={() => {
                onattach?.(item.id)
                focus()
              }}>
                <span class="thread-option">
                  <span class="thread-icons">
                    {#each item.agents as itemAgent (itemAgent)}<AgentIcon agent={itemAgent} size={13} />{/each}
                  </span>
                  <span class="truncate">{item.title}</span>
                  <small class="truncate">{item.project}</small>
                </span>
              </button>
            {:else}
              <p class="ui-empty" role="status">No other threads to attach.</p>
            {/each}
          {:else}
            {#each matches as command, i ((command.builtIn ?? '') + '/' + command.name)}
              <button aria-label={'/' + command.name} aria-describedby={command.description ? 'command-' + i : undefined}
                title={command.description}
                onkeydown={commandKey} onclick={() => selectSlashCommand(command)}>
                <span class="truncate">/{command.name}{#if command.hint} <span class="hint">{command.hint}</span>{/if}</span>
                {#if command.description}<small class="truncate" id={'command-' + i}>{command.description}</small>{/if}
              </button>
            {/each}
            {#if wholeCommand}
              {#if configuring || preloading}
                <p role="status">Loading {agents[agent].name} commands…</p>
              {:else if !settings}
                <button onclick={loadCommands} onkeydown={commandKey}><span>Load slash commands</span></button>
              {:else if !commands.length && value === '/'}
                <p role="status">{agents[agent].name} hasn’t provided any slash commands.</p>
              {/if}
            {/if}
          {/if}
          {#if !pick || (pick === 'output' && outputs.length) || (pick === 'thread' && attachableThreads.length)}
            {@render keys(!pick)}
          {/if}
        </div>
      {:else if showMentions}
        <div class="ui-popover options commands mentions" popover="manual" {@attach show}>
          {#if mentionMatches.length}
            <div role="group" aria-label="Mention agent">
              {#each mentionMatches as target (target)}
                <button aria-label={'@' + target} aria-current={target === agent} onkeydown={commandKey} onclick={() => selectMention(target)}>
                  <span class="thread-option">
                    <AgentIcon agent={target} size={14} />
                    <span>@{target}</span>
                    <small>{agents[target].name}{thread && target !== agent ? ' · ' + contextModes['cold-read'].label : ''}</small>
                    {#if target === agent}<Check size={16} />{/if}
                  </span>
                </button>
              {/each}
            </div>
          {/if}
          {#if files?.length}
            <div role="group" aria-label="Files and folders">
              {#each files as path (path)}
                {const split = $derived(path.lastIndexOf('/', path.length - 2) + 1)}
                <button aria-label={path} title={path} onkeydown={commandKey} onclick={() => selectFile(path)}>
                  <span class="thread-option">
                    {#if path.endsWith('/')}<Folder size={14} />{:else}<FileText size={14} />{/if}
                    <span class="truncate">{path.slice(split)}</span>
                    <small class="truncate folder">{path.slice(0, split)}</small>
                  </span>
                </button>
              {/each}
            </div>
          {:else if !mentionMatches.length}
            <p class="thread-option" role="status">
              {#if files === undefined}Searching project files…
              {:else if files === null}Couldn’t search project files.
              {:else}No matching files or folders.{/if}
              <small><kbd class="keycap">Esc</kbd> to keep text</small>
            </p>
          {/if}
          {#if mentionMatches.length || files?.length}{@render keys(true)}{/if}
        </div>
      {/if}
      <div class="toolbar">
        {#if project}
          <button class="icon" aria-label="Reference project files" title="Reference project files (or type @)" onclick={referenceFiles}>
            <Paperclip size={18} />
          </button>
        {/if}
        {#if shown.length}
          <div class="agents" role="group" aria-label="Choose an agent" style:--others={shown.length - 1}>
            {#each providers as { id, active, name } (id)}
              <button aria-pressed={active} aria-label={active ? name + ' model: ' + (selected('model') ?? 'default') : name}
                aria-expanded={active ? picker === 'model' : undefined}
                title={active ? project ? 'Choose ' + name + ' model' : 'Open a project to choose a model' : name}
                disabled={(active && (thread?.busy || configuring || !available)) || (!active && !!thread?.busy)}
                onclick={() => {
                  if (active) void toggle('model')
                  else onagent(id)
                }}>
                <AgentIcon agent={id} />
                <span class="label" aria-hidden={!active}>
                  <span class="truncate">{(active && selected('model')) || name}</span>
                  <ChevronDown size={14} />
                </span>
              </button>
            {/each}
          </div>
        {:else}
          <button class="setup" onclick={onsetup}><Bot size={17} />Open agent settings</button>
        {/if}
        {#if shown.length && project}
          <!-- Unavailable controls stay in place so switching agents doesn't rearrange the toolbar. -->
          <button class={['effort', { missing: !hasEffort }]} aria-label="Reasoning effort" aria-describedby="current-effort"
            title={hasEffort ? 'Reasoning effort' : agents[agent].name + ' doesn’t offer effort levels for this session'}
            disabled={thread?.busy || configuring || !hasEffort} aria-expanded={picker === 'thought_level'}
            onclick={() => toggle('thought_level')}>
            <ChartNoAxesColumn size={14} />
            <span class="truncate" id="current-effort">{selected('thought_level') ?? 'Effort'}</span>
            <ChevronDown size={12} />
          </button>
          <span class="rule"></span>
          <button class={['mode', { missing: !available }]} title={settings ? 'Permission mode · ' + mode : 'Check permission mode'}
            aria-label="Permission mode" aria-describedby="current-mode"
            disabled={thread?.busy || configuring || !available} aria-expanded={picker === 'mode'}
            onclick={() => toggle('mode')}>
            <Shield size={14} />
            <span class="truncate" id="current-mode">{mode}</span>
            <ChevronDown size={12} />
          </button>
        {/if}
        {#if !project}
          <button class="open-project" aria-label="Open project" aria-describedby="folder-trust" onclick={() => onproject()}>
            <FolderOpen size={16} />Open project<kbd class="keycap">{modifier}+O</kbd>
          </button>
        {:else if thread?.busy}
          {#if canSend}
            <button class="send" title={`Queue message (${sendKey})` + (thread.steerable ? ` · Send now (${modifier}+Shift+Enter)` : '')} aria-label="Queue message" onclick={() => submit()}>
              <ArrowUp size={20} />
            </button>
          {/if}
          <button class="send stop" title="Stop (Esc)" aria-label="Stop" onclick={oncancel}>
            <Square size={14} fill="currentColor" />
          </button>
        {:else}
          <button class="send" title={`Send (${sendKey})`} aria-label="Send" disabled={!canSend} onclick={() => submit()}>
            <ArrowRight size={20} />
          </button>
        {/if}
      </div>
      {#if picker && shown.length}
        <div class={['ui-popover', 'options', { end: picker === 'mode' }]} popover="manual" {@attach show}>
          <div class="settings" role="group" aria-label={groups[picker]}>
            {#if configuring}
              <p role="status">Loading {agents[agent].name} settings…</p>
            {:else if choices?.options.length}
              {#each choices.options as item, i (item.value)}
                {const description = $derived(picker === 'mode' && item.description)}
                <button aria-pressed={item.value === choices.current}
                  aria-label={item.name} aria-describedby={description ? 'mode-' + i : undefined}
                  title={description || undefined}
                  onkeydown={commandKey} onclick={() => picker && choose(picker, item.value)}>
                  {item.name}
                  {#if description}<span class="description" id={'mode-' + i}>{description}</span>{/if}
                  <Check size={16} />
                </button>
              {/each}
            {:else if picker === 'mode'}
              <p role="status">{agents[agent].name} doesn’t offer permission controls for this session. It may run tools without asking you.</p>
            {:else}
              <p role="status">{agents[agent].name} doesn’t offer {picker === 'model' ? 'model selection' : 'effort levels'} for this session.</p>
            {/if}
          </div>
          {#if !configuring && choices?.options.length}{@render keys()}{/if}
        </div>
      {/if}
    </div>
    {#if notice}
      <div class={['limit', { reached: notice.reached }]} role="status">
        <strong>{notice.message}</strong>
        <span>{notice.detail}</span>
        {#if notice.reached && notice.switchTo && oncontinuewith}
          <button onclick={() => oncontinuewith(notice.switchTo!)}>Continue with {agents[notice.switchTo].name}</button>
        {/if}
        <button popovertarget="usage">View usage</button>
      </div>
    {/if}
    {#if !project}
      <p class="trust" id="folder-trust">Only open folders you trust. Agents can start there without asking again.</p>
    {:else if onissue}
      <div class="quick" role="group" aria-label="Start a task">
        {#if available && !value && !attachments?.length && !attaching.length && !error && !notice}
          {@render shortcuts?.()}
        {/if}
        <button onclick={onissue}><CircleDot size={15} />Start from an issue</button>
      </div>
    {/if}
    {#if agent === 'claude' && !thread && (onterminal || available)}
      <div class="terminal">
        <span>Or run Claude Code in a terminal</span>
        {#if onterminal}
          <button onclick={onterminal}><Terminal size={15} />Open terminal</button>
        {:else}
          <button onclick={onsetup}>Set up CLI</button>
        {/if}
      </div>
    {/if}
    {#if error}
      <p class="error" role="alert">
        {error.message}
        {#if error.setup && shown.length}
          <button onclick={onsetup}>Open agent settings</button>
        {:else}
          <button onclick={() => { error = undefined; focus() }}>Dismiss</button>
        {/if}
      </p>
    {:else if !available && (shown.length || project)}
      <p class={['error', { missingAgent: !shown.length }]} role="status">
        {#if shown.length}
          {agents[agent].name} chat is unavailable.
          <button onclick={onsetup}>Open agent settings</button>
        {:else}
          Install Codex, Claude Code or Antigravity to start chatting.
        {/if}
      </p>
    {/if}
  {/if}
</section>

<style>
  section { flex: none; display: flex; flex-direction: column; width: var(--content); margin: 0 auto 34px; }
  .welcome {
    width: 100%;
    max-height: 100%;
    margin: 0;
    align-items: center;
    padding-block: max(24px, 50dvh - 350px) 24px;
  }
  .sky {
    flex-shrink: 1;
    width: min(792px, 100% - 40px);
    height: auto;
    min-height: 84px;
    max-height: clamp(160px, 100dvh - 425px, 250px);
    object-fit: contain;
  }
  h1 {
    flex: none;
    font: 400 43px/51px var(--font-display);
    letter-spacing: -.032em;
    color: var(--display);
    margin: var(--space-4) 0 var(--space-6);
    text-align: center;
  }
  .composer {
    anchor-name: --composer;
    container-type: inline-size;
    /* Controls sit 15px from every edge. Text lines up with the paperclip inside its button.
       The window zooms to 80%, so multiples of 2.5px keep nested edges on whole screen pixels. */
    padding: 15px;
    background: linear-gradient(108deg, color-mix(in srgb, var(--accent) 4%, var(--surface)), var(--surface) 50%, color-mix(in srgb, var(--nimbus-rose) 4%, var(--surface)));
    border: 1px solid var(--edge);
    border-radius: 24px;
    box-shadow: var(--shadow-card);
    transition: border-color var(--fast);
  }
  .welcome .composer { flex: none; width: var(--content); }
  .composer:focus-within { border-color: color-mix(in srgb, var(--accent) 44%, var(--edge)); }
  .composer.dragging { border-color: var(--accent); background: var(--accent-soft); }
  .context { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; max-height: 90px; margin-bottom: var(--space-2); overflow-y: auto; }
  .attached { display: contents; }
  .message { position: relative; margin: 2px 6px 0; }
  /* Both wrap at the same width, with or without a scrollbar. */
  textarea, .marks {
    padding: 0;
    font: inherit;
    font-size: max(16px, var(--thread-size, 16px));
    letter-spacing: -.01em;
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: break-word;
    scrollbar-width: thin;
    scrollbar-gutter: stable;
  }
  textarea {
    position: relative;
    display: block;
    resize: none;
    width: 100%;
    margin: 0;
    field-sizing: content;
    min-height: 48px;
    max-height: min(26dvh, 220px);
    overflow-y: auto;
    background: none;
    border: none;
    outline: none;
    color: var(--text);
  }
  .marks { position: absolute; inset: 0; overflow: hidden; color: transparent; }
  mark { color: inherit; background: var(--pressed); border-radius: var(--space-1); }
  .welcome textarea { min-height: 70px; }
  textarea::placeholder { color: var(--muted); }
  .toolbar, .closed, .agents { display: flex; align-items: center; }
  .toolbar { margin-top: var(--space-3); }
  .toolbar .icon { margin-right: var(--space-2); }
  .open-project, .setup { gap: 7px; font-size: var(--text-body); font-weight: 500; border-radius: var(--radius-xl); height: 37px; }
  .open-project { margin-left: auto; padding: 0 10px 0 14px; background: var(--accent); color: var(--on-accent); }
  .open-project:hover { background: var(--focus); }
  .open-project:focus-visible, .send:focus-visible { outline-offset: 2px; }
  .open-project kbd { margin-left: 3px; color: inherit; background: color-mix(in srgb, var(--on-accent) 8%, transparent); border-color: color-mix(in srgb, var(--on-accent) 32%, transparent); box-shadow: none; }
  .setup { margin-right: auto; padding: 0 10px; color: var(--accent); }
  .setup:hover { background: var(--hover); }
  /* A tight toolbar shrinks in stages: the divider, model, then mode.
     Even a sliver taken from a label would add an ellipsis. */
  .rule {
    flex: 0 1e12 9px;
    min-width: 1px;
    height: 16px;
    background: linear-gradient(var(--edge), var(--edge)) center / 1px 100% no-repeat;
  }
  .send {
    flex: none;
    /* Built like the agent picker, so both come out the same height at any scale. */
    box-sizing: content-box;
    width: 35px;
    height: 35px;
    border: 1px solid transparent;
    margin-left: 8px;
    border-radius: 50%;
    justify-content: center;
    background: var(--accent);
    color: var(--on-accent);
  }
  .send :global(svg) { stroke-width: 2.1; }
  .send:hover:enabled { background: var(--focus); }
  .send:disabled { background: var(--pressed); color: var(--muted); }
  .stop { background: var(--raised); border-color: var(--edge-strong); color: var(--text); }
  .stop:hover:enabled { background: var(--diff-remove); border-color: var(--danger); color: var(--danger); }
  .agents {
    flex-shrink: 1e6;
    /* Room for a short model name plus an icon for each other agent. */
    min-width: calc(85px + var(--others) * 37.5px);
    margin-right: auto;
    padding: 2.5px;
    gap: 2.5px;
    background: var(--panel);
    border: 1px solid var(--edge);
    border-radius: 22px;
  }
  .agents:not(:has([aria-pressed="true"])) { min-width: max-content; }
  .agents + button { margin-left: 8px; }
  .agents button {
    flex: none;
    justify-content: center;
    height: 30px;
    padding-inline: 8px;
    border: 1px solid transparent;
    border-radius: 20px;
  }
  .agents [aria-pressed="true"] {
    flex: 1 1 auto;
    min-width: 0;
    /* A chevron has 3px of empty space on each side. Leave it out, so the visible gaps match. */
    padding-inline: 12px 9px;
    font-weight: 500;
    background: var(--selected);
    border-color: var(--edge);
  }
  /* The selected agent opens into a pill with its model. The others fold back to an icon. */
  .label {
    display: flex;
    align-items: center;
    min-width: 0;
    width: 0;
    overflow: hidden;
    visibility: hidden;
    opacity: 0;
    transition: opacity var(--fast);
  }
  [aria-pressed="true"] .label { width: auto; visibility: visible; opacity: 1; }
  .label .truncate { flex: none; max-width: 186px; margin-inline: 7px 4px; }
  [aria-pressed="true"] .truncate { flex: 0 1 auto; }
  .effort, .mode { height: 30px; padding-inline: 9px; gap: 7px; border-radius: var(--radius-md); font-size: var(--text-body); }
  /* Icons keep empty space inside their boxes. Pull it in, so spacing is measured from the drawing. */
  .effort > :global(svg), .mode > :global(svg:last-child) { margin-inline: -2.5px; }
  .mode > :global(svg:first-child) { margin-inline: -2px; }
  .effort { flex: none; max-width: 134px; }
  /* Only as wide as its name. The cap keeps a long one from crowding the toolbar. */
  .mode { flex: 0 1 auto; min-width: 72px; max-width: 180px; }
  .missing { opacity: .4; }
  .toolbar button[aria-expanded] :global(svg:last-child) { color: var(--muted); }
  .toolbar button[aria-expanded="true"] :global(svg:last-child) { transform: rotate(180deg); }
  .agents button:hover:enabled, .effort:hover:enabled, .mode:hover:enabled { background: var(--pressed); }
  .toolbar button[aria-expanded="true"] { anchor-name: --picker; background: var(--accent-soft); color: var(--focus); }
  /* Lists float over the page. Opening one must never move the composer or conversation. */
  .options {
    inset: auto;
    position-anchor: --picker;
    position-area: top span-right;
    position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
    width: max-content;
    min-width: 160px;
    max-width: min(320px, 100% - 16px);
    margin: 6px 0;
    padding: var(--space-1);
    font-size: var(--text-body);
    overscroll-behavior: contain;
    transition: opacity var(--fast);
  }
  @starting-style { .options { opacity: 0; } }
  .settings { max-height: 216px; overflow-y: auto; overscroll-behavior: contain; }
  .options.end { position-area: top span-left; }
  .welcome .options { position-area: bottom span-right; }
  .welcome .options.end { position-area: bottom span-left; }
  .commands { position-anchor: --composer; position-area: top center; width: 100%; max-width: 100%; max-height: 256px; scroll-padding-bottom: 40px; }
  .welcome .commands { position-area: bottom center; }
  .options button {
    position: relative;
    width: 100%;
    min-height: 32px;
    padding: var(--space-1) var(--space-3);
    gap: var(--space-4);
    justify-content: space-between;
    border-radius: var(--radius-md);
    text-align: left;
    overflow-wrap: anywhere;
  }
  .options button + button { margin-top: 1px; }
  .options button:not(.primary):hover { background: var(--hover); }
  .options button[aria-pressed="true"], .commands button:focus-visible,
  .message:focus-within ~ .mentions > :first-child > button:first-child,
  .message:focus-within ~ .slash > button:first-child { background: var(--selected); }
  .settings [aria-pressed="false"] :global(svg) { visibility: hidden; }
  .settings :global(svg), .commands [aria-current="true"] :global(svg) { color: var(--accent); }
  .commands :global(svg) { color: var(--muted); }
  .commands form { display: flex; gap: var(--space-2); padding: 6px; }
  .commands input { flex: 1; min-width: 0; padding: 5px 10px; background: var(--panel); border: 1px solid var(--edge); border-radius: var(--radius-md); }
  .commands form button { width: auto; flex: none; }
  .options p { color: var(--muted); padding: 6px 8px; }
  .options small, .hint { color: var(--muted); font-size: var(--text-sm); font-weight: 400; }
  .hint { margin-left: 6px; }
  .commands button > span { min-width: 0; }
  /* Rows start and end in line with the message below or above them. */
  .commands button, .commands p { padding-inline: 17px; }
  .keys {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: var(--space-3);
    position: sticky;
    bottom: 0;
    padding: 7px var(--space-2) 3px;
    margin-top: var(--space-1);
    background: var(--surface);
    border-top: 1px solid var(--edge);
    color: var(--muted);
    font-size: var(--text-sm);
    white-space: nowrap;
  }
  .keys span { display: flex; align-items: center; gap: var(--space-1); }
  .commands:focus-within .complete, .commands:not(:focus-within) .choose { display: none; }
  .commands .keys { padding-inline: 17px; gap: var(--space-4); }
  .commands [role="group"] + [role="group"] { margin-top: var(--space-1); padding-top: var(--space-1); border-top: 1px solid var(--edge); }
  .slash { grid-template-columns: fit-content(45%) minmax(0, 1fr); column-gap: 12px; }
  .slash:popover-open { display: grid; }
  .slash > * { grid-column: 1 / -1; }
  .slash button { display: grid; grid-template-columns: subgrid; align-content: center; align-items: baseline; }
  .slash button > :only-child { grid-column: 1 / -1; }
  .thread-option { display: flex; align-items: center; gap: 8px; min-width: 0; width: 100%; }
  .thread-option small { margin-left: auto; flex: none; max-width: 50%; }
  .thread-option .folder { margin-left: 0; flex: 0 1 auto; }
  .thread-icons { display: inline-flex; align-items: center; gap: 3px; flex: none; }
  .description { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  /* In a thread the composer sits at the bottom, so notices go above it and it stays put. */
  .error { order: -1; font-size: var(--text-body); color: var(--danger); padding: 0 22px 12px; overflow-wrap: anywhere; }
  .welcome .error, .trust { order: 0; width: var(--content); padding: 12px 0 0; text-align: center; }
  .missingAgent, .trust { font-size: var(--text-sm); color: var(--muted); }
  .error button { color: var(--accent); display: inline; margin-left: var(--space-1); }
  .error button:hover { text-decoration: underline; }
  .quick { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; width: var(--content); margin-top: var(--space-3); gap: 2px 6px; font-size: var(--text-body); }
  .composer:has(.settings) ~ .quick { visibility: hidden; }
  .quick button { gap: 7px; padding: 7px 10px; border-radius: var(--radius-md); color: var(--accent); }
  .quick button:hover { background: var(--hover); }
  .limit { order: -1; display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px; padding: 0 22px 12px; font-size: var(--text-sm); line-height: 18px; color: var(--muted); }
  .welcome .limit { order: 0; width: var(--content); padding: 12px 22px 0; }
  .limit strong { font-weight: 500; color: var(--warning); }
  .limit.reached strong { color: var(--danger); }
  .limit span { flex: 1; min-width: 120px; }
  .limit button { flex: none; color: var(--accent); }
  .limit button:hover { text-decoration: underline; }
  .closed { gap: 12px; flex-wrap: wrap; justify-content: center; color: var(--muted); }
  .closed button { color: var(--accent); }
  .closed button:hover { text-decoration: underline; }
  .terminal {
    color: var(--muted);
    display: flex;
    gap: 12px;
    align-items: center;
    font-size: var(--text-sm);
    margin-top: 12px;
  }
  .terminal button { color: var(--accent); gap: 5px; flex: none; padding: 4px 0; }
  .terminal button:hover { text-decoration: underline; }
  @container (width < 520px) {
    .toolbar:has(.mode) { display: grid; grid-template-columns: 38px auto 9px minmax(0, 1fr) auto auto; row-gap: 6px; }
    .toolbar:has(.mode) .agents { grid-column: 2 / -1; max-width: 100%; }
    .effort { grid-column: 1 / 3; justify-self: start; }
    .agents + .effort { margin-left: 0; }
    .mode { min-width: 0; justify-self: start; }
    .send:last-child { grid-column: -2; }
  }
  @media (max-height: 720px) {
    h1 { font-size: 36px; line-height: 44px; margin: 10px 0 18px; }
    textarea { min-height: 38px; }
    .welcome textarea { min-height: 48px; }
    section { margin-bottom: 18px; }
  }
</style>
