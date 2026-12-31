<script lang="ts">
  import {
    ArrowRight, ArrowUpRight, Check, ChevronDown, CircleAlert, Copy, FileCode, FileDiff, GitBranch, Lightbulb,
    LoaderCircle, Square, Terminal
  } from '@lucide/svelte'
  import type { Tool } from '../../shared/bridge'
  import AgentIcon from './AgentIcon.svelte'
  import Markdown from './Markdown.svelte'
  import ToolDetails from './ToolDetails.svelte'
  import {
    agents, duration, isSubagentActive, isToolRunning, plainOutput, subagentStep, type Message, type SubagentView
  } from './workspace'

  let {
    subagent,
    fallbackTool,
    onstop,
    onmessage,
    onapplyworktree,
    ondiscardworktree,
    onopenasthread,
    onselectthread,
    ontoggle
  }: {
    subagent: SubagentView
    fallbackTool?: Tool
    onstop?: (id: string) => void
    onmessage?: (id: string, text: string) => void
    onapplyworktree?: (id: string) => void
    ondiscardworktree?: (id: string) => void
    onopenasthread?: (id: string) => void
    onselectthread?: (threadId: string) => void
    ontoggle?: (expanded: boolean) => void
  } = $props()

  let active = $derived(isSubagentActive(subagent))
  let running = $derived(subagent.status === 'starting' || subagent.status === 'running')
  let canStop = $derived(active && subagent.canCancel !== false && !!onstop)
  let step = $derived(subagentStep(subagent))
  let title = $derived(subagent.title?.trim() || subagent.task.trim() || 'Subagent')
  let showTask = $derived(!!subagent.task.trim() && subagent.task.trim() !== title)
  let fileCount = $derived(subagent.changes?.files ?? subagent.touchedFiles?.length ?? 0)
  let contextUsed = $derived(
    subagent.usage && subagent.usage.size > 0 ? Math.round((subagent.usage.used / subagent.usage.size) * 100) : 0
  )
  let summaryText = $derived(
    subagent.result?.trim() ||
    subagent.messages.findLast(m => m.type === 'text' && m.text.trim())?.text.trim() ||
    ''
  )
  let hasResultInMessages = $derived(
    !!subagent.result?.trim() && subagent.messages.some(m => m.type === 'text' && m.text.includes(subagent.result!.trim()))
  )
  let canMessage = $derived(subagent.origin !== 'native' && !subagent.promotedThreadId && !!onmessage)
  let canSendFollowUp = $derived(canMessage && (!running || !!subagent.steerable))

  let now = $state(Date.now())
  $effect(() => {
    if (!active) return
    now = Date.now()
    const timer = setInterval(() => now = Date.now(), 1000)
    return () => clearInterval(timer)
  })

  let elapsed = $derived(duration(Math.max(0, (active ? now : (subagent.finishedAt ?? now)) - subagent.startedAt)))

  // Quiet 1–2 line live tail while collapsed and running.
  let tail = $derived.by(() => {
    if (subagent.expanded || !running) return ''
    const last = subagent.messages.at(-1)
    if (last?.type === 'tool' && isToolRunning(last.tool) && last.output) {
      const lines = plainOutput(last.output.slice(-2000)).split('\n').filter(Boolean)
      if (lines.length) return lines.slice(-2).join('\n')
    }
    if (last?.type === 'text' && last.text.trim()) {
      const lines = last.text.trim().split('\n').filter(Boolean)
      return lines.slice(-2).join('\n')
    }
    return step.text ?? ''
  })

  let hasFallbackDetails = $derived(
    !!fallbackTool && !!(
      fallbackTool.content?.some(item => item.type !== 'session') ||
      fallbackTool.locations?.length ||
      fallbackTool.rawInput != null ||
      fallbackTool.rawOutput != null
    )
  )

  let followUp = $state('')
  let copyStatus = $state<'ok' | 'failed'>()
  let copiedFile = $state<{ path: string; failed?: boolean }>()

  $effect(() => {
    if (!copyStatus) return
    const timer = setTimeout(() => copyStatus = undefined, 2000)
    return () => clearTimeout(timer)
  })

  $effect(() => {
    if (!copiedFile) return
    const timer = setTimeout(() => copiedFile = undefined, 2000)
    return () => clearTimeout(timer)
  })

  function toggleCard(event: MouseEvent) {
    event.preventDefault()
    const next = !subagent.expanded
    subagent.expanded = next
    ontoggle?.(next)
  }

  function toggleMessage(event: MouseEvent, message: Message) {
    event.preventDefault()
    message.expanded = !message.expanded
  }

  async function copySummary() {
    if (!summaryText) return
    try {
      await window.nimbus.copyText(summaryText)
      copyStatus = 'ok'
    } catch {
      copyStatus = 'failed'
    }
  }

  async function copyFile(path: string) {
    try {
      await window.nimbus.copyText(path)
      copiedFile = { path }
    } catch {
      copiedFile = { path, failed: true }
    }
  }

  function submitFollowUp(event: SubmitEvent) {
    event.preventDefault()
    const text = followUp.trim()
    if (!text || !canSendFollowUp) return
    followUp = ''
    onmessage?.(subagent.id, text)
  }
