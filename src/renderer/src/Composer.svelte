<script lang="ts">
  import { tick } from 'svelte'
  import { ArrowRight, ChartNoAxesColumn, Check, ChevronDown, Link2, Paperclip, Shield, Square, Terminal, X } from '@lucide/svelte'
  import {
    agentIds,
    chatAvailable,
    claudeSubscriptionHelp,
    type AgentId,
    type Command,
    type Configuration,
    type ContextMode,
    type LauncherInfo,
    type Project,
    type Setting,
    type Settings
  } from '../../shared/bridge'
  import { agents, errorText, type AttachedThreadRef, type Thread } from './workspace'
  import type { Notice } from './usage.svelte'
  import AgentIcon from './AgentIcon.svelte'
  import blueHour from './blue-hour.png'

  const groups = { model: 'Available models', thought_level: 'Effort levels', mode: 'Permission modes' }
  const contextModes: { id: ContextMode; label: string; hint: string }[] = [
    { id: 'relay', label: 'Relay', hint: 'Summary + git state + negative space' },
    { id: 'cold-read', label: 'Cold read (read-only)', hint: 'Diff + goal only · Read-only' },
    { id: 'full', label: 'Full context', hint: 'Recent turns + git state' }
  ]

  type SlashItem = Command & { builtIn?: 'handoff' | 'thread' }

  let {
    id, thread, project, launcher, agent, notice, settings, commands = [], configuring, preloading = false, configure, onagent, value = $bindable(),
    modifiedEnter, onproject, onsend, oncancel, onnew, onsetup, onterminal,
    contextMode, oncontextmode, showContextBridge = false,
    attachedThreads = [], onattach, ondetach, attachableThreads = [],
    onhandoff, oncontinuewith, otherAvailableAgents = []
  }: {
    id: string
    thread?: Thread
    project?: Project
    launcher: LauncherInfo
    agent: AgentId
    notice?: Notice
    settings?: Settings
    commands?: Command[]
    configuring: boolean
    preloading?: boolean
    configure: (change?: Configuration['change']) => Promise<void>
    onagent: (agent: AgentId) => void
    value: string
    modifiedEnter: boolean
    onproject: (path?: string) => void
    onsend: () => void
    oncancel: () => void
    onnew: () => void
    onsetup: () => void
    onterminal?: () => void
    contextMode?: ContextMode
    oncontextmode?: (mode: ContextMode) => void
    showContextBridge?: boolean
    attachedThreads?: AttachedThreadRef[]
    onattach?: (threadId: string) => void
    ondetach?: (threadId: string) => void
    attachableThreads?: { id: string; title: string; agents: AgentId[]; project: string }[]
    onhandoff?: () => void
    oncontinuewith?: (agent: AgentId) => void
    otherAvailableAgents?: AgentId[]
  } = $props()

  let input = $state<HTMLTextAreaElement>()
  let error = $state('')
  let picker = $state<Setting>()
  let browseCommands = $state(false)
  let browseMentions = $state(false)
  let pickThread = $state(false)
  let box = $state<HTMLDivElement>()
  let providers = $derived(agentIds.map(id => ({
    id, active: agent === id, name: agents[id].name
  })))
  let choices = $derived(picker && settings?.[picker])
  let mode = $derived(selected('mode') ?? (settings ? 'Mode unknown' : 'Permissions'))
  let builtInCommands = $derived.by((): SlashItem[] => {
    const items: SlashItem[] = []
    if (thread && onhandoff) {
      items.push({ name: 'handoff', description: 'Hand off this thread to another agent', builtIn: 'handoff' })
    }
    if (attachableThreads.length && onattach) {
      items.push({ name: 'thread', description: 'Attach another thread as context', builtIn: 'thread' })
    }
    return items
  })
  let matches = $derived.by((): SlashItem[] => {
    if (!browseCommands || picker || pickThread || !/^\/\S*$/.test(value)) return []
    const prefix = value.slice(1).toLowerCase()
    const combined: SlashItem[] = [...builtInCommands, ...commands]
    return combined.filter(command => command.name.toLowerCase().startsWith(prefix))
  })
  let mentionMatches = $derived.by(() => {
    if (!browseMentions || picker || !/^@[a-zA-Z]*$/.test(value)) return []
    const prefix = value.slice(1).toLowerCase()
    return agentIds.filter(id => id.startsWith(prefix) || agents[id].name.toLowerCase().startsWith(prefix))
  })
  let activeContextMode = $derived(contextMode ?? 'relay')
  let activeContextHint = $derived(contextModes.find(item => item.id === activeContextMode)?.hint ?? '')
  // A session with settings already has a running adapter, even after a rescan.
  let available = $derived(!!settings || chatAvailable(launcher))
  let hasEffort = $derived(available && (!settings || !!settings.thought_level))
  let canSend = $derived(!configuring && !thread?.busy && !!value.trim() && available)
  // Chat can't use a Claude subscription, so offer the terminal instead of an error.
  let subscribed = $derived(error === claudeSubscriptionHelp || thread?.messages.at(-1)?.text === claudeSubscriptionHelp)
  let showCommands = $derived(
    (available && browseCommands && !picker && (pickThread || value === '/' || matches.length > 0))
  )
  let showMentions = $derived(!showCommands && browseMentions && !picker && mentionMatches.length > 0)

  // One composer serves every session, so switching doesn't rebuild the page.
  // Clear what belonged to the last session. Async work below checks the ID too.
  $effect.pre(() => {
    void id
    picker = undefined
    browseCommands = false
    browseMentions = false
    pickThread = false
    error = ''
  })

  export function focus() {
    picker = undefined
    browseCommands = false
    browseMentions = false
    pickThread = false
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
    error = ''
    browseCommands = false
    browseMentions = false
    pickThread = false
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
      if (id === session && picker === key && key !== 'mode') {
        box?.querySelector('.options [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
      }
    } catch (e) {
      if (id !== session) return
      picker = undefined
      error = errorText(e)
    }
  }

  async function loadCommands() {
    if (!project) return onproject()
    error = ''
    const session = id
    try {
      await configure()
      if (id === session) input?.focus()
    } catch (e) {
      if (id !== session) return
      browseCommands = false
      error = errorText(e)
    }
  }

  function selectSlashCommand(command: SlashItem) {
    if (command.builtIn === 'handoff') {
      value = ''
      focus()
      onhandoff?.()
      return
    }
    if (command.builtIn === 'thread') {
      pickThread = true
      tick().then(() => {
        const first = box?.querySelector<HTMLButtonElement>('.commands button')
        first?.focus()
      })
      return
    }
    value = '/' + command.name + ' '
    focus()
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
    const button = event.currentTarget
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = event.key === 'ArrowDown' ? button.nextElementSibling : button.previousElementSibling
      if (next instanceof HTMLButtonElement) next.focus()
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
      error = errorText(e)
    }
  }

  function submit() {
    error = ''
    onsend()
  }

  function handleInput(event: Event & { currentTarget: HTMLTextAreaElement }) {
    const text = event.currentTarget.value
    pickThread = false
    browseCommands = text.startsWith('/')
    browseMentions = /^@[a-zA-Z]*$/.test(text)
  }

  function handleKey(event: KeyboardEvent) {
    if (event.isComposing || event.shiftKey) return
    if ((showCommands || showMentions) && event.key === 'Escape') {
      event.stopPropagation()
      browseCommands = false
      browseMentions = false
      pickThread = false
      return
    }
    if ((showCommands || showMentions) && event.key === 'ArrowDown' && !event.ctrlKey && !event.metaKey) {
      const first = box?.querySelector<HTMLButtonElement>('.commands button')
      if (!first) return
      event.preventDefault()
      first.focus()
      return
    }
    if (event.key !== 'Enter') return
    if (modifiedEnter && !event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    if (canSend) submit()
  }

  async function referenceFiles() {
    if (!project) return onproject()
    error = ''
    const session = id
    try {
      const paths = await window.nimbus.pickFiles(project.path)
      if (paths.length && id === session) {
        const references = paths.map(path => '@"' + path + '"').join(' ')
        value = (value ? value.trimEnd() + ' ' : '') + references + ' '
        focus()
      }
    } catch (e) {
      if (id === session) error = errorText(e)
    }
  }
</script>

<svelte:window
  onpointerdown={event => {
    if (!box?.contains(event.target as Node)) {
      picker = undefined
      browseCommands = false
      browseMentions = false
      pickThread = false
    }
  }}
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
    <div class="composer" bind:this={box}>
      {#if attachedThreads.length}
        <div class="attached" aria-label="Attached threads">
          {#each attachedThreads as ref (ref.threadId)}
            <span class="chip" title={ref.summary}>
              <Link2 size={12} />
              <span class="truncate">{ref.title}</span>
              {#if ondetach}
                <button type="button" aria-label={'Detach ' + ref.title} onclick={() => ondetach(ref.threadId)}>
                  <X size={12} />
                </button>
              {/if}
            </span>
          {/each}
        </div>
      {/if}
      <textarea
        bind:this={input}
        bind:value
        onkeydown={handleKey}
        oninput={handleInput}
        onfocus={() => picker = undefined}
        rows="2"
        maxlength="100000"
        placeholder={(thread ? 'Send a follow-up…' : 'Describe a task…') + (commands.length ? ' Type / for commands' : '')}
        aria-label="Message"
        spellcheck="false"
      ></textarea>
      {#if showCommands}
        <div class="options commands" popover="manual" {@attach show} role="group" aria-label={pickThread ? 'Attach thread' : 'Slash commands'}>
          {#if pickThread}
            {#each attachableThreads as item (item.id)}
              <button aria-label={item.title} onkeydown={commandKey} onclick={() => {
                onattach?.(item.id)
                value = ''
                focus()
              }}>
                <span class="thread-option">
                  <span class="thread-icons">
                    {#each item.agents as itemAgent (itemAgent)}<AgentIcon agent={itemAgent} size={13} />{/each}
                  </span>
                  <span class="truncate">{item.title}</span>
                  <small>{item.project}</small>
                </span>
              </button>
            {:else}
              <p role="status">No other threads to attach.</p>
            {/each}
          {:else if configuring || preloading}
            <p role="status">Loading {agents[agent].name} commands…</p>
          {:else if !settings && !matches.some(c => c.builtIn)}
            <button onclick={loadCommands} onkeydown={commandKey}>Load slash commands</button>
          {:else}
            {#each matches as command, i (command.name)}
              <button aria-label={'/' + command.name} aria-describedby={command.description ? 'command-' + i : undefined}
                title={command.description}
                onkeydown={commandKey} onclick={() => selectSlashCommand(command)}>
                <span class="truncate">/{command.name}{#if command.hint} <span class="hint">{command.hint}</span>{/if}
                  {#if command.description}<small id={'command-' + i}>{command.description}</small>{/if}
                </span>
              </button>
            {:else}
              <p role="status">{agents[agent].name} hasn’t provided any slash commands.</p>
            {/each}
          {/if}
        </div>
      {:else if showMentions}
        <div class="options commands" popover="manual" {@attach show} role="group" aria-label="Mention agent">
          {#each mentionMatches as target (target)}
            <button aria-label={'@' + target} onkeydown={commandKey} onclick={() => selectMention(target)}>
              <span class="thread-option">
                <AgentIcon agent={target} size={14} />
                <span>@{target}</span>
                <small>{agents[target].name}{thread && target !== agent ? ' · Cold read' : ''}</small>
              </span>
            </button>
          {/each}
        </div>
      {/if}
      <div class="toolbar">
        <button class="icon" aria-label="Reference project files" title="Reference project files" onclick={referenceFiles}>
          <Paperclip size={18} />
        </button>
        <div class="agents" role="group" aria-label="Choose an agent">
          {#each providers as { id, active, name } (id)}
            <button aria-pressed={active} aria-label={active ? name + ' model: ' + (selected('model') ?? 'default') : name}
              aria-expanded={active ? picker === 'model' : undefined}
              title={active ? 'Choose ' + name + ' model' : name}
              disabled={(active && (thread?.busy || configuring || !available)) || (!active && !!thread?.busy)}
              onclick={() => {
                if (active) void toggle('model')
                else onagent(id)
              }}>
              <AgentIcon agent={id} />
              <!-- Always rendered, so the pill can glide between agents. -->
              <span class="label" aria-hidden={!active}>
                <span class="truncate">{(active && selected('model')) || name}</span>
                <ChevronDown size={14} />
              </span>
            </button>
          {/each}
        </div>
        <!-- Unavailable controls stay in place so switching agents doesn't rearrange the toolbar. -->
        <button class={['effort', { missing: !hasEffort }]} aria-label="Reasoning effort"
          title={hasEffort ? 'Reasoning effort' : agents[agent].name + ' doesn’t offer effort levels for this session'}
          disabled={thread?.busy || configuring || !hasEffort} aria-expanded={picker === 'thought_level'}
          onclick={() => toggle('thought_level')}>
          <ChartNoAxesColumn size={14} />
          <span class="truncate">{selected('thought_level') ?? 'Effort'}</span>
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
        {#if thread?.busy}
          <button class="send" title="Stop" aria-label="Stop" onclick={oncancel}>
            <Square size={14} fill="currentColor" />
          </button>
        {:else}
          <button class="send" title="Send" aria-label="Send" disabled={!canSend} onclick={submit}>
            <ArrowRight size={20} />
          </button>
        {/if}
      </div>
      {#if picker}
        <div class={['options', { end: picker === 'mode' }]} popover="manual" {@attach show} role="group" aria-label={groups[picker]}>
          {#if configuring}
            <p role="status">Loading {agents[agent].name} settings…</p>
          {:else if choices?.options.length}
            {#each choices.options as item, i (item.value)}
              {const description = $derived(picker === 'mode' && item.description)}
              <button aria-pressed={item.value === choices.current}
                aria-label={item.name} aria-describedby={description ? 'mode-' + i : undefined}
                title={description || undefined}
                onclick={() => picker && choose(picker, item.value)}>
                {item.name}
                <!-- Shown as a tooltip, to keep each mode to one line. -->
                {#if description}<span class="description" id={'mode-' + i}>{description}</span>{/if}
                <!-- Every row keeps room for the mark, so choosing one never rewraps the text. -->
                <Check size={14} />
              </button>
            {/each}
          {:else if picker === 'mode'}
            <p role="status">{agents[agent].name} doesn’t offer permission controls for this session. It may run tools without asking you.</p>
          {:else}
            <p role="status">{agents[agent].name} doesn’t offer {picker === 'model' ? 'model selection' : 'effort levels'} for this session.</p>
          {/if}
        </div>
      {/if}
    </div>
    {#if thread && showContextBridge}
      <div class="bridge" role="region" aria-label="Join context">
        <div class="segmented" role="group" aria-label="Context mode">
          {#each contextModes as item (item.id)}
            <button type="button" aria-pressed={activeContextMode === item.id}
              onclick={() => oncontextmode?.(item.id)}>
              {item.label}
            </button>
          {/each}
        </div>
        <span class="bridge-hint truncate" title={activeContextHint}>{activeContextHint}</span>
      </div>
    {/if}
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
    {#if agent === 'claude' && (!thread || subscribed) && (onterminal || available)}
      <div class={['terminal', { subscribed }]} role={error && subscribed ? 'status' : undefined}>
        <span>{error && subscribed ? error : 'Use your subscription in Claude Code'}</span>
        {#if onterminal}
          <button onclick={onterminal}><Terminal size={15} />Open terminal</button>
        {:else}
          <button onclick={onsetup}>Set up CLI</button>
        {/if}
      </div>
    {/if}
    {#if (error && !subscribed) || !available}
      <p class="error" role={error && !subscribed ? 'alert' : 'status'}>
        {(!subscribed && error) || agents[agent].name + ' chat is unavailable.'}
        <button onclick={onsetup}>Open agent settings</button>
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
    font: 400 41px/51px 'Newsreader Variable', Georgia, serif;
    letter-spacing: -.032em;
    color: #f0efed;
    margin: 18px 0 30px;
    text-align: center;
  }
  .composer {
    anchor-name: --composer;
    padding: 18px 16px 14px 20px;
    background: linear-gradient(110deg, #20262a, #202226 50%, #282326);
    border: 1px solid var(--edge);
    border-radius: 24px;
    box-shadow: 0 2px 5px #00000029;
    transition: border-color 150ms;
  }
  .welcome .composer { flex: none; width: var(--content); }
  .composer:focus-within { border-color: #798bb6; }
  .attached { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 240px;
    height: 24px;
    padding: 0 6px 0 8px;
    border-radius: 999px;
    font-size: 12px;
    color: #d6d9e0;
    background: #ffffff0e;
    border: 1px solid var(--edge);
  }
  .chip button {
    color: var(--muted);
    width: 16px;
    height: 16px;
    justify-content: center;
    border-radius: 50%;
  }
  .chip button:hover { color: var(--text); background: #ffffff18; }
  textarea {
    display: block;
    resize: none;
    width: 100%;
    field-sizing: content;
    min-height: 48px;
    max-height: min(26dvh, 220px);
    padding: 0;
    background: none;
    border: none;
    outline: none;
    font: inherit;
    font-size: 16px;
    letter-spacing: -.01em;
    line-height: 24px;
    color: var(--text);
  }
  .welcome textarea { min-height: 70px; }
  textarea::placeholder { color: var(--muted); }
  .toolbar, .closed, .agents { display: flex; align-items: center; }
  .toolbar { margin-top: 8px; }
  .toolbar .icon { color: #cdd2d9; margin: 0 10px 0 -4px; }
  /* A tight toolbar shrinks in stages: the divider, model, then mode.
     Even a sliver taken from a label would add an ellipsis. */
  .rule {
    flex: 0 1e12 9px;
    min-width: 1px;
    height: 16px;
    background: linear-gradient(#454952, #454952) center / 1px 100% no-repeat;
  }
  .send {
    flex: none;
    margin-left: 8px;
    border-radius: 50%;
    width: 36px;
    height: 36px;
    justify-content: center;
    background: #ebedef;
    color: #17191c;
  }
  .send :global(svg) { stroke-width: 2.1; }
  .send:hover:enabled { background: var(--accent); }
  .send:disabled { cursor: default; }
  .agents {
    flex-shrink: 1e6;
    min-width: 176px;
    margin-right: auto;
    padding: 3px;
    gap: 1px;
    background: #17191c;
    border: 1px solid #36393e;
    border-radius: 22px;
  }
  .agents + button { margin-left: 6px; }
  .agents button {
    flex: none;
    height: 32px;
    padding-inline: 8px;
    border: 1px solid transparent;
    border-radius: 20px;
    transition: color 120ms, background 180ms, border-color 180ms, padding 180ms ease-out;
  }
  .agents [aria-pressed="true"] {
    flex: 0 1 auto;
    min-width: 0;
    padding-inline: 12px;
    font-weight: 500;
    background: #32353b;
    border-color: #42454b;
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
    interpolate-size: allow-keywords;
    transition: width 180ms ease-out, opacity 180ms, visibility 180ms;
  }
  [aria-pressed="true"] .label { width: auto; visibility: visible; opacity: 1; }
  .label .truncate { flex: none; max-width: 186px; margin-inline: 7px; }
  [aria-pressed="true"] .truncate { flex: 0 1 auto; }
  .effort, .mode { height: 26px; padding-inline: 7px; gap: 5px; border-radius: 7px; font-size: 13px; }
  .effort { flex: none; max-width: 134px; }
  /* Only as wide as its name. The cap keeps a long one from crowding the toolbar. */
  .mode { flex: 0 1 auto; min-width: 72px; max-width: 180px; }
  .missing { opacity: .4; }
  .toolbar button:disabled { cursor: default; }
  .toolbar button[aria-expanded] :global(svg:last-child) { color: var(--muted); }
  .toolbar button[aria-expanded="true"] :global(svg:last-child) { transform: rotate(180deg); }
  .agents button:hover:enabled, .effort:hover:enabled, .mode:hover:enabled, .options button:hover { background: #ffffff14; }
  .toolbar button[aria-expanded="true"] { anchor-name: --picker; }
  /* Lists float over the page. Opening one must never move the composer or conversation. */
  .options {
    inset: auto;
    position-anchor: --picker;
    position-area: top span-right;
    position-try-fallbacks: flip-block, flip-inline, flip-block flip-inline;
    width: max-content;
    min-width: 160px;
    max-width: min(280px, 100% - 16px);
    max-height: 240px;
    margin: 6px 0;
    padding: 4px;
    font-size: 13px;
    color: var(--text);
    background: linear-gradient(110deg, #20262a, #202226 50%, #282326);
    border: 1px solid var(--edge);
    border-radius: 10px;
    box-shadow: 0 8px 24px #0005;
    scrollbar-width: thin;
    overscroll-behavior: contain;
    overflow-y: auto;
    transition: opacity 120ms;
  }
  @starting-style { .options { opacity: 0; } }
  .options.end { position-area: top span-left; }
  .welcome .options { position-area: bottom span-right; }
  .welcome .options.end { position-area: bottom span-left; }
  .commands { position-anchor: --composer; position-area: top center; width: 100%; max-width: 100%; max-height: 200px; }
  .welcome .commands { position-area: bottom center; }
  .options button {
    position: relative;
    width: 100%;
    min-height: 28px;
    padding: 4px 8px;
    gap: 16px;
    justify-content: space-between;
    border-radius: 6px;
    text-align: left;
    overflow-wrap: anywhere;
  }
  .options button + button { margin-top: 1px; }
  .options [aria-pressed="true"] { background: #373e43; }
  .options :global(svg) { color: #a4e2dc; visibility: hidden; }
  .options [aria-pressed="true"] :global(svg) { visibility: visible; }
  .options p { color: var(--muted); padding: 6px 8px; }
  .options small, .hint { color: var(--muted); font-size: 12px; font-weight: 400; }
  .options small { margin-left: 8px; }
  .hint { margin-left: 6px; }
  .commands button > span { min-width: 0; }
  .thread-option { display: flex; align-items: center; gap: 8px; min-width: 0; width: 100%; }
  .thread-option small { margin-left: auto; flex: none; }
  .thread-icons { display: inline-flex; align-items: center; gap: 3px; flex: none; }
  .description { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  /* In a thread the composer sits at the bottom, so notices go above it and it stays put. */
  .bridge {
    order: -1;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 12px;
    padding: 0 12px 10px;
    font-size: 12px;
    color: var(--muted);
  }
  .segmented {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    background: #17191c;
    border: 1px solid #36393e;
    border-radius: 999px;
  }
  .segmented button {
    height: 22px;
    padding-inline: 10px;
    border-radius: 999px;
    color: var(--muted);
    white-space: nowrap;
  }
  .segmented button:hover { color: var(--text); }
  .segmented button[aria-pressed="true"] {
    background: #32353b;
    color: var(--text);
  }
  .bridge-hint { min-width: 0; flex: 1; }
  .error { order: -1; font-size: 13px; color: #ffb8a5; padding-bottom: 10px; }
  .welcome .error { order: 0; padding: 12px 0 0; }
  .error button { color: var(--accent); display: inline; }
  .limit { order: -1; display: flex; align-items: baseline; flex-wrap: wrap; gap: 6px 12px; padding: 0 20px 12px; font-size: 13px; line-height: 18px; color: var(--muted); }
  .welcome .limit { order: 0; width: var(--content); padding: 14px 20px 0; }
  .limit strong { font-weight: 400; color: #ffb8a5; }
  .limit.reached strong { color: #ffb8b8; }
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
    font-size: 13px;
    margin-top: 12px;
  }
  .terminal button { color: var(--accent); gap: 5px; flex: none; padding: 4px 0; }
  .terminal button:hover { text-decoration: underline; }
  .terminal.subscribed { max-width: min(100%, var(--content)); gap: 16px; }
  .terminal.subscribed button { color: var(--text); background: var(--selected); border-radius: 7px; padding: 6px 12px; }
  @media (max-height: 720px) {
    h1 { font-size: 36px; line-height: 44px; margin: 10px 0 18px; }
    textarea { min-height: 38px; }
    .welcome textarea { min-height: 48px; }
    section { margin-bottom: 18px; }
  }
</style>
