<script lang="ts" module>
  import type { AgentId, HandoffMode } from '../../shared/bridge'

  export interface HandoffConfirmOptions {
    target: AgentId | 'claude-terminal'
    mode: HandoffMode
    goal: string
    selectedDecisions: string[]
    selectedNegativeSpace: string[]
    includeGit: boolean
    isolateWorktree: boolean
    archiveSource: boolean
    sendNow: boolean
  }
</script>

<script lang="ts">
  import { ChevronDown, ChevronRight, CircleAlert, Copy, GitBranch, LoaderCircle, Terminal } from '@lucide/svelte'
  import { agentIds, chatAvailable, type HandoffCapsule, type Workspace } from '../../shared/bridge'
  import { agents, contextModes, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'

  let {
    workspace,
    thread,
    capsule,
    loading = false,
    error = '',
    recommendedAgent,
    canArchiveSource = false,
    defaultTarget,
    onconfirm,
    oncancel
  }: {
    workspace: Workspace
    thread: Thread
    capsule?: HandoffCapsule
    loading?: boolean
    error?: string
    recommendedAgent?: AgentId
    canArchiveSource?: boolean
    defaultTarget?: AgentId | 'claude-terminal'
    onconfirm: (options: HandoffConfirmOptions) => void
    oncancel: () => void
  } = $props()

  const negLabels = {
    'rejected-review': 'Rejected',
    'failed-tool': 'Failed',
    error: 'Error',
    stopped: 'Stopped'
  } as const

  function pickDefaultTarget(): AgentId | 'claude-terminal' {
    if (defaultTarget) {
      if (defaultTarget === 'claude-terminal' && workspace.claudeTerminal) return defaultTarget
      if (defaultTarget !== 'claude-terminal' && chatAvailable(workspace.launchers[defaultTarget])) return defaultTarget
    }
    if (recommendedAgent && chatAvailable(workspace.launchers[recommendedAgent])) return recommendedAgent
    const other = agentIds.find(a => a !== thread.agent && chatAvailable(workspace.launchers[a]))
    if (other) return other
    if (chatAvailable(workspace.launchers[thread.agent])) return thread.agent
    if (workspace.claudeTerminal) return 'claude-terminal'
    return thread.agent
  }

  let target = $state<AgentId | 'claude-terminal'>()
  let mode = $state<HandoffMode>('capsule')
  let goal = $state('')
  let selectedDecisions = $state<string[]>([])
  let selectedNegativeSpace = $state<string[]>([])
  let includeGit = $state(true)
  let isolateWorktree = $state(false)
  let archiveSource = $state(false)
  let gitExpanded = $state(false)
  let seeded: HandoffCapsule | undefined

  $effect(() => {
    if (!capsule || capsule === seeded) return
    seeded = capsule
    target = pickDefaultTarget()
    goal = capsule.objective
    selectedDecisions = capsule.decisions.map(d => d.id)
    selectedNegativeSpace = capsule.negativeSpace.map(n => n.id)
    includeGit = capsule.git.isRepo
  })

  let currentTarget = $derived<AgentId | 'claude-terminal'>(target ?? pickDefaultTarget())
  let isTerminalTarget = $derived(currentTarget === 'claude-terminal')
  let targetAvailable = $derived(
    currentTarget === 'claude-terminal' ? workspace.claudeTerminal : chatAvailable(workspace.launchers[currentTarget])
  )
  let canNativeFork = $derived(
    !isTerminalTarget && currentTarget === thread.agent && !!capsule?.canNativeFork
  )
  let showDecisions = $derived(isTerminalTarget || mode !== 'cold-read')
  let canIsolate = $derived(!isTerminalTarget && !!capsule?.git.isRepo)
  // What the folded options come to, so nothing is sent unseen.
  let chosen = $derived.by(() => {
    if (!capsule) return ''
    const parts: string[] = []
    if (!isTerminalTarget && mode === 'fork') {
      parts.push('Full history')
    } else {
      parts.push(contextModes[showDecisions ? 'relay' : 'cold-read'].label)
      const files = capsule.git.changedFiles.length
      if (capsule.git.isRepo && includeGit) parts.push(files + (files === 1 ? ' changed file' : ' changed files'))
      if (selectedNegativeSpace.length) parts.push(selectedNegativeSpace.length + (selectedNegativeSpace.length === 1 ? ' problem' : ' problems'))
    }
    if (canIsolate && isolateWorktree) parts.push('Git worktree')
    if (canArchiveSource && archiveSource) parts.push('Archives this thread')
    return parts.join(' · ')
  })
  let canSubmit = $derived(!loading && !!capsule && targetAvailable && (isTerminalTarget || !!goal.trim()))

  function selectTarget(next: AgentId | 'claude-terminal') {
    target = next
    if (next === 'claude-terminal') {
      isolateWorktree = false
    } else if (mode === 'fork' && !(next === thread.agent && capsule?.canNativeFork)) {
      mode = 'capsule'
    }
  }

  function toggleItem(list: string[], id: string, checked: boolean) {
    if (checked) return list.includes(id) ? list : [...list, id]
    return list.filter(item => item !== id)
  }

  function submit(sendNow: boolean) {
    if (!canSubmit) return
    onconfirm({
      target: currentTarget,
      mode: isTerminalTarget ? 'capsule' : mode,
      goal: goal.trim(),
      selectedDecisions: showDecisions ? selectedDecisions : [],
      selectedNegativeSpace,
      includeGit: !!capsule?.git.isRepo && includeGit,
      isolateWorktree: canIsolate && isolateWorktree,
      archiveSource: canArchiveSource && archiveSource,
      sendNow
    })
  }
</script>

<div class="handoff">
  {#if loading}
    <div class="loading" role="status">
      <LoaderCircle size={17} class="spin" />
      <span>Gathering context…</span>
    </div>
  {:else if error}
    <p class="error" role="alert"><CircleAlert size={15} /><span>{error}</span></p>
    <div class="actions">
      <button onclick={oncancel}>Close</button>
    </div>
  {:else if capsule}
    <section>
      <span class="label">Agent</span>
      <div class="targets" role="radiogroup" aria-label="Target agent">
        {#each agentIds as agent (agent)}
          {@const avail = chatAvailable(workspace.launchers[agent])}
          {@const selected = currentTarget === agent}
          {@const room = avail && agent === recommendedAgent}
          <button type="button" role="radio" aria-checked={selected} disabled={!avail}
            class={['pill', { selected, unavailable: !avail }]}
            title={!avail ? `${agents[agent].name} isn’t available` : room ? `${agents[agent].name} has room` : agents[agent].name}
            onclick={() => selectTarget(agent)}>
            <AgentIcon {agent} size={15} />
            <span>{agents[agent].name}</span>
            {#if room}
              <small class="room">Has room</small>
            {:else if !avail}
              <small class="muted">Unavailable</small>
            {/if}
          </button>
        {/each}
        {#if workspace.claudeTerminal}
          <button type="button" role="radio" aria-checked={currentTarget === 'claude-terminal'}
            class={['pill', { selected: currentTarget === 'claude-terminal' }]}
            onclick={() => selectTarget('claude-terminal')}>
            <Terminal size={14} />
            <span>Claude Code terminal</span>
          </button>
        {/if}
      </div>
    </section>

    <section>
      <label class="label" for="handoff-goal">Next goal</label>
      <textarea id="handoff-goal" rows="3" placeholder="What should the next agent do?"
        bind:value={goal}></textarea>
    </section>

    <details>
      <summary><ChevronRight size={14} /><span>Options</span><small class="truncate">{chosen}</small></summary>
      <div class="choices">
        {#if !isTerminalTarget}
          <section>
            <span class="label">What it will see</span>
            <div class="modes" role="radiogroup" aria-label="What it will see">
              <button type="button" role="radio" aria-checked={mode === 'capsule'}
                class={['mode', { selected: mode === 'capsule' }]}
                onclick={() => mode = 'capsule'}>
                <strong>{contextModes.relay.label}</strong>
                <small>{contextModes.relay.about}</small>
              </button>
              {#if canNativeFork}
                <button type="button" role="radio" aria-checked={mode === 'fork'}
                  class={['mode', { selected: mode === 'fork' }]}
                  onclick={() => mode = 'fork'}>
                  <strong>Full history</strong>
                  <small>Starts from a copy of this session.</small>
                </button>
              {/if}
              <button type="button" role="radio" aria-checked={mode === 'cold-read'}
                class={['mode', { selected: mode === 'cold-read' }]}
                onclick={() => mode = 'cold-read'}>
                <strong>{contextModes['cold-read'].label}</strong>
                <small>{contextModes['cold-read'].about} Read-only.</small>
              </button>
            </div>
          </section>
        {/if}

        {#if isTerminalTarget || mode !== 'fork'}
          <section class="context">
            {#if capsule.git.isRepo}
              <div class="git-box">
                <div class="git-row">
                  <label class="check inline">
                    <input type="checkbox" bind:checked={includeGit} />
                    <span class="git-chip">
                      <GitBranch size={13} />
                      <span>{capsule.git.branch || 'detached'}</span>
                    </span>
                    <small class="muted">
                      {capsule.git.changedFiles.length} changed {capsule.git.changedFiles.length === 1 ? 'file' : 'files'}
                    </small>
                  </label>
                  {#if capsule.git.diffStat}
                    <button type="button" class="toggle-stat" aria-expanded={gitExpanded}
                      onclick={() => gitExpanded = !gitExpanded}>
                      {#if gitExpanded}<ChevronDown size={14} />{:else}<ChevronRight size={14} />{/if}
                      <span>Diff stat</span>
                    </button>
                  {/if}
                </div>
                {#if gitExpanded && capsule.git.diffStat}
                  <pre class="diff-stat">{capsule.git.diffStat}</pre>
                {/if}
              </div>
            {:else}
              <p class="empty-chip">Not a Git repository</p>
            {/if}

            {#if showDecisions && capsule.decisions.length > 0}
              <div class="group">
                <span class="sublabel">Plan</span>
                {#each capsule.decisions as decision (decision.id)}
                  <label class="check">
                    <input type="checkbox" checked={selectedDecisions.includes(decision.id)}
                      onchange={e => selectedDecisions = toggleItem(selectedDecisions, decision.id, e.currentTarget.checked)} />
                    <span>{decision.summary}</span>
                  </label>
                {/each}
              </div>
            {/if}

            {#if capsule.negativeSpace.length > 0}
              <div class="group">
                <span class="sublabel">What went wrong</span>
                {#each capsule.negativeSpace as item (item.id)}
                  <label class="check">
                    <input type="checkbox" checked={selectedNegativeSpace.includes(item.id)}
                      onchange={e => selectedNegativeSpace = toggleItem(selectedNegativeSpace, item.id, e.currentTarget.checked)} />
                    <span class={['kind', item.kind]}>{negLabels[item.kind]}</span>
                    <span>{item.summary}</span>
                  </label>
                {/each}
              </div>
            {/if}
          </section>
        {/if}

        {#if canIsolate || canArchiveSource}
          <div class="options">
            {#if canIsolate}
              <label class="check">
                <input type="checkbox" bind:checked={isolateWorktree} />
                <span>Isolate in Git worktree</span>
              </label>
            {/if}
            {#if canArchiveSource}
              <label class="check">
                <input type="checkbox" bind:checked={archiveSource} />
                <span>Archive source thread</span>
              </label>
            {/if}
          </div>
        {/if}
      </div>
    </details>

    <div class="actions">
      {#if isTerminalTarget}
        <button type="button" class="primary" disabled={!canSubmit} onclick={() => submit(false)}>
          <Copy size={14} />Copy brief &amp; open terminal
        </button>
      {:else}
        <button type="button" class="secondary" disabled={!canSubmit} onclick={() => submit(false)}>
          Open in composer
        </button>
        <button type="button" class="primary" disabled={!canSubmit} onclick={() => submit(true)}>
          Hand off &amp; start
        </button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .handoff {
    display: flex;
    flex-direction: column;
    gap: 16px;
    font-size: 13px;
  }
  .loading {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 36px 12px;
    color: var(--muted);
  }
  .error {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 12px;
    border-radius: 9px;
    color: #ffb8b8;
    background: #2a1d20;
    border: 1px solid #5b373c;
  }
  section { display: flex; flex-direction: column; gap: 8px; }
  summary {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 0;
    list-style: none;
    cursor: pointer;
    color: var(--muted);
  }
  summary:hover { color: var(--text); }
  summary small { margin-left: auto; padding-left: 16px; font-size: 12px; }
  details[open] > summary > :global(svg) { transform: rotate(90deg); }
  .choices { display: flex; flex-direction: column; gap: 16px; padding-top: 12px; }
  .label {
    font-size: 12px;
    font-weight: 550;
    color: var(--muted);
    letter-spacing: .01em;
  }
  .sublabel { font-size: 11.5px; font-weight: 500; color: var(--muted); margin-top: 2px; }
  .targets { display: flex; flex-wrap: wrap; gap: 8px; }
  .pill {
    gap: 7px;
    padding: 7px 11px;
    border-radius: 9px;
    background: var(--surface);
    border: 1px solid var(--edge);
    color: var(--text);
    font-size: 12.5px;
    font-weight: 480;
  }
  .pill:hover:enabled { background: #262930; border-color: #484d57; }
  .pill.selected { background: #262f42; border-color: var(--accent); color: #eef2ff; }
  .pill.unavailable { opacity: .48; cursor: default; }
  .pill small { font-size: 11px; font-weight: 450; }
  .room { color: #7fd1a5; }
  .muted { color: var(--muted); }

  .modes { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 8px; }
  .mode {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
    padding: 9px 10px;
    border-radius: 9px;
    background: var(--surface);
    border: 1px solid var(--edge);
    text-align: left;
  }
  .mode:hover:enabled { background: #262930; border-color: #484d57; }
  .mode.selected { background: #262f42; border-color: var(--accent); }
  .mode strong { font-size: 12.5px; font-weight: 550; color: var(--text); }
  .mode small { font-size: 11px; line-height: 1.35; color: var(--muted); }

  textarea {
    width: 100%;
    resize: vertical;
    min-height: 68px;
    padding: 8px 10px;
    border-radius: 9px;
    background: var(--surface);
    border: 1px solid var(--edge);
    color: var(--text);
    font: inherit;
    font-size: 13px;
    line-height: 1.45;
  }
  textarea::placeholder { color: var(--muted); }
  textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }

  .context { gap: 10px; }
  .git-box { display: flex; flex-direction: column; gap: 6px; }
  .git-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .git-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 7px;
    border-radius: 6px;
    background: var(--surface);
    border: 1px solid var(--edge);
    font-size: 12px;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--text);
  }
  .empty-chip { font-size: 12px; color: var(--muted); }
  .toggle-stat { gap: 4px; font-size: 12px; color: var(--muted); }
  .toggle-stat:hover { color: var(--text); }
  .diff-stat {
    margin: 2px 0 0;
    padding: 8px 10px;
    border-radius: 7px;
    background: #111318;
    border: 1px solid var(--line);
    font-size: 11.5px;
    line-height: 1.45;
    color: #c3c8cf;
    max-height: 130px;
    overflow: auto;
    white-space: pre;
    user-select: text;
  }

  .group {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 8px;
    border-top: 1px solid var(--line);
  }
  .check {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    font-size: 12.5px;
    line-height: 1.4;
    color: #d6dae0;
    cursor: pointer;
  }
  .check.inline { align-items: center; }
  .check input[type="checkbox"] {
    margin: 2px 0 0;
    accent-color: var(--accent);
    flex: none;
    cursor: pointer;
  }
  .check.inline input[type="checkbox"] { margin: 0; }
  .kind { flex: none; color: var(--muted); }
  .kind.rejected-review, .kind.error { color: #ffacac; }
  .kind.failed-tool, .kind.stopped { color: #f6c676; }

  .options {
    display: flex;
    flex-wrap: wrap;
    gap: 16px;
    padding-top: 2px;
  }
  .actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    padding-top: 16px;
    border-top: 1px solid var(--line);
  }
  .actions button {
    gap: 6px;
    padding: 8px 13px;
    border: 1px solid transparent;
    border-radius: 8px;
    font-size: 13px;
    font-weight: 520;
  }
  .actions .secondary { background: var(--surface); border-color: var(--edge); color: var(--text); }
  .actions .secondary:hover:enabled { background: #272b33; border-color: #4a4f5a; }
  .primary { background: var(--accent); color: #131824; font-weight: 580; }
  .primary:hover:enabled { background: #bfd0ff; }
  .actions button:disabled { opacity: .45; cursor: default; }
</style>
