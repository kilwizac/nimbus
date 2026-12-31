<script lang="ts" module>
  import type { AgentId, HandoffMode, Setting, SubagentMode } from '../../shared/bridge'

  export interface HandoffPreset {
    intent?: 'thread' | 'subagent'
    goal?: string
    brief?: string
    target?: AgentId | 'claude-terminal'
    mode?: HandoffMode
    isolateWorktree?: boolean
    seedDirtyChanges?: boolean
    suggestionId?: string
  }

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
    intent?: 'thread' | 'subagent'
    targets?: AgentId[]
    subagentMode?: SubagentMode
    seedDirtyChanges?: boolean
    customBrief?: string
    targetChoices?: Partial<Record<Setting, string>>
  }
</script>

<script lang="ts">
  import {
    Check, ChevronDown, ChevronRight, CircleAlert, Copy, GitBranch, LoaderCircle, Terminal
  } from '@lucide/svelte'
  import {
    agentIds,
    chatAvailable,
    type HandoffCapsule,
    type HandoffDecision,
    type HandoffDistillResult,
    type NegativeSpaceItem,
    type Settings,
    type Workspace
  } from '../../shared/bridge'
  import { agents, contextModes, formatCapsuleMarkdown, handoffModeLabel, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import DistillControls from './DistillControls.svelte'

  let {
    workspace,
    thread,
    capsule,
    loading = false,
    error = '',
    recommendedAgent,
    canArchiveSource = false,
    preset,
    ondistill,
    oncanceldistill,
    onloadtargetsettings,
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
    preset?: HandoffPreset
    ondistill?: (goal: string, agent: AgentId) => Promise<HandoffDistillResult>
    oncanceldistill?: () => void
    onloadtargetsettings?: (agent: AgentId) => Promise<Settings | undefined>
    onconfirm: (options: HandoffConfirmOptions) => void
    oncancel: () => void
  } = $props()

  const uid = $props.id()

  const negLabels = {
    'rejected-review': 'Rejected',
    'failed-tool': 'Failed',
    error: 'Error',
    stopped: 'Stopped'
  } as const

  const settingLabels: Record<Setting, string> = {
    model: 'Model',
    thought_level: 'Effort',
    mode: 'Mode'
  }
  const settingOrder: Setting[] = ['model', 'thought_level', 'mode']

  let availableAgents = $derived(agentIds.filter(a => chatAvailable(workspace.launchers[a])))

  function pickDefaultTarget(forIntent: 'thread' | 'subagent' = 'thread'): AgentId | 'claude-terminal' {
    const preferred = preset?.target
    if (preferred) {
      if (preferred === 'claude-terminal') {
        if (forIntent === 'thread' && workspace.claudeTerminal) return preferred
      } else if (chatAvailable(workspace.launchers[preferred])) {
        return preferred
      }
    }
    if (recommendedAgent && chatAvailable(workspace.launchers[recommendedAgent])) return recommendedAgent
    const other = agentIds.find(a => a !== thread.agent && chatAvailable(workspace.launchers[a]))
    if (other) return other
    if (chatAvailable(workspace.launchers[thread.agent])) return thread.agent
    if (forIntent === 'thread' && workspace.claudeTerminal) return 'claude-terminal'
    return thread.agent
  }

  function isAgentForkable(cap: HandoffCapsule | undefined, agent: AgentId | 'claude-terminal'): boolean {
    if (!cap || agent === 'claude-terminal') return false
    if (cap.fromMessageId) {
      if (!cap.fromCursor) return false
      const msg = thread.messages.find(m => m.id === cap.fromMessageId)
      if ((msg?.agent ?? thread.agent) !== agent) return false
    }
    if (cap.canNativeForkByAgent && agent in cap.canNativeForkByAgent) {
      return !!cap.canNativeForkByAgent[agent]
    }
    return agent === thread.agent && !!cap.canNativeFork
  }

  function inferNegKind(summary: string): NegativeSpaceItem['kind'] {
    const lower = summary.toLowerCase()
    if (lower.includes('reject')) return 'rejected-review'
    if (lower.includes('stop')) return 'stopped'
    if (lower.includes('fail')) return 'failed-tool'
    return 'error'
  }

  let intent = $state<'thread' | 'subagent'>('thread')
  let subagentMode = $state<SubagentMode>('read-only')
  let multiSelect = $state(false)
  let target = $state<AgentId | 'claude-terminal'>()
  let selectedTargets = $state<AgentId[]>([])
  let mode = $state<HandoffMode>('capsule')
  let goal = $state('')
  let decisionsList = $state<HandoffDecision[]>([])
  let negativeSpaceList = $state<NegativeSpaceItem[]>([])
  let selectedDecisions = $state<string[]>([])
  let selectedNegativeSpace = $state<string[]>([])
  let includeGit = $state(true)
  let isolateWorktree = $state(false)
  let worktreeTouched = $state(false)
  let seedDirtyChanges = $state(true)
  let archiveSource = $state(false)
  let gitExpanded = $state(false)
  let briefExpanded = $state(false)
  let briefMode = $state<'generated' | 'distilled' | 'edited'>('generated')
  let briefText = $state('')
  let distilling = $state(false)
  let distillControls = $state<DistillControls>()

  let settingsCache = $state<Partial<Record<AgentId, Settings | null>>>({})
  let loadingSettingsFor = $state<AgentId>()
  let choicesByAgent = $state<Partial<Record<AgentId, Partial<Record<Setting, string>>>>>({})
  let settingsRequests = new Map<AgentId, number>()
  let settingsSeq = 0

  let seeded: HandoffCapsule | undefined

  $effect(() => {
    if (!capsule || capsule === seeded) return
    seeded = capsule
    const nextIntent: 'thread' | 'subagent' = preset?.intent ?? 'thread'
    intent = nextIntent
    const nextTarget = pickDefaultTarget(nextIntent)
    target = nextTarget
    selectedTargets = nextTarget !== 'claude-terminal' && chatAvailable(workspace.launchers[nextTarget])
      ? [nextTarget]
      : availableAgents.slice(0, 1)
    multiSelect = false
    goal = preset?.goal !== undefined ? preset.goal : capsule.objective
    decisionsList = capsule.decisions
    negativeSpaceList = capsule.negativeSpace
    selectedDecisions = capsule.decisions.map(d => d.id)
    selectedNegativeSpace = capsule.negativeSpace.map(n => n.id)
    includeGit = capsule.git.isRepo
    const nextHasHead = capsule.git.hasHead !== false
    let nextMode: HandoffMode = preset?.mode ?? 'capsule'
    if (nextMode === 'fork' && (nextIntent === 'subagent' || !isAgentForkable(capsule, nextTarget))) {
      nextMode = 'capsule'
    }
    mode = nextMode
    subagentMode = 'read-only'
    isolateWorktree =
      nextTarget !== 'claude-terminal' && capsule.git.isRepo && nextHasHead
        ? (preset?.isolateWorktree ?? false)
        : false
    worktreeTouched = preset?.isolateWorktree !== undefined
    seedDirtyChanges = preset?.seedDirtyChanges ?? true
    archiveSource = false
    if (preset?.brief?.trim()) {
      briefText = preset.brief
      briefMode = 'edited'
      briefExpanded = true
    } else {
      briefText = ''
      briefMode = 'generated'
      briefExpanded = false
    }
    distillControls?.reset()
  })

  let currentTarget = $derived<AgentId | 'claude-terminal'>(target ?? pickDefaultTarget(intent))
  let isTerminalTarget = $derived(!multiSelect && intent === 'thread' && currentTarget === 'claude-terminal')
  let targetAvailable = $derived(
    multiSelect
      ? selectedTargets.length > 0 && selectedTargets.every(a => chatAvailable(workspace.launchers[a]))
      : (currentTarget === 'claude-terminal'
          ? intent === 'thread' && workspace.claudeTerminal
          : chatAvailable(workspace.launchers[currentTarget]))
  )
  let canNativeFork = $derived(
    intent === 'thread' && !multiSelect && !isTerminalTarget && isAgentForkable(capsule, currentTarget)
  )
  let effectiveMode = $derived<HandoffMode>(
    isTerminalTarget ? 'capsule' : (mode === 'fork' && !canNativeFork ? 'capsule' : mode)
  )
  let showDecisions = $derived(isTerminalTarget || effectiveMode !== 'cold-read')
  let canIsolate = $derived(!isTerminalTarget && !!capsule?.git.isRepo)
  let hasGitHead = $derived(capsule?.git.hasHead !== false)
  let canCreateWorktree = $derived(canIsolate && hasGitHead)
  let hasDirtyFiles = $derived((capsule?.git.changedFiles.length ?? 0) > 0)
  let showArchive = $derived(intent === 'thread' && canArchiveSource)
  let forceReadOnly = $derived(
    !isTerminalTarget && (effectiveMode === 'cold-read' || (intent === 'subagent' && subagentMode === 'read-only'))
  )
  let singleAgentTarget = $derived<AgentId | undefined>(
    !multiSelect && !isTerminalTarget && currentTarget !== 'claude-terminal' ? currentTarget : undefined
  )
  let activeTargetSettings = $derived<Settings | undefined>(
    singleAgentTarget ? (settingsCache[singleAgentTarget] ?? undefined) : undefined
  )
  let visibleSettings = $derived(
    activeTargetSettings
      ? settingOrder.filter(key => (activeTargetSettings[key]?.options.length ?? 0) > 0)
      : []
  )
  let distillAgent = $derived<AgentId | undefined>(
    singleAgentTarget && chatAvailable(workspace.launchers[singleAgentTarget])
      ? singleAgentTarget
      : (multiSelect && selectedTargets[0] && chatAvailable(workspace.launchers[selectedTargets[0]]))
        ? selectedTargets[0]
        : chatAvailable(workspace.launchers[thread.agent])
          ? thread.agent
          : availableAgents[0]
  )

  let generatedBrief = $derived.by(() => {
    if (!capsule) return ''
    return formatCapsuleMarkdown(
      { ...capsule, objective: goal.trim() || capsule.objective, decisions: decisionsList, negativeSpace: negativeSpaceList },
      showDecisions ? selectedDecisions : [],
      selectedNegativeSpace,
      capsule.git.isRepo && includeGit,
      { includeReplies: effectiveMode !== 'cold-read' }
    )
  })

  let displayedBrief = $derived(briefMode === 'generated' ? generatedBrief : briefText)

  // Load target agent settings on demand for single non-terminal targets.
  $effect(() => {
    const agent = singleAgentTarget
    const loader = onloadtargetsettings
    if (!agent || !loader || !capsule || !chatAvailable(workspace.launchers[agent])) {
      loadingSettingsFor = undefined
      return
    }
    if (agent in settingsCache) {
      if (loadingSettingsFor === agent) loadingSettingsFor = undefined
      return
    }
    const seq = ++settingsSeq
    settingsRequests.set(agent, seq)
    loadingSettingsFor = agent
    void loader(agent).then(
      loaded => {
        if (settingsRequests.get(agent) !== seq) return
        settingsCache = { ...settingsCache, [agent]: loaded ?? null }
        if (loadingSettingsFor === agent) loadingSettingsFor = undefined
      },
      () => {
        if (settingsRequests.get(agent) !== seq) return
        settingsCache = { ...settingsCache, [agent]: null }
        if (loadingSettingsFor === agent) loadingSettingsFor = undefined
      }
    )
  })

  // What the folded options come to, so nothing is sent unseen.
  let chosen = $derived.by(() => {
    if (!capsule) return ''
    const parts: string[] = []
    if (!isTerminalTarget && effectiveMode === 'fork') {
      parts.push(handoffModeLabel('fork'))
    } else {
      const modeLabel = isTerminalTarget || effectiveMode === 'capsule'
        ? handoffModeLabel('capsule')
        : effectiveMode === 'cold-read'
          ? `${handoffModeLabel('cold-read')} (read-only)`
          : handoffModeLabel(effectiveMode)
      parts.push(modeLabel)
      const files = capsule.git.changedFiles.length
      if (capsule.git.isRepo && includeGit) parts.push(files + (files === 1 ? ' changed file' : ' changed files'))
      if (selectedNegativeSpace.length) parts.push(selectedNegativeSpace.length + (selectedNegativeSpace.length === 1 ? ' problem' : ' problems'))
    }
    if (canCreateWorktree && isolateWorktree) parts.push('Git worktree')
    if (showArchive && archiveSource) parts.push('Archives this thread')
    return parts.join(' · ')
  })

  let canSubmit = $derived(!loading && !distilling && !!capsule && targetAvailable && (isTerminalTarget || !!goal.trim()))

  function selectTarget(next: AgentId | 'claude-terminal') {
    target = next
    if (next === 'claude-terminal') {
      isolateWorktree = false
      worktreeTouched = false
    } else {
      if (mode === 'fork' && !isAgentForkable(capsule, next)) mode = 'capsule'
      if (!selectedTargets.includes(next)) selectedTargets = [next]
    }
  }

  function setIntent(next: 'thread' | 'subagent') {
    if (intent === next) return
    intent = next
    if (next === 'subagent') {
      if (currentTarget === 'claude-terminal') target = pickDefaultTarget('subagent')
      if (mode === 'fork') mode = 'capsule'
      if (subagentMode === 'edit' && canCreateWorktree && !worktreeTouched) isolateWorktree = true
    } else if (!worktreeTouched && subagentMode === 'edit' && isolateWorktree) {
      isolateWorktree = preset?.isolateWorktree ?? false
    }
  }

  function setSubagentMode(next: SubagentMode) {
    if (subagentMode === next) return
    subagentMode = next
    if (next === 'edit') {
      if (mode === 'cold-read') mode = 'capsule'
      if (canCreateWorktree && !worktreeTouched) isolateWorktree = true
    } else if (!worktreeTouched) {
      isolateWorktree = preset?.isolateWorktree ?? false
    }
  }

  function setMultiSelect(enabled: boolean) {
    if (multiSelect === enabled) return
    multiSelect = enabled
    if (enabled) {
      if (mode === 'fork') mode = 'capsule'
      const seed = currentTarget !== 'claude-terminal' && chatAvailable(workspace.launchers[currentTarget])
        ? [currentTarget]
        : availableAgents.slice(0, 1)
      selectedTargets = selectedTargets.filter(a => chatAvailable(workspace.launchers[a]))
      if (!selectedTargets.length) selectedTargets = seed
    } else {
      target = selectedTargets[0] ?? pickDefaultTarget(intent)
    }
  }

  function toggleItem<T>(list: T[], id: T, checked: boolean): T[] {
    if (checked) return list.includes(id) ? list : [...list, id]
    return list.filter(item => item !== id)
  }

  function setTargetChoice(agent: AgentId, setting: Setting, value: string) {
    const next = { ...(choicesByAgent[agent] ?? {}) }
    if (value) next[setting] = value
    else delete next[setting]
    choicesByAgent = { ...choicesByAgent, [agent]: next }
  }

  function resetBrief() {
    if (!capsule) return
    decisionsList = capsule.decisions
    negativeSpaceList = capsule.negativeSpace
    selectedDecisions = capsule.decisions.map(d => d.id)
    selectedNegativeSpace = capsule.negativeSpace.map(n => n.id)
    briefText = ''
    briefMode = 'generated'
  }

  function applyDistill(result: HandoffDistillResult) {
    if (result.objective.trim()) goal = result.objective.trim()
    if (result.decisions.length) {
      decisionsList = result.decisions.map((summary, i) => ({ id: `distilled-d-${i}`, summary }))
      selectedDecisions = decisionsList.map(d => d.id)
    }
    if (result.negativeSpace.length) {
      negativeSpaceList = result.negativeSpace.map((summary, i) => ({
        id: `distilled-n-${i}`,
        kind: inferNegKind(summary),
        summary
      }))
      selectedNegativeSpace = negativeSpaceList.map(n => n.id)
    }
    if (result.brief.trim()) {
      briefText = result.brief
      briefMode = 'distilled'
      briefExpanded = true
    }
  }

  function submit(sendNow: boolean) {
    if (!canSubmit) return
    const resolvedTarget: AgentId | 'claude-terminal' = multiSelect ? selectedTargets[0] : currentTarget
    const resolvedTargets: AgentId[] | undefined =
      isTerminalTarget ? undefined : (multiSelect ? [...selectedTargets] : [resolvedTarget as AgentId])

    let resolvedChoices: Partial<Record<Setting, string>> | undefined
    if (singleAgentTarget) {
      const raw = choicesByAgent[singleAgentTarget]
      if (raw) {
        const filtered: Partial<Record<Setting, string>> = {}
        for (const key of settingOrder) {
          if (key === 'mode' && forceReadOnly) continue
          const val = raw[key]
          if (val) filtered[key] = val
        }
        if (Object.keys(filtered).length) resolvedChoices = filtered
      }
    }

    const customBrief =
      !(!isTerminalTarget && effectiveMode === 'fork') && briefMode !== 'generated'
        ? (briefText.trim() || undefined)
        : undefined

    onconfirm({
      target: resolvedTarget,
      mode: effectiveMode,
      goal: goal.trim(),
      selectedDecisions: showDecisions ? [...selectedDecisions] : [],
      selectedNegativeSpace: [...selectedNegativeSpace],
      includeGit: !!capsule?.git.isRepo && includeGit,
      isolateWorktree: canCreateWorktree && isolateWorktree,
      archiveSource: showArchive && archiveSource,
      sendNow,
      intent,
      ...(resolvedTargets && { targets: resolvedTargets }),
      ...(intent === 'subagent' && { subagentMode }),
      ...(canCreateWorktree && isolateWorktree && hasDirtyFiles && { seedDirtyChanges }),
      ...(customBrief && { customBrief }),
      ...(resolvedChoices && { targetChoices: resolvedChoices })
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
    <p class="ui-alert" role="alert"><CircleAlert size={15} /><span>{error}</span></p>
    <div class="ui-dialog-actions">
      <button type="button" class="ui-button" onclick={oncancel}>Close</button>
    </div>
  {:else if capsule}
    {#if capsule.fromMessageId}
      <div class="branch-banner">
        <GitBranch size={14} />
        <div class="branch-text">
          <strong>Branching from earlier message</strong>
          {#if capsule.fromMessageLabel}
            <span class="excerpt truncate" title={capsule.fromMessageLabel}>{capsule.fromMessageLabel}</span>
          {/if}
        </div>
      </div>
    {/if}

    <section>
      <span class="label">
        Agent
        {#if multiSelect}
          <small>{selectedTargets.length} selected</small>
        {/if}
      </span>
      <div class="targets" role={multiSelect ? 'group' : 'radiogroup'} aria-label={multiSelect ? 'Target agents' : 'Target agent'}>
        {#each agentIds as agent (agent)}
          {const avail = $derived(chatAvailable(workspace.launchers[agent]))}
          {const room = $derived(avail && agent === recommendedAgent)}
          {const checked = $derived(multiSelect ? selectedTargets.includes(agent) : currentTarget === agent)}
          <label class={['target', { picked: multiSelect && checked && avail }]}
            title={!avail ? `${agents[agent].name} isn’t available` : room ? `${agents[agent].name} has room` : agents[agent].name}>
            <input type={multiSelect ? 'checkbox' : 'radio'} name={multiSelect ? undefined : 'handoff-target'}
              {checked} disabled={!avail}
              onchange={e => multiSelect
                ? selectedTargets = toggleItem(selectedTargets, agent, e.currentTarget.checked)
                : selectTarget(agent)} />
            <AgentIcon {agent} />
            <span>{agents[agent].name}</span>
            {#if multiSelect && checked && avail}
              <Check size={13} class="picked" />
            {/if}
            {#if room}
              <small class="room">Has room</small>
            {:else if !avail}
              <small class="muted">Unavailable</small>
            {/if}
          </label>
        {/each}
        {#if intent === 'thread' && workspace.claudeTerminal}
          <label class="target" title={multiSelect ? 'Claude Code terminal can only be targeted on its own' : undefined}>
            <input type={multiSelect ? 'checkbox' : 'radio'} name={multiSelect ? undefined : 'handoff-target'}
              checked={!multiSelect && isTerminalTarget} disabled={multiSelect}
              onchange={() => selectTarget('claude-terminal')} />
            <Terminal size={16} />
            <span>Claude Code terminal</span>
            {#if multiSelect}<small class="muted">Single only</small>{/if}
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
      <textarea id="handoff-goal" class="ui-field" rows="2"
        placeholder={intent === 'subagent' ? 'What should the subagent do?' : 'What should the next agent do?'}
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
              <label class="mode">
                <strong><input type="radio" name="handoff-mode" value="full" bind:group={mode} />{contextModes.full.label}</strong>
                <small>{contextModes.full.about}</small>
              </label>
              {#if canNativeFork}
                <label class="mode">
                  <strong><input type="radio" name="handoff-mode" value="fork" bind:group={mode} />Full history</strong>
                  <small>Starts from a copy of this session.</small>
                </label>
              {/if}
              <label class="mode">
                <strong><input type="radio" name="handoff-mode" value="cold-read" bind:group={mode}
                  onchange={() => { if (intent === 'subagent') setSubagentMode('read-only') }} />{contextModes['cold-read'].label}</strong>
                <small><b>Read-only.</b> Code changes and what went wrong, without the plan.</small>
              </label>
            </div>
          </section>
        {/if}

        {#if isTerminalTarget || effectiveMode !== 'fork'}
          <section class="context">
            {#if capsule.git.isRepo}
              <div class="git-box">
                <div class="git-row">
                  <label class="ui-check inline">
                    <input type="checkbox" bind:checked={includeGit} />
                    <span>Include Git</span>
                    <span class="branch">
                      <GitBranch size={15} />
                      <span class="truncate">{capsule.git.branch || 'detached'}</span>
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

            {#if showDecisions && decisionsList.length > 0}
              <div class="group">
                <span class="label">Plan <small>{selectedDecisions.length} of {decisionsList.length} included</small></span>
                {#each decisionsList as decision (decision.id)}
                  <label class="ui-check">
                    <input type="checkbox" checked={selectedDecisions.includes(decision.id)}
                      onchange={e => selectedDecisions = toggleItem(selectedDecisions, decision.id, e.currentTarget.checked)} />
                    <span>{decision.summary}</span>
                  </label>
                {/each}
              </div>
            {/if}

            {#if negativeSpaceList.length > 0}
              <div class="group">
                <span class="label">What went wrong <small>{selectedNegativeSpace.length} of {negativeSpaceList.length} included</small></span>
                {#each negativeSpaceList as item (item.id)}
                  <label class="ui-check">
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

        {#if singleAgentTarget && onloadtargetsettings && (loadingSettingsFor === singleAgentTarget || visibleSettings.length > 0)}
          <section class="target-settings">
            <span class="label">
              {agents[singleAgentTarget].name} settings
              {#if loadingSettingsFor === singleAgentTarget}
                <LoaderCircle size={13} class="spin" />
              {/if}
            </span>
            {#if visibleSettings.length > 0 && activeTargetSettings}
              <div class="select-grid">
                {#each visibleSettings as key (key)}
                  {const choice = $derived(activeTargetSettings[key]!)}
                  {const lockedMode = $derived(key === 'mode' && forceReadOnly)}
                  {const selectId = `${uid}-setting-${key}`}
                  <div class="select-field">
                    <label for={selectId}>{settingLabels[key]}</label>
                    <div class="ui-select">
                      <select id={selectId}
                        disabled={lockedMode}
                        aria-describedby={lockedMode ? `${uid}-readonly-note` : undefined}
                        value={lockedMode ? '' : (choicesByAgent[singleAgentTarget]?.[key] ?? '')}
                        onchange={e => singleAgentTarget && setTargetChoice(singleAgentTarget, key, e.currentTarget.value)}>
                        <option value="">{lockedMode ? 'Read-only' : 'Agent default'}</option>
                        {#each choice.options as opt (opt.value)}
                          <option value={opt.value}>{opt.name}</option>
                        {/each}
                      </select>
                      <ChevronDown size={14} />
                    </div>
                  </div>
                {/each}
              </div>
              {#if forceReadOnly && visibleSettings.includes('mode')}
                <p id={`${uid}-readonly-note`} class="muted">
                  {effectiveMode === 'cold-read'
                    ? 'Read-only mode is enforced for Changes only.'
                    : 'Read-only mode is enforced for read-only subagents.'}
                </p>
              {/if}
            {/if}
          </section>
        {/if}

        {#if canIsolate || showArchive}
          <div class="options">
            {#if canIsolate}
              <div class="worktree-group">
                <div class="worktree-row">
                  <label class="ui-check">
                    <input type="checkbox"
                      checked={hasGitHead && isolateWorktree}
                      disabled={!hasGitHead}
                      aria-describedby={!hasGitHead ? `${uid}-no-head` : undefined}
                      onchange={e => { isolateWorktree = e.currentTarget.checked; worktreeTouched = true }} />
                    <span>Isolate in Git worktree</span>
                  </label>
                  {#if !hasGitHead}
                    <small id={`${uid}-no-head`} class="muted">Create an initial commit first.</small>
                  {/if}
                </div>
                {#if canCreateWorktree && isolateWorktree && hasDirtyFiles}
                  <label class="ui-check nested">
                    <input type="checkbox" bind:checked={seedDirtyChanges} />
                    <span>Copy uncommitted changes into worktree</span>
                  </label>
                {/if}
              </div>
            {/if}
            {#if showArchive}
              <label class="ui-check">
                <input type="checkbox" bind:checked={archiveSource} />
                <span>Archive source thread</span>
              </label>
            {/if}
          </div>
        {/if}
      </div>
    </details>

    <div class="delivery">
      <div class="delivery-row">
        <div class="ui-segmented" role="group" aria-label="Handoff destination">
          <button type="button" aria-pressed={intent === 'thread'} onclick={() => setIntent('thread')}>New thread</button>
          <button type="button" aria-pressed={intent === 'subagent'} onclick={() => setIntent('subagent')}>Subagent</button>
        </div>
        <label class="ui-check inline multi-toggle"
          title={availableAgents.length < 2 ? 'Requires at least two available agents' : 'Run across multiple agents in parallel'}>
          <input type="checkbox" checked={multiSelect} disabled={availableAgents.length < 2}
            onchange={e => setMultiSelect(e.currentTarget.checked)} />
          <span>Multiple agents</span>
        </label>
      </div>

      {#if intent === 'subagent'}
        <div class="subagent-row">
          <div class="ui-segmented compact" role="group" aria-label="Subagent permissions">
            <button type="button" aria-pressed={subagentMode === 'read-only'} onclick={() => setSubagentMode('read-only')}>Read-only</button>
            <button type="button" aria-pressed={subagentMode === 'edit'} onclick={() => setSubagentMode('edit')}>Can edit</button>
          </div>
          <small class="muted">
            {#if subagentMode === 'read-only'}
              Runs inline without editing files.
            {:else if canCreateWorktree && isolateWorktree}
              Runs inline in an isolated Git worktree.
            {:else}
              Runs inline and can edit files in this project.
            {/if}
          </small>
        </div>
      {/if}
    </div>

    {#if isTerminalTarget || effectiveMode !== 'fork'}
      <div class="brief-section">
        <DistillControls
          bind:this={distillControls}
          bind:busy={distilling}
          canReset={briefMode !== 'generated'}
          onreset={resetBrief}
          label={distillAgent ? `Distill with ${agents[distillAgent].name}` : 'Distill'}
          busyLabel={distillAgent ? `Distilling with ${agents[distillAgent].name}…` : 'Distilling…'}
          ondistill={ondistill && distillAgent ? () => ondistill(goal.trim() || capsule.objective, distillAgent!) : undefined}
          onapply={applyDistill}
          oncancel={oncanceldistill}
        >
          {#snippet lead()}
            <button type="button" class="toggle-stat" aria-expanded={briefExpanded}
              onclick={() => briefExpanded = !briefExpanded}>
              {#if briefExpanded}<ChevronDown size={14} />{:else}<ChevronRight size={14} />{/if}
              <span>Brief preview</span>
            </button>
            {#if briefMode === 'distilled'}
              <span class="ui-badge" data-tone="accent">Distilled</span>
            {:else if briefMode === 'edited'}
              <span class="ui-badge">Edited</span>
            {/if}
          {/snippet}
        </DistillControls>
        {#if briefExpanded}
          <label class="sr-only" for={`${uid}-brief`}>Brief preview</label>
          <textarea id={`${uid}-brief`} class="ui-field brief" rows="7"
            value={displayedBrief}
            oninput={e => { briefText = e.currentTarget.value; briefMode = 'edited' }}></textarea>
        {/if}
      </div>
    {/if}

    <div class="ui-dialog-actions">
      {#if intent === 'subagent'}
        <button type="button" class="ui-button" onclick={oncancel}>Cancel</button>
        <button type="button" class="ui-button primary" disabled={!canSubmit} onclick={() => submit(true)}>
          {multiSelect && selectedTargets.length > 1 ? `Spawn ${selectedTargets.length} subagents` : 'Spawn subagent'}
        </button>
      {:else if isTerminalTarget}
        <button type="button" class="ui-button primary" disabled={!canSubmit} onclick={() => submit(false)}>
          <Copy size={14} />Copy brief &amp; open terminal
        </button>
      {:else if multiSelect && selectedTargets.length > 1}
        <button type="button" class="ui-button" disabled={!canSubmit} onclick={() => submit(false)}>
          Open {selectedTargets.length} in composers
        </button>
        <button type="button" class="ui-button primary" disabled={!canSubmit} onclick={() => submit(true)}>
          Hand off to {selectedTargets.length} agents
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
  .handoff, section, .choices, .group, .git-box, .delivery, .brief-section, .worktree-group {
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
  .branch-banner {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--muted);
    min-width: 0;
  }
  .branch-banner > :global(svg) { color: var(--accent); }
  .branch-text { display: flex; align-items: baseline; gap: var(--space-2); min-width: 0; flex: 1; }
  .branch-text strong { color: var(--text); font-weight: 550; white-space: nowrap; }
  .excerpt { min-width: 0; color: var(--muted); }
  .loading { display: flex; align-items: center; justify-content: center; gap: var(--space-2); }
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
  summary:hover, details[open] summary, .mode b { color: var(--text); }
  summary small { margin-left: auto; text-align: right; }
  details[open] > summary > :global(svg) { transform: rotate(90deg); }
  .choices { gap: var(--space-3); padding-top: var(--space-3); }
  .targets, .modes { display: flex; flex-wrap: wrap; gap: var(--space-2); }
  .target, .mode {
    display: flex;
    padding: var(--space-2) 10px;
    border-radius: var(--radius-md);
    background: none;
    border: 1px solid transparent;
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
  .target.picked:has(small) { grid-template-columns: auto auto auto; }
  .target small { grid-column: 1 / -1; text-align: center; line-height: 1.2; }
  .target :global(.picked) { color: var(--accent); }
  .target input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; }
  .target:has(:disabled) { color: var(--muted); background: none; cursor: default; }
  .target:hover:has(:enabled), .mode:hover { background: var(--hover); }
  .target:has(:checked:enabled), .mode:has(:checked) { background: var(--raised); color: var(--text); }
  .target:has(:focus-visible), .mode:has(:focus-visible) { outline: 2px solid var(--focus); outline-offset: 2px; }
  .room { color: var(--success); }
  .mode { flex: 1 1 156px; flex-direction: column; gap: var(--space-1); }
  .mode strong { display: flex; align-items: center; gap: var(--space-2); font-weight: 580; }
  .mode b { font-weight: 520; }
  textarea { resize: vertical; min-height: 58px; font-size: var(--text-body); }
  textarea.brief { min-height: 120px; max-height: 36dvh; font-family: var(--font-mono); font-size: var(--text-sm); line-height: 1.5; }
  .context, .options, .target-settings {
    gap: var(--space-3);
    border-top: 1px solid var(--line);
    padding-top: var(--space-3);
  }
  .git-row, .branch, .options, .worktree-row, .delivery-row, .subagent-row {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .git-row { justify-content: space-between; min-width: 0; }
  .git-row > label { min-width: 0; flex: 1; }
  .branch { min-width: 0; max-width: 100%; font-family: var(--font-mono); color: var(--muted); }
  .toggle-stat { gap: var(--space-1); flex: none; padding: var(--space-1); color: var(--accent); border-radius: var(--radius-sm); }
  .toggle-stat:hover { color: var(--text); background: var(--hover); }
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
  .ui-check .ui-badge { flex: none; }
  .mode input { margin: 0; flex: none; cursor: pointer; }
  .options { flex-wrap: wrap; align-items: flex-start; column-gap: var(--space-5); }
  .worktree-row, .delivery-row, .subagent-row { flex-wrap: wrap; }
  .delivery-row { justify-content: space-between; }
  .select-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: var(--space-2); }
  .select-field { display: flex; flex-direction: column; gap: var(--space-1); min-width: 0; }
  .select-field label { font-size: var(--text-sm); color: var(--muted); }
  .select-field select { font-size: var(--text-sm); }
  .multi-toggle { flex: none; color: var(--muted); }
  .multi-toggle:has(:checked) { color: var(--text); }
  .group { gap: var(--space-1); }
  @media (max-height: 820px) {
    .handoff:has(details[open]), .choices, .context, .handoff { gap: var(--space-2); }
    section:not(.context), .git-box { gap: var(--space-1); }
    .choices, .context, .options, .target-settings, .ui-dialog-actions { padding-top: var(--space-2); }
    .mode, .target { padding-block: 6px; }
    .handoff:has(.target small) textarea:not(.brief) { min-height: 50px; padding-block: var(--space-1); }
    .mode { gap: 2px; }
    .toggle-stat, summary { padding-block: 2px; }
  }
</style>