</script>

<div class={['subagent-card', subagent.status, { 'has-stop': canStop }]} role="region" aria-label={'Subagent: ' + title}>
  <details open={subagent.expanded}>
    <summary onclick={toggleCard}>
      <span class="lead">
        <AgentIcon agent={subagent.agent} size={17} />
        <span class="title truncate" {title}>{title}</span>
        {#if subagent.mode === 'read-only'}
          <span class="ui-badge chip">Read-only</span>
        {/if}
        {#if subagent.worktree}
          <span class="ui-badge chip branch" data-tone={subagent.worktreeApplied ? 'success' : 'accent'}
            title={subagent.worktree.branch + '\n' + subagent.worktree.path}>
            <GitBranch size={12} />
            <span class="truncate">{subagent.worktree.branch}</span>
          </span>
        {/if}
        {#if subagent.worktreeApplied}
          <span class="ui-badge chip" data-tone="success">Applied</span>
        {/if}
        {#if subagent.origin === 'native'}
          <span class="ui-badge chip">Native</span>
        {/if}
      </span>
      <span class="state">
        {#if running}
          <span class="status working">
            <LoaderCircle class="spin" size={14} />
            {#if step.text}<span class="step truncate">{step.text}</span>{/if}
            <span class="time">{elapsed}</span>
          </span>
        {:else if subagent.status === 'waiting'}
          <span class="ui-badge" data-tone="warning"><CircleAlert size={13} />Needs approval</span>
        {:else if subagent.status === 'completed'}
          <span class="status done">
            <Check size={14} />
            <span>{fileCount ? `${fileCount} ${fileCount === 1 ? 'file' : 'files'}` : 'Done'}</span>
            {#if subagent.finishedAt}<span class="time">· {elapsed}</span>{/if}
          </span>
        {:else if subagent.status === 'failed'}
          <span class="ui-badge" data-tone="danger"><CircleAlert size={13} />Failed</span>
        {:else}
          <span class="status stopped">
            <span>Stopped</span>
            {#if subagent.finishedAt}<span class="time">· {elapsed}</span>{/if}
          </span>
        {/if}
        <ChevronDown size={15} class="chevron" />
      </span>
    </summary>

    {#if subagent.expanded}
      <div class="body">
        {#if showTask || subagent.usage || subagent.changes || subagent.touchedFiles?.length}
          <div class="meta">
            {#if showTask}
              <p class="task">{subagent.task}</p>
            {/if}
            <div class="stats">
              <span>{agents[subagent.agent].name}</span>
              {#if subagent.changes}
                <span class="changes">
                  <FileDiff size={13} />
                  {subagent.changes.files} {subagent.changes.files === 1 ? 'file' : 'files'}
                  {#if subagent.changes.added || !subagent.changes.removed}<ins>+{subagent.changes.added}</ins>{/if}
                  {#if subagent.changes.removed}<del>−{subagent.changes.removed}</del>{/if}
                </span>
              {/if}
              {#if contextUsed > 0}
                <span>{contextUsed}% context</span>
              {/if}
              {#if subagent.usage?.cost}
                <span>{subagent.usage.cost.amount.toLocaleString(undefined, { maximumSignificantDigits: 4 })} {subagent.usage.cost.currency}</span>
              {/if}
              {#if subagent.nativeSessionId && subagent.origin === 'native'}
                <span class="session-id" title={subagent.nativeSessionId}>Session {subagent.nativeSessionId.slice(0, 8)}</span>
              {/if}
            </div>
            {#if subagent.touchedFiles?.length}
              <div class="files" role="group" aria-label="Touched files">
                {#each subagent.touchedFiles as file (file)}
                  <button type="button" class="file-chip" title={'Copy path: ' + file} onclick={() => copyFile(file)}>
                    <FileCode size={12} />
                    <code class="truncate">{file}</code>
                    {#if copiedFile?.path === file}
                      <span class={{ failed: copiedFile.failed }}>{copiedFile.failed ? 'Failed' : 'Copied'}</span>
                    {/if}
                  </button>
                {/each}
              </div>
            {/if}
          </div>
        {/if}

        {#if subagent.error}
          <p class="error" role="alert"><CircleAlert size={14} /><span>{subagent.error}</span></p>
        {/if}

        <div class="transcript" role="log" aria-label="Subagent activity">
          {#each subagent.messages as message (message.id)}
            {#if message.type === 'user'}
              <div class="user-note"><span>You:</span> {message.text}</div>
            {:else if message.type === 'text'}
              <div class="reply"><Markdown text={message.text} live={running} /></div>
            {:else if message.type === 'thought'}
              <details class="nested" open={message.expanded}>
                <summary onclick={event => toggleMessage(event, message)}>
                  <Lightbulb size={14} /><span>Reasoning</span><ChevronDown size={14} />
                </summary>
                {#if message.expanded}
                  <div class="thought"><Markdown text={message.text} /></div>
                {/if}
              </details>
            {:else if message.tool}
              {const tool = $derived(message.tool)}
              {#if tool.content?.length || tool.locations?.length || tool.rawInput != null || tool.rawOutput != null || message.output}
                <details class="nested" open={message.expanded}>
                  <summary onclick={event => toggleMessage(event, message)}>
                    <span class={['step-row', { failure: tool.status === 'failed' }]}>
                      {#if tool.status === 'failed'}<CircleAlert size={14} />
                      {:else if tool.status === 'completed'}<Check size={14} />
                      {:else}<Terminal size={14} />{/if}
                      <span class="truncate">{message.text}</span>
                      {#if tool.status && tool.status !== 'completed'}
                        <small class="ui-badge" data-tone={tool.status === 'failed' ? 'danger' : isToolRunning(tool) ? 'accent' : undefined}>
                          {(tool.status === 'pending' && message.output ? 'in_progress' : tool.status).replaceAll('_', ' ')}
                        </small>
                      {/if}
                    </span>
                    <ChevronDown size={14} />
                  </summary>
                  {#if message.expanded}
                    <div class="nested-output">
                      <ToolDetails {tool} output={message.output} />
                    </div>
                  {/if}
                </details>
              {:else}
                <div class={['step-row', { failure: tool.status === 'failed' }]}>
                  {#if tool.status === 'failed'}<CircleAlert size={14} />
                  {:else if tool.status === 'completed'}<Check size={14} />
                  {:else}<Terminal size={14} />{/if}
                  <span class="truncate">{message.text}</span>
                  {#if tool.status && tool.status !== 'completed'}
                    <small class="ui-badge" data-tone={tool.status === 'failed' ? 'danger' : isToolRunning(tool) ? 'accent' : undefined}>
                      {tool.status.replaceAll('_', ' ')}
                    </small>
                  {/if}
                </div>
              {/if}
            {:else if message.plan}
              <div class="nested-plan">
                <strong>Plan</strong>
                {#if message.plan.type === 'markdown'}
                  <Markdown text={message.plan.content} />
                {:else}
                  {#each message.plan.entries as entry, i (i)}
                    <div class="plan-entry">
                      <span>{entry.content}</span>
                      <small data-status={entry.status}>{entry.status.replaceAll('_', ' ')}</small>
                    </div>
                  {/each}
                {/if}
              </div>
            {:else if message.turn}
              <div class="step-row">
                <FileDiff size={14} />
                <span>{message.text}</span>
              </div>
            {:else if message.text}
              <div class={['step-row', { failure: message.type === 'error' }]}>
                {#if message.type === 'error'}<CircleAlert size={14} />{/if}
                <span>{message.text}</span>
              </div>
            {/if}
          {:else}
            {#if subagent.result}
              <div class="reply"><Markdown text={subagent.result} /></div>
            {:else if hasFallbackDetails && fallbackTool}
              <ToolDetails tool={fallbackTool} />
            {:else if running}
              <p class="empty">Waiting for {agents[subagent.agent].name}…</p>
            {:else}
              <p class="empty">No output recorded.</p>
            {/if}
          {/each}

          {#if subagent.messages.length > 0 && subagent.result && !hasResultInMessages}
            <div class="result-summary">
              <small>Summary</small>
              <Markdown text={subagent.result} />
            </div>
          {/if}
        </div>

        {#if canMessage}
          <form class="followup" onsubmit={submitFollowUp}>
            <input
              type="text"
              bind:value={followUp}
              disabled={!canSendFollowUp}
              aria-label={'Message ' + title}
              placeholder={running ? (subagent.steerable ? 'Steer this subagent…' : 'Wait for this turn to send a follow-up…') : 'Send a follow-up to this subagent…'}
              maxlength="10000"
              spellcheck="false"
              onkeydown={event => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  followUp = ''
                }
              }}
            />
            <button type="submit" class="icon send" aria-label="Send message to subagent" title="Send"
              disabled={!followUp.trim() || !canSendFollowUp}>
              <ArrowRight size={16} />
            </button>
          </form>
        {/if}

        {#if canStop || (subagent.worktree && !subagent.worktreeApplied && !active && !subagent.promotedThreadId && (onapplyworktree || ondiscardworktree)) || (subagent.promotedThreadId && onselectthread) || (subagent.origin !== 'native' && onopenasthread) || summaryText}
          <div class="footer">
            {#if canStop}
              <button type="button" class="ui-button danger" onclick={() => onstop?.(subagent.id)}>
                <Square size={12} fill="currentColor" />Stop
              </button>
            {/if}
            {#if subagent.worktree && !subagent.worktreeApplied && !active && !subagent.promotedThreadId}
              {#if onapplyworktree}
                <button type="button" class="ui-button accent" onclick={() => onapplyworktree(subagent.id)}>
                  Apply to project
                </button>
              {/if}
              {#if ondiscardworktree}
                <button type="button" class="ui-button discard" onclick={() => ondiscardworktree(subagent.id)}>
                  Discard worktree
                </button>
              {/if}
            {/if}
            {#if subagent.promotedThreadId && onselectthread}
              <button type="button" class="ui-button accent" onclick={() => onselectthread(subagent.promotedThreadId!)}>
                Jump to thread<ArrowUpRight size={14} />
              </button>
            {:else if subagent.origin !== 'native' && onopenasthread}
              <button type="button" class="ui-button" disabled={active}
                title={active ? 'Wait for this subagent to finish before opening as a thread' : undefined}
                onclick={() => onopenasthread(subagent.id)}>
                Open as thread<ArrowUpRight size={14} />
              </button>
            {/if}
            {#if summaryText}
              <button type="button" class="ui-button copy-btn" onclick={copySummary}>
                <Copy size={13} />
                {#if copyStatus === 'ok'}Copied{:else if copyStatus === 'failed'}Copy failed{:else}Copy summary{/if}
              </button>
            {/if}
          </div>
        {/if}
      </div>
    {/if}
  </details>

  {#if canStop}
    <button type="button" class="stop-inline" title="Stop subagent" aria-label={'Stop ' + title}
      onclick={() => onstop?.(subagent.id)}>
      <Square size={11} fill="currentColor" />Stop
    </button>
  {/if}

  {#if tail}
    <pre class="tail" aria-label="Subagent activity" aria-live="off">{tail}</pre>
  {/if}
</div>

<style>
  .subagent-card {
    position: relative;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius-lg);
    overflow: clip;
  }
  .subagent-card.waiting { border-color: color-mix(in srgb, var(--warning) 45%, var(--line)); }
  .subagent-card.failed { border-color: color-mix(in srgb, var(--danger) 40%, var(--line)); }
  details { min-width: 0; }
  details > summary {
    list-style: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    min-height: 40px;
    padding: 6px var(--space-3);
    cursor: pointer;
    font-size: var(--activity-size, var(--text-sm));
    color: var(--text);
    transition: background-color var(--fast) var(--ease-out);
  }
  details > summary::-webkit-details-marker { display: none; }
  details > summary:hover { background: var(--hover); }
  .has-stop > details > summary { padding-right: 84px; }
  .lead, .state, .status { display: flex; align-items: center; gap: 7px; min-width: 0; }
  .lead { flex: 1 1 180px; }
  .state { flex: 0 1 auto; gap: var(--space-2); }
  .title { font-weight: 550; }
  .chip {
    flex: 0 1 auto;
    max-width: 150px;
    padding: 1px 7px;
    border-radius: 999px;
    background: var(--surface);
    font-size: 12px;
    line-height: 18px;
  }
  .chip.branch { font-family: var(--font-mono); }
  .status { font-size: var(--text-sm); color: var(--muted); white-space: nowrap; }
  .status.working { color: var(--text); max-width: 240px; }
  .status.done :global(svg) { color: var(--success); }
  .step { min-width: 0; color: var(--muted); }
  .time { color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .state > :global(.chevron) { color: var(--muted); transition: transform var(--fast) var(--ease-out); }
  details[open] > summary .state > :global(.chevron) { transform: rotate(180deg); }

  .stop-inline {
    position: absolute;
    top: 7px;
    right: 10px;
    height: 26px;
    padding: 0 8px;
    gap: 5px;
    border-radius: var(--radius-sm);
    font-size: 12px;
    font-weight: 500;
    color: var(--muted);
    background: var(--surface);
    border: 1px solid var(--edge);
  }
  .stop-inline:hover { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 45%, var(--edge)); background: var(--diff-remove); }

  .tail {
    margin: 0 var(--space-3) var(--space-2) 20px;
    padding: 2px 0 2px var(--space-3);
    border-left: 1px solid var(--edge);
    color: var(--muted);
    font: var(--activity-size, var(--text-sm))/1.5 var(--font-mono);
    white-space: pre-wrap;
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    overflow-wrap: anywhere;
  }

  .body {
    border-top: 1px solid var(--line);
    padding: var(--space-3);
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    user-select: text;
  }
  .meta { display: flex; flex-direction: column; gap: var(--space-2); }
  .task { color: var(--muted); font-size: var(--text-sm); line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
  .stats {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 12px;
    font-size: var(--text-sm);
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .changes { display: inline-flex; align-items: center; gap: 5px; }
  .changes ins, .changes del { text-decoration: none; }
  .changes ins { color: var(--success); }
  .changes del { color: var(--danger); }
  .session-id { font-family: var(--font-mono); font-size: 12px; }
  .files { display: flex; flex-wrap: wrap; gap: 6px; }
  .file-chip {
    max-width: 100%;
    gap: 5px;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    background: var(--surface);
    border: 1px solid var(--edge);
    font-size: 12px;
    color: var(--muted);
  }
  .file-chip:hover { color: var(--text); border-color: var(--edge-strong); }
  .file-chip code { color: var(--text); }
  .file-chip span { color: var(--success); font-weight: 500; }
  .file-chip span.failed { color: var(--danger); }

  .error {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 8%, transparent);
    overflow-wrap: anywhere;
  }

  .transcript {
    max-height: 45dvh;
    overflow-y: auto;
    overscroll-behavior: contain;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding-right: 2px;
  }
  .user-note {
    padding: 6px 10px;
    border-radius: var(--radius-md);
    background: var(--selected);
    font-size: var(--text-sm);
    line-height: 1.5;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .user-note span { color: var(--muted); font-weight: 550; }
  .reply :global(.markdown) { font-size: var(--activity-size, var(--text-sm)); line-height: 1.6; }
  .empty { color: var(--muted); font-size: var(--text-sm); }

  .nested { border-radius: var(--radius-sm); }
  .nested > summary {
    min-height: 26px;
    padding: 2px 6px;
    border-radius: var(--radius-sm);
    color: var(--muted);
    font-size: var(--text-sm);
    font-weight: 450;
  }
  .nested > summary:hover { background: var(--hover); color: var(--text); }
  .nested > summary > :global(svg:last-child) { margin-left: auto; transition: transform var(--fast) var(--ease-out); }
  .nested[open] > summary > :global(svg:last-child) { transform: rotate(180deg); }
  .nested-output { padding: var(--space-2) 0 var(--space-1) var(--space-3); }
  .thought { border-left: 2px solid var(--edge); padding-left: var(--space-3); margin: var(--space-1) 0 var(--space-2) 6px; color: var(--muted); }
  .step-row {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    color: var(--muted);
    font-size: var(--text-sm);
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
  .step-row.failure { color: var(--danger); }
  .nested-plan {
    padding: var(--space-2) var(--space-3);
    background: var(--surface);
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
  }
  .nested-plan strong { display: block; margin-bottom: var(--space-1); font-weight: 580; }
  .plan-entry { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-2); padding-block: 2px; }
  .plan-entry + .plan-entry { border-top: 1px solid var(--line); }
  .plan-entry small { color: var(--muted); white-space: nowrap; }
  .plan-entry small[data-status="completed"] { color: var(--success); }
  .plan-entry small[data-status="in_progress"] { color: var(--accent); }
  .result-summary { padding-top: var(--space-2); border-top: 1px solid var(--line); }
  .result-summary > small { display: block; margin-bottom: var(--space-1); color: var(--muted); font-size: var(--text-sm); font-weight: 550; }

  .followup {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: 4px 4px 4px var(--space-3);
    background: var(--surface);
    border: 1px solid var(--edge);
    border-radius: var(--radius-md);
  }
  .followup:focus-within { border-color: var(--edge-strong); }
  .followup input {
    flex: 1;
    min-width: 0;
    background: none;
    border: 0;
    outline: none;
    font-size: var(--text-sm);
    color: var(--text);
  }
  .followup input::placeholder { color: var(--muted); }
  .followup .send { color: var(--accent); }
  .followup .send:disabled { opacity: .4; }

  .footer {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    padding-top: var(--space-2);
    border-top: 1px solid var(--line);
    user-select: none;
  }
  .footer .accent { color: var(--accent); }
  .footer .discard:hover:enabled, .footer .danger { color: var(--danger); }
  .footer .danger:hover:enabled { background: var(--diff-remove); }
  .copy-btn { margin-left: auto; }

  @container (max-width: 560px) {
    .chip.branch, .status .step { display: none; }
  }
</style>
