<script lang="ts">
  import { onMount } from 'svelte'
  import { ArrowDown, ArrowUpRight, Check, ChevronDown, CircleAlert, Copy, FileDiff, GitBranch, Lightbulb, LoaderCircle, Pencil, Terminal } from '@lucide/svelte'
  import type { AgentId } from '../../shared/bridge'
  import AgentIcon from './AgentIcon.svelte'
  import Attachments from './Attachments.svelte'
  import { splitReferences } from './attachments'
  import FindBar from './FindBar.svelte'
  import Markdown from './Markdown.svelte'
  import { preferences } from './preferences.svelte'
  import SubagentCard from './SubagentCard.svelte'
  import ToolDetails from './ToolDetails.svelte'
  import {
    activeSubagents, agents, contextModes, currentStep, duration, findSubagent, isToolRunning, plainOutput, threadParticipants,
    type Message, type Thread
  } from './workspace'

  let {
    thread, hidden = false, onbranch, onpromote, onedit, onreview, ontoggle,
    onselectthread, onstopsubagent, onmessagesubagent, onapplysubagent, ondiscardsubagent, onopensubagentthread
  }: {
    thread: Thread
    // Stays on the page behind the changes, so it keeps its place.
    hidden?: boolean
    onreview: (turn: string) => void
    // Undoes what a turn did to the files, or puts it back.
    ontoggle: (turn: string) => Promise<void>
    // Replaces a message and everything after it.
    onedit?: (messageId: string, text: string) => void
    onbranch?: (messageId: string) => void
    onpromote?: (agent: AgentId, messageId: string) => void
    onselectthread?: (threadId: string) => void
    onstopsubagent?: (id: string) => void
    onmessagesubagent?: (id: string, text: string) => void
    onapplysubagent?: (id: string) => void
    ondiscardsubagent?: (id: string) => void
    onopensubagentthread?: (id: string) => void
  } = $props()

  let multiAgent = $derived(threadParticipants(thread).length > 1)
  let runningSubagents = $derived(activeSubagents(thread))
  let step = $derived(currentStep(thread))

  // Replies that were already here when the thread opened show in full right away.
  let opened = $state(false)
  onMount(() => { opened = true })

  let content = $state<HTMLDivElement>()
  let jumpToLatest = $state<() => void>()
  let finding = $state(false)
  let findBar = $state<FindBar>()

  export function find() {
    if (finding) findBar?.focus()
    finding = true
  }

  export function followReply() {
    jumpToLatest?.()
  }

  let editing = $state<{ id: string; text: string }>()
  let toggling = $state(false)
  let copyResult = $state<{ id: string; failed: boolean }>()

  async function copyReply({ id, text }: Message) {
    try {
      await window.nimbus.copyText(text)
      copyResult = { id, failed: false }
    } catch {
      copyResult = { id, failed: true }
    }
  }

  $effect(() => {
    if (!copyResult) return
    const timer = setTimeout(() => copyResult = undefined, 2000)
    return () => clearTimeout(timer)
  })

  async function toggleTurn(turn: string) {
    toggling = true
    await ontoggle(turn).finally(() => toggling = false)
  }

  function resend() {
    if (!editing?.text.trim() || thread.busy) return
    const { id, text } = editing
    editing = undefined
    onedit?.(id, text.trim())
  }

  function editKey(event: KeyboardEvent) {
    if (event.isComposing) return
    if (event.key === 'Escape') {
      event.stopPropagation()
      editing = undefined
    } else if (event.key === 'Enter' && !event.shiftKey && (!preferences.modifiedEnter || event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      resend()
    }
  }

  let now = $state(Date.now())
  $effect(() => {
    if (!thread.busy && !runningSubagents.length) return
    now = Date.now()
    const timer = setInterval(() => now = Date.now(), 1000)
    return () => clearInterval(timer)
  })

  function openSubagentSession(sessionId: string) {
    const sub = findSubagent(thread, sessionId)
    if (sub) sub.expanded = true
  }

  // The latest lines of a command that's still going. Quick ones finish before this would show.
  function latestOutput({ tool, output, expanded, since }: Message) {
    if (!output || expanded !== undefined || !thread.busy || !isToolRunning(tool) || now - (since ?? now) < 1000) return ''
    return plainOutput(output.slice(-4000)).split('\n').slice(-8).join('\n')
  }

  function watchSize(node: HTMLElement) {
    const log = node.parentElement!
    let follow = true
    let previous = 0
    let height = log.clientHeight
    let length = log.scrollHeight
    let scrolledAt = -Infinity
    const atEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60
    function updateJump() {
      if (node === content) jumpToLatest = follow ? undefined : jump
    }
    function jump() {
      follow = true
      resize()
    }
    function onscroll() {
      // More chunks can arrive between our scroll and its event. Only a
      // backwards scroll should turn off following the latest reply.
      const resized = log.clientHeight !== height
      height = log.clientHeight
      // A row that disappears as others arrive also moves the page back, without anyone scrolling.
      const changed = log.scrollHeight !== length
      length = log.scrollHeight
      const chosen = !changed || finding || performance.now() - scrolledAt < 500
      if (atEnd()) follow = true
      else if (!resized && chosen && log.scrollTop < previous) follow = false
      previous = log.scrollTop
      updateJump()
    }
    function onscrollup(event: WheelEvent | KeyboardEvent) {
      if ('deltaY' in event ? event.deltaY < 0 : /^(PageUp|Home|ArrowUp)$/.test(event.key)) scrolledAt = performance.now()
    }
    function onclick(event: MouseEvent) {
      // Keep the row under the pointer when it opens. Following would scroll it away.
      if (event.target instanceof Element && event.target.closest('summary')) {
        follow = false
        updateJump()
      }
    }
    function resize() {
      // Hidden behind the changes, it has no size and is at no particular place.
      if (!log.clientHeight) return
      if (follow) {
        log.scrollTop = log.scrollHeight
        previous = log.scrollTop
        height = log.clientHeight
      } else if (atEnd()) {
        follow = true
      }
      length = log.scrollHeight
      updateJump()
    }
    log.addEventListener('scroll', onscroll)
    log.addEventListener('wheel', onscrollup, { passive: true })
    window.addEventListener('keydown', onscrollup)
    node.addEventListener('click', onclick)
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    observer.observe(log)
    return () => {
      log.removeEventListener('scroll', onscroll)
      log.removeEventListener('wheel', onscrollup)
      window.removeEventListener('keydown', onscrollup)
      node.removeEventListener('click', onclick)
      observer.disconnect()
    }
  }

  // Open the row and render its content together, so it only resizes once.
  function toggle(event: MouseEvent, message: Thread['messages'][number]) {
    event.preventDefault()
    message.expanded = !message.expanded
  }

  function hasDiff(tool: Thread['messages'][number]['tool']) {
    return !!tool?.content?.some(item => item.type === 'diff')
  }
</script>

{#if finding && !hidden}<FindBar bind:this={findBar} {content} onclose={() => finding = false} />{/if}
<div class="log" role="log" aria-label="Conversation" {hidden}>
  <div class="messages" bind:this={content} {@attach watchSize}>
    {#each thread.messages as message (message.id)}
      {#if message.type === 'user'}
        {#if message.attachments?.length}
          <div class="attachments" role="group" aria-label="Attachments">
            <div><Attachments items={message.attachments.filter(item => item.kind === 'image')} sent /></div>
            <div><Attachments items={message.attachments.filter(item => item.kind !== 'image')} sent /></div>
          </div>
        {/if}
        {#if editing?.id === message.id}
          <div class="edit">
            <textarea aria-label="Edit message" maxlength="100000" spellcheck="false" bind:value={editing.text} onkeydown={editKey}
              {@attach node => { node.focus(); node.setSelectionRange(node.value.length, node.value.length) }}></textarea>
            <div class="edit-actions">
              <small>Replaces this message and everything after it. File changes stay.</small>
              <button type="button" class="ui-button" onclick={() => editing = undefined}>Cancel</button>
              <button type="button" class="ui-button primary" disabled={!editing.text.trim() || thread.busy} onclick={resend}>Resend</button>
            </div>
          </div>
        {:else if message.text}
          <div class="prompt">
            {#if onedit && !thread.busy}
              <button class="icon" type="button" aria-label="Edit message" title="Edit and resend"
                onclick={() => editing = { id: message.id, text: message.text }}><Pencil size={14} /></button>
            {/if}
            <p class="user">{#each splitReferences(message.text) as part, i (i)}{#if part.reference}<span class="reference">{part.text}</span>{:else}{part.text}{/if}{/each}</p>
          </div>
        {/if}
      {:else if message.type === 'divider'}
        <div class="divider">
          <div class="divider-line">
            {#if message.agent}<AgentIcon agent={message.agent} size={13} />{/if}
            {#if message.linkedThreadId && onselectthread}
              <button type="button" class="divider-link" onclick={() => onselectthread(message.linkedThreadId!)}>
                <span>{message.text}</span>
                <ArrowUpRight size={13} />
              </button>
            {:else}
              <span>{message.text}</span>
            {/if}
          </div>
          {#if message.contextDetail}
            <details class="context-detail">
              <summary>Context details<ChevronDown size={13} /></summary>
              <pre>{message.contextDetail}</pre>
            </details>
          {/if}
        </div>
      {:else if message.type === 'subagent'}
        {const sub = $derived(message.subagentId ? findSubagent(thread, message.subagentId) : undefined)}
        {#if sub}
          <SubagentCard
            subagent={sub}
            onstop={onstopsubagent}
            onmessage={onmessagesubagent}
            onapplyworktree={onapplysubagent}
            ondiscardworktree={ondiscardsubagent}
            onopenasthread={onopensubagentthread}
            {onselectthread}
          />
        {/if}
      {:else if message.turn}
        {const turn = $derived(message.turn)}
        <div class={['notice turn', { undone: turn.undone }]} role="group" aria-label="File changes">
          <FileDiff size={15} />
          <span>{turn.files} {turn.files === 1 ? 'file' : 'files'} changed {#if turn.added || !turn.removed}<ins>+{turn.added}</ins>{/if} {#if turn.removed}<del>−{turn.removed}</del>{/if}</span>
          {#if turn.undone}<small class="ui-badge">Undone</small>{/if}
          <!-- A discarded worktree took its files with it. -->
          {#if turn.project === thread.project.path}
            <button type="button" onclick={() => onreview(turn.id)}>Review</button>
            <button type="button" disabled={thread.busy || toggling} title={thread.busy ? 'Wait for the agent to finish' : undefined}
              onclick={() => toggleTurn(turn.id)}>{turn.undone ? 'Redo' : 'Undo'}</button>
          {/if}
        </div>
      {:else if message.type === 'text'}
        {const speaker = $derived(message.agent ?? thread.agent)}
        <div class="response">
          <div class="author">
            <AgentIcon agent={speaker} size={19} />
            <span>{agents[speaker].name}</span>
            {#if message.contextMode === 'cold-read'}
              <span class="pill ui-badge" data-tone="accent">{contextModes['cold-read'].label}</span>
              {#if onpromote && !thread.busy && !message.promoted}
                <button class="promote" type="button" onclick={() => onpromote(speaker, message.id)}>
                  Let it make changes
                </button>
              {/if}
            {/if}
            {#if message.text}
              {#if copyResult?.id === message.id}
                <small role="status" class={{ failure: copyResult.failed }}>{copyResult.failed ? 'Couldn’t copy reply' : 'Copied'}</small>
              {/if}
              <button class="copy" type="button" aria-label="Copy reply" title="Copy reply" onclick={() => copyReply(message)}>
                <Copy size={14} />
              </button>
            {/if}
            {#if onbranch}
              <button class="branch" type="button" aria-label="Branch from here" title="Branch from here"
                onclick={() => onbranch(message.id)}>
                <GitBranch size={13} /><span>Branch from here</span>
              </button>
            {/if}
          </div>
          <Markdown text={message.text} live={opened} />
        </div>
      {:else if message.type === 'thought'}
        <details open={message.expanded}>
          <summary onclick={event => toggle(event, message)}>
            {#if multiAgent && message.agent}<AgentIcon agent={message.agent} size={13} />{/if}
            <Lightbulb size={15} />
            <span>Reasoning</span>
            <ChevronDown size={15} />
          </summary>
          {#if message.expanded}<div class="thought"><Markdown text={message.text} /></div>{/if}
        </details>
      {:else if message.plan}
        <section aria-label="Plan">
          <div class="plan-head">
            <div class="plan-title">
              {#if multiAgent && message.agent}<AgentIcon agent={message.agent} size={13} />{/if}
              <strong>Plan</strong>
            </div>
            {#if onbranch}
              <button class="branch" type="button" aria-label="Branch from here" title="Branch from here"
                onclick={() => onbranch(message.id)}>
                <GitBranch size={13} /><span>Branch from here</span>
              </button>
            {/if}
          </div>
          {#if message.plan.type === 'markdown'}
            <Markdown text={message.plan.content} />
          {:else}
            {#each message.plan.entries as entry (entry)}
              <div class="step">
                <span>{entry.content}</span>
                <small data-status={entry.status}>{entry.status.replaceAll('_', ' ')}</small>
              </div>
            {/each}
          {/if}
        </section>
      {:else if message.tool}
        {const tool = $derived(message.tool)}
        {const linkedSub = $derived(message.subagentId ? findSubagent(thread, message.subagentId) : undefined)}
        {#if linkedSub}
          <SubagentCard
            subagent={linkedSub}
            fallbackTool={tool}
            onstop={onstopsubagent}
            onmessage={onmessagesubagent}
            onapplyworktree={onapplysubagent}
            ondiscardworktree={ondiscardsubagent}
            onopenasthread={onopensubagentthread}
            {onselectthread}
          />
        {:else}
          {const showBranch = $derived(!!onbranch && hasDiff(tool))}
          {const canOpenSession = $derived(!!tool.content?.some(item => item.type === 'session' && findSubagent(thread, item.sessionId)))}
          {#snippet toolSummary()}
            <span class={['notice', { failure: tool.status === 'failed' }]}>
              {#if multiAgent && message.agent}<AgentIcon agent={message.agent} size={13} />{/if}
              {#if tool.status === 'failed'}<CircleAlert size={15} />
              {:else if tool.status === 'completed'}<Check size={15} />
              {:else}<Terminal size={15} />{/if}
              <span>{message.text}</span>
              {#if tool.status && tool.status !== 'completed'}
                <!-- Claude leaves a command pending while it runs. -->
                <small class="ui-badge" data-tone={tool.status === 'failed' ? 'danger' : isToolRunning(tool) ? 'accent' : undefined}>
                  {(tool.status === 'pending' && message.output ? 'in_progress' : tool.status).replaceAll('_', ' ')}
                </small>
              {/if}
            </span>
          {/snippet}
          {#if tool.content?.length || tool.locations?.length || tool.rawInput != null || tool.rawOutput != null || message.output}
            {const latest = $derived(latestOutput(message))}
            <div class={['tool-wrap', { branchable: showBranch }]}>
              <details open={message.expanded}>
                <summary onclick={event => toggle(event, message)}>{@render toolSummary()}<ChevronDown size={15} /></summary>
                {#if message.expanded}
                  <div class="output">
                    <div {@attach thread.busy && isToolRunning(tool) && watchSize}>
                      <ToolDetails {tool} output={message.output} onopensession={canOpenSession ? openSubagentSession : undefined} />
                    </div>
                  </div>
                {/if}
              </details>
              {#if latest}<pre class="latest" aria-label="Latest output" aria-live="off">{latest}</pre>{/if}
              {#if showBranch}
                <button class="branch overlay" type="button" aria-label="Branch from here" title="Branch from here"
                  onclick={() => onbranch?.(message.id)}>
                  <GitBranch size={13} /><span>Branch from here</span>
                </button>
              {/if}
            </div>
          {:else if showBranch}
            <div class="tool-wrap branchable">
              {@render toolSummary()}
              <button class="branch overlay" type="button" aria-label="Branch from here" title="Branch from here"
                onclick={() => onbranch?.(message.id)}>
                <GitBranch size={13} /><span>Branch from here</span>
              </button>
            </div>
          {:else}
            {@render toolSummary()}
          {/if}
        {/if}
      {:else}
        <div class={['notice', { failure: message.type === 'error' }]}>
          {#if message.type === 'error'}<CircleAlert size={15} />{/if}
          <span>{message.text}</span>
        </div>
      {/if}
    {/each}
    {#if (thread.busy || runningSubagents.length > 0) && !thread.reviews?.length}
      <div class="notice activity">
        <LoaderCircle class="spin" size={15} />
        {#if thread.stopping}
          Stopping {agents[thread.agent].name}…
        {:else}
          <span class="truncate">
            {step.text ?? (thread.busy
              ? agents[thread.agent].name + ' is working…'
              : runningSubagents.length === 1
                ? 'Running ' + runningSubagents[0].title
                : runningSubagents.length + ' subagents running')}
          </span>
          {#if step.since && now - step.since >= 2000}<span class="time" aria-hidden="true">· {duration(now - step.since)}</span>{/if}
        {/if}
      </div>
    {/if}
  </div>
</div>
{#if jumpToLatest && !hidden && !finding}
  <button class="jump ui-popover" type="button" onclick={jumpToLatest}><ArrowDown size={15} />Jump to latest</button>
{/if}

<style>
  .log { anchor-name: --conversation; min-height: 0; flex: 1; margin-bottom: 34px; overflow-y: auto; scrollbar-gutter: stable both-edges; user-select: text; overflow-anchor: none; }
  .log[hidden] { display: none; }
  .jump {
    position: absolute;
    position-anchor: --conversation;
    top: calc(anchor(bottom) + 2px);
    left: anchor(center);
    translate: -50%;
    gap: var(--space-2);
    padding: 5px var(--space-3);
    font-size: var(--text-sm);
    font-weight: 550;
    line-height: 17px;
    border-radius: 999px;
  }
  .jump :global(svg) { color: var(--accent); }
  .jump:hover { background: var(--selected); border-color: var(--edge-strong); }
  .messages {
    --row-gap: clamp(16px, var(--thread-size), 20px);
    width: var(--content);
    margin: auto;
    padding: var(--space-6) 0 var(--space-1);
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--row-gap);
  }
  p, .notice { overflow-wrap: anywhere; white-space: pre-wrap; }
  p { font-size: var(--thread-size, 15px); line-height: 1.65; }
  .prompt { display: flex; align-items: center; justify-content: end; gap: 6px; }
  .prompt .icon { opacity: 0; transition: opacity var(--fast); }
  .prompt:hover .icon, .prompt .icon:focus-visible { opacity: 1; }
  .user { max-width: 88%; background: var(--selected); padding: .6em 1em; border-radius: var(--radius-xl); }
  .edit { padding: var(--space-3) var(--space-4); background: var(--surface); border: 1px solid var(--accent); border-radius: var(--radius-lg); }
  .edit textarea {
    display: block;
    width: 100%;
    max-height: 40dvh;
    field-sizing: content;
    padding: 0;
    font: inherit;
    font-size: var(--thread-size, 15px);
    line-height: 1.65;
    color: inherit;
    background: none;
    border: 0;
    outline: none;
    resize: none;
  }
  .edit-actions { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
  .edit-actions small { margin: 0 auto 0 0; white-space: normal; color: var(--muted); }
  .reference { background: var(--pressed); color: var(--text); border-radius: var(--radius-sm); }
  .attachments { justify-self: end; display: grid; gap: 6px; max-width: 88%; }
  .attachments > div { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; min-width: 0; }
  .attachments > div:empty { display: none; }
  .attachments + .prompt, .attachments + .edit { margin-top: calc(var(--space-2) - var(--row-gap)); }
  .author, .notice { display: flex; align-items: center; gap: var(--space-2); }
  .author { font-size: var(--activity-size); font-weight: 600; line-height: 1.45; margin-bottom: var(--space-3); min-width: 0; }
  .pill { white-space: nowrap; }
  .promote {
    font-size: var(--text-sm);
    font-weight: 450;
    color: var(--accent);
    white-space: nowrap;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
  }
  .promote:hover { background: var(--hover); text-decoration: underline; }
  .copy, .branch {
    margin-left: auto;
    gap: 5px;
    font-size: var(--text-sm);
    font-weight: 400;
    color: var(--muted);
    padding: 1px 7px;
    border-radius: var(--radius-sm);
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--fast), color var(--fast), background-color var(--fast);
  }
  .copy { height: 24px; margin-block: -2px; }
  .author small + .copy, .copy + .branch { margin-left: -6px; }
  .author small { font-weight: 450; }
  .author small:not(.failure) { color: var(--success); }
  @container (max-width: 680px) {
    .author:has(.pill) { position: relative; gap: 6px; }
    .pill ~ small { position: absolute; right: 0; bottom: 100%; line-height: 16px; }
    .author .pill ~ .copy { margin-left: auto; }
    .pill ~ .branch span { display: none; }
  }
  .copy:hover, .branch:hover { color: var(--text); background: var(--hover); }
  .response:is(:hover, :focus-within) :is(.copy, .branch),
  section:hover .branch,
  section:focus-within .branch,
  .tool-wrap:hover .branch,
  .tool-wrap:focus-within .branch {
    opacity: 1;
    pointer-events: auto;
  }
  /* Steps read as one quiet list. Only plans and replies stand apart. */
  .messages > :is(.tool-wrap, .notice, details) + :is(.tool-wrap, .notice, details) { margin-top: calc(2px - var(--row-gap)); }
  .tool-wrap { position: relative; }
  .branch.overlay {
    position: absolute;
    top: 3px;
    right: 26px;
    background: var(--surface);
    border: 1px solid var(--edge);
  }
  .plan-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
  .plan-title { display: flex; align-items: center; gap: 8px; }
  .notice, summary { min-height: 28px; color: var(--muted); font-size: var(--activity-size, var(--text-sm)); line-height: 1.45; }
  .failure { color: var(--danger); }
  .activity { color: var(--text); }
  .turn { flex-wrap: wrap; }
  .turn ins, .turn del { text-decoration: none; font-variant-numeric: tabular-nums; }
  .turn ins { margin-left: var(--space-1); color: var(--success); }
  .turn del { color: var(--danger); }
  .undone > span { opacity: .6; text-decoration: line-through; }
  .turn small { margin: 0; }
  .turn button { color: var(--accent); padding: var(--space-1) var(--space-2); border-radius: var(--radius-sm); font-weight: 500; }
  .turn button:hover:enabled { background: var(--hover); }
  .turn button:disabled { opacity: .45; cursor: default; }
  .time { color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .latest {
    margin: 0;
    padding: var(--space-1) 0 var(--space-1) var(--space-4);
    border-left: 1px solid var(--edge);
    margin-left: 7px;
    overflow: hidden;
    color: var(--muted);
    font: var(--activity-size, var(--text-sm))/1.55 var(--font-mono);
    text-overflow: ellipsis;
  }
  small { margin-left: auto; font-size: var(--text-sm); white-space: nowrap; }
  .divider { display: flex; flex-direction: column; align-items: center; gap: 6px; padding-block: 4px; }
  .divider-line {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    color: var(--muted);
    font-size: var(--text-sm);
    line-height: 16px;
  }
  .divider-line::before,
  .divider-line::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--line);
  }
  .divider-link {
    gap: 5px;
    padding: 2px 7px;
    border-radius: var(--radius-sm);
    color: var(--muted);
    font-size: var(--text-sm);
    line-height: 16px;
  }
  .divider-link:hover { color: var(--accent); background: var(--hover); }
  .context-detail { width: 100%; }
  .context-detail summary {
    justify-content: center;
    gap: 4px;
    font-size: var(--text-sm);
    color: var(--muted);
  }
  .context-detail summary > :global(svg:last-child) { margin-left: 0; }
  .context-detail[open] summary { margin-bottom: 6px; }
  .context-detail pre {
    margin: 0;
    padding: 10px 12px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    color: var(--muted);
    font: var(--activity-size, var(--text-sm))/1.55 var(--font-mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: 220px;
    overflow-y: auto;
  }
  section { padding: var(--space-3) var(--space-4); background: var(--panel); border-radius: var(--radius-lg); font-size: var(--activity-size); }
  summary { display: flex; align-items: center; gap: var(--space-2); cursor: pointer; border-radius: var(--radius-sm); }
  summary:hover, summary:hover .notice:not(.failure) { color: var(--text); }
  summary:hover { background: var(--hover); }
  summary .notice { flex: 1; min-width: 0; }
  summary > :global(svg:last-child) { margin-left: auto; }
  details[open] > summary > :global(svg:last-child) { transform: rotate(180deg); }
  details[open] summary { margin-bottom: var(--space-2); }
  .thought { border-left: 2px solid var(--edge); padding-left: var(--space-4); margin: var(--space-2) 0 var(--space-3) 7px; color: var(--muted); }
  strong { display: block; }
  .output { overflow: auto; max-height: 50dvh; }
  .tool-wrap:has(details[open]) { padding-bottom: var(--space-2); }
  .step { display: flex; align-items: baseline; gap: var(--space-3); overflow-wrap: anywhere; line-height: 1.6; padding-block: var(--space-1); }
  .step + .step { border-top: 1px solid var(--line); }
  .step small { color: var(--muted); }
  .step small[data-status="completed"] { color: var(--success); }
  .step small[data-status="in_progress"] { color: var(--accent); }
</style>
