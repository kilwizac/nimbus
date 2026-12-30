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
      parts.push(showDecisions ? contextModes.relay.label : `${contextModes['cold-read'].label} (read-only)`)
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
    <div class="ui-empty loading" role="status">
      <LoaderCircle size={17} class="spin" />
      <span>Gathering context…</span>
    </div>
  {:else if error}
    <p class="error" role="alert"><CircleAlert size={15} /><span>{error}</span></p>
    <div class="actions">
      <button class="ui-button" onclick={oncancel}>Close</button>
    </div>
  {:else if capsule}
    <section>
      <span class="label">Agent</span>
      <div class="targets" role="radiogroup" aria-label="Target agent">
        {#each agentIds as agent (agent)}
          {const avail = $derived(chatAvailable(workspace.launchers[agent]))}
          {const room = $derived(avail && agent === recommendedAgent)}
          <label class="target"
            title={!avail ? `${agents[agent].name} isn’t available` : room ? `${agents[agent].name} has room` : agents[agent].name}>
            <input type="radio" name="handoff-target" checked={currentTarget === agent} disabled={!avail}
              onchange={() => selectTarget(agent)} />
            <AgentIcon {agent} />
            <span>{agents[agent].name}</span>
            {#if room}
              <small class="room">Has room</small>
            {:else if !avail}
              <small class="muted">Unavailable</small>
            {/if}
          </label>
        {/each}
        {#if workspace.claudeTerminal}
          <label class="target">
            <input type="radio" name="handoff-target" checked={isTerminalTarget}
              onchange={() => selectTarget('claude-terminal')} />
            <Terminal size={16} />
            <span>Claude Code terminal</span>
          </label>
        {/if}
      </div>
      {#if isTerminalTarget}
        <p class="muted">Paste the copied brief into Claude Code yourself. Nothing is sent automatically.</p>
      {:else if thread.terminal}
        <p class="muted">Terminal output isn’t included in the handoff.</p>
      {/if}
    </section>

    <section>
      <label class="label" for="handoff-goal">Next goal</label>
      <textarea id="handoff-goal" rows="2" placeholder="What should the next agent do?"
        bind:value={goal}></textarea>
    </section>

    <details>
      <summary><ChevronRight size={16} /><span>Options</span><small>{chosen}</small></summary>
      <div class="choices">
        {#if !isTerminalTarget}
          <section>
            <span class="label">What it will see</span>
            <div class="modes" role="radiogroup" aria-label="What it will see">
              <label class="mode">
                <strong><input type="radio" name="handoff-mode" value="capsule" bind:group={mode} />{contextModes.relay.label}</strong>
                <small>{contextModes.relay.about}</small>
              </label>
              {#if canNativeFork}
                <label class="mode">
                  <strong><input type="radio" name="handoff-mode" value="fork" bind:group={mode} />Full history</strong>
                  <small>Starts from a copy of this session.</small>
                </label>
              {/if}
              <label class="mode">
                <strong><input type="radio" name="handoff-mode" value="cold-read" bind:group={mode} />{contextModes['cold-read'].label}</strong>
                <small><b>Read-only.</b> Code changes and what went wrong, without the plan.</small>
              </label>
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
                    <span>Include Git</span>
                    <span class="branch">
                      <GitBranch size={15} />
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
              <p class="muted">Not a Git repository</p>
            {/if}

            {#if showDecisions && capsule.decisions.length > 0}
              <div class="group">
                <span class="label">Plan <small>{selectedDecisions.length} of {capsule.decisions.length} included</small></span>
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
                <span class="label">What went wrong <small>{selectedNegativeSpace.length} of {capsule.negativeSpace.length} included</small></span>
                {#each capsule.negativeSpace as item (item.id)}
                  <label class="check">
                    <input type="checkbox" checked={selectedNegativeSpace.includes(item.id)}
                      onchange={e => selectedNegativeSpace = toggleItem(selectedNegativeSpace, item.id, e.currentTarget.checked)} />
                    <span class="ui-badge" data-tone={item.kind === 'error' || item.kind === 'rejected-review' ? 'danger' : 'warning'}>{negLabels[item.kind]}</span>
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
        <button type="button" class="ui-button primary" disabled={!canSubmit} onclick={() => submit(false)}>
          <Copy size={14} />Copy brief &amp; open terminal
        </button>
      {:else}
        <button type="button" class="ui-button" disabled={!canSubmit} onclick={() => submit(false)}>
          Open in composer
        </button>
        <button type="button" class="ui-button primary" disabled={!canSubmit} onclick={() => submit(true)}>
          Hand off &amp; start
        </button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .handoff, section, .choices, .group, .git-box {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .handoff {
    font-size: var(--text-sm);
    line-height: 1.45;
    gap: var(--space-4);
    overflow-wrap: anywhere;
  }
  .loading, .error {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .loading { justify-content: center; }
  .error {
    padding: var(--space-3);
    border-radius: var(--radius-md);
    color: var(--danger);
    background: color-mix(in srgb, var(--danger) 8%, transparent);
    user-select: text;
  }
  .label, summary {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-weight: 580;
    font-size: var(--text-body);
  }
  .muted, small { color: var(--muted); font-size: var(--text-sm); font-weight: 400; }
  summary {
    list-style: none;
    cursor: pointer;
    padding: var(--space-1) 0;
    border-radius: var(--radius-sm);
  }
  summary:hover, details[open] summary, .mode b { color: var(--accent); }
  summary small { margin-left: auto; text-align: right; }
  details[open] > summary > :global(svg) { transform: rotate(90deg); }
  .choices { gap: var(--space-3); padding-top: var(--space-3); }
  .targets, .modes { display: flex; flex-wrap: wrap; gap: var(--space-2); }
  .target, .mode {
    display: flex;
    padding: var(--space-2) 10px;
    border-radius: var(--radius-md);
    background: var(--surface);
    border: 1px solid var(--edge);
    cursor: pointer;
    transition: background-color var(--fast), border-color var(--fast);
  }
  .target {
    position: relative;
    align-items: center;
    justify-content: center;
    flex: auto;
    gap: 6px;
    font-weight: 520;
  }
  .target:has(small) { display: grid; grid-template-columns: auto auto; row-gap: 0; padding-block: var(--space-1); }
  .target small { grid-column: 1 / -1; text-align: center; line-height: 1.2; }
  .target input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
  }
  .target:has(:disabled) { color: var(--muted); background: none; border-color: var(--line); cursor: default; }
  .target:hover:has(:enabled), .mode:hover { background: var(--raised); border-color: var(--edge-strong); }
  .target:has(:checked:enabled), .mode:has(:checked) { background: var(--selected); border-color: var(--accent); }
  .target:has(:focus-visible), .mode:has(:focus-visible) { outline: 2px solid var(--focus); outline-offset: 2px; }
  .room { color: var(--success); }
  .mode { flex: 1 1 156px; flex-direction: column; gap: var(--space-1); }
  .mode strong { display: flex; align-items: center; gap: var(--space-2); font-weight: 580; }
  .mode b { font-weight: 520; }
  textarea {
    width: 100%;
    resize: vertical;
    min-height: 58px;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    background: var(--surface);
    border: 1px solid var(--edge);
    font-size: var(--text-body);
  }
  textarea::placeholder { color: var(--muted); }
  .context, .options {
    gap: var(--space-3);
    border-top: 1px solid var(--line);
    padding-top: var(--space-3);
  }
  .git-row, .branch, .options {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .git-row { justify-content: space-between; }
  .branch { min-width: 0; font-family: var(--font-mono); color: var(--muted); }
  .toggle-stat { gap: var(--space-1); flex: none; padding: var(--space-1); color: var(--accent); }
  .toggle-stat:hover { color: var(--text); }
  .diff-stat {
    margin: 0;
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-sm);
    background: var(--canvas);
    color: var(--muted);
    max-height: 130px;
    overflow: auto;
    user-select: text;
  }
  .check {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    cursor: pointer;
  }
  .check.inline { align-items: center; flex-wrap: wrap; }
  .check .ui-badge { flex: none; }
  input { margin: 0; flex: none; }
  input:enabled { cursor: pointer; }
  .check:not(.inline) input { margin-top: 3px; }
  .options { flex-wrap: wrap; column-gap: var(--space-5); }
  .actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: var(--space-2);
    padding-top: var(--space-4);
    border-top: 1px solid var(--line);
  }
  .actions button { min-height: 36px; }
  .group { gap: var(--space-1); }
  @media (max-height: 820px) {
    .handoff:has(details[open]), .choices, .context { gap: var(--space-2); }
    section:not(.context), .git-box { gap: var(--space-1); }
    .choices, .context, .options, .actions { padding-top: var(--space-2); }
    .mode, .target { padding-block: 6px; }
    .handoff:has(.target small) textarea { min-height: 50px; padding-block: var(--space-1); }
    .mode { gap: 2px; }
    .toggle-stat, summary { padding-block: 2px; }
  }
</style>
