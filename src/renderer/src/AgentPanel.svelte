<script lang="ts">
  import { onDestroy } from 'svelte'
  import { ArrowUpRight, Check, ChevronDown, CircleAlert, LoaderCircle, RefreshCw, Terminal } from '@lucide/svelte'
  import {
    agents, agentIds, chatAvailable, type AccountAction, type AccountState,
    type AgentId, type AgentSetup, type LauncherInfo
  } from '../../shared/bridge'
  import AgentIcon from './AgentIcon.svelte'

  let { launchers, checkingClis = false, initialAgent, onchecked, onaccount, onterminal }: {
    launchers: AgentSetup['launchers']
    checkingClis?: boolean
    initialAgent?: AgentId
    onchecked: (setup: AgentSetup) => void
    onaccount?: (agent: AgentId, state: AccountState) => void
    onterminal?: () => void
  } = $props()

  // Rows open independently. Closing one to open another would move the row being clicked.
  let expanded = $derived<Partial<Record<AgentId, boolean>>>(initialAgent ? { [initialAgent]: true } : {})
  let manualChecking = $state<'checking' | 'cancelling'>()
  let inFlightCheck = false
  let isChecking = $derived(manualChecking === 'checking' || (!!checkingClis && manualChecking !== 'cancelling'))
  let checkBusy = $derived(isChecking || manualChecking === 'cancelling')
  let pending = $state<Partial<Record<AgentId, AccountAction | 'cancelling'>>>({})
  let status = $state<Partial<Record<AgentId, AccountState>>>({})
  let error = $state('')

  $effect(() => {
    if (manualChecking === 'cancelling' && !checkingClis && !inFlightCheck) manualChecking = undefined
  })

  const labels: Record<AccountState, string> = {
    'signed-in': 'Signed in', subscription: 'Claude subscription', 'api-key': 'API key configured', cloud: 'Cloud provider configured',
    setup: 'Setup needed', unknown: 'Account unverified', 'not-required': 'No login needed',
    failed: 'Couldn’t connect'
  }

  function problem(id: AgentId, launcher: LauncherInfo) {
    const validation = launcher.source && launcher.validation
    const key = id === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE'
    switch (launcher.source ? validation?.issue : launcher.reason) {
      case 'invalid-override':
        return { label: 'Invalid path', help: `Set ${key} to an absolute executable path or remove it, then restart Nimbus.` }
      case 'missing-node':
        return { label: 'Node.js missing', help: 'Install Node.js on PATH and restart Nimbus to use ACP chat.' }
      case 'missing-adapter':
        return { label: 'Adapter missing', help: 'Reinstall Nimbus dependencies to restore the ACP adapter.' }
      case 'adapter-failed':
        return { label: 'Adapter failed', help: 'Node.js couldn’t load the ACP adapter. Check the Node.js version on PATH and reinstall Nimbus dependencies.' }
      case 'missing-cli':
        return { label: 'Not installed', help: 'Install the Antigravity CLI (agy) on PATH. Restart Nimbus if PATH changed.' }
      case 'outdated':
        return { label: 'Update needed', help: `Chat requires version ${validation?.minimum} or later. Update ${launcher.source === 'bundled' ? 'the adapter' : 'the CLI'} and check again.` }
      case 'unverified':
        return { label: 'Version unverified', help: `Check that the executable is the correct CLI, version ${validation?.minimum} or later.` }
      case 'no-acp':
        return { label: 'ACP unavailable', help: 'Check that “agy acp --help” works. Update Antigravity and check again.' }
      case 'timeout':
        return { label: 'Check timed out', help: 'The CLI took too long to respond. Try checking again.' }
      case 'failed':
        return { label: 'Check failed', help: 'Check the CLI installation and permissions, then try again.' }
    }
  }

  async function checkClis() {
    inFlightCheck = true
    manualChecking = 'checking'
    error = ''
    try {
      const setup = await window.nimbus.checkClis()
      if (manualChecking === 'checking') {
        status = {}
        onchecked(setup)
      }
    } catch {
      error = 'Couldn’t check the CLIs. Try again.'
    } finally {
      inFlightCheck = false
      manualChecking = undefined
    }
  }

  function cancelCheck() {
    manualChecking = 'cancelling'
    void window.nimbus.cancelCliCheck()
  }

  async function account(id: AgentId, action: AccountAction) {
    pending[id] = action
    delete status[id]
    try {
      const result = await window.nimbus.account(id, action)
      if (pending[id] === action) {
        status[id] = result
        onaccount?.(id, result)
      }
    } catch {
      if (pending[id] === action) status[id] = 'failed'
    } finally {
      delete pending[id]
    }
  }

  function cancel(id: AgentId) {
    pending[id] = 'cancelling'
    void window.nimbus.cancelAccount(id)
  }

  function guide(id: AgentId | 'claude-terminal') {
    error = ''
    window.nimbus.agentDocs(id).catch(() => error = 'Couldn’t open the browser. See docs/agents.md for setup links.')
  }

  onDestroy(() => {
    if (manualChecking === 'checking') cancelCheck()
    for (const id of agentIds) if (pending[id] && pending[id] !== 'cancelling') cancel(id)
  })
</script>

<div class="agents">
  <div class="heading">
    <h3>Agents</h3>
    <button class="check" disabled={manualChecking === 'cancelling' || agentIds.some(id => pending[id])}
      onclick={isChecking ? cancelCheck : checkClis}
      title={isChecking ? 'Cancel CLI checks' : 'Refresh installations and check CLI compatibility without signing in'}>
      {#if checkBusy}
        <LoaderCircle class="spin" size={14} />{isChecking ? 'Cancel check' : 'Cancelling…'}
      {:else}
        <RefreshCw size={14} />Check CLIs
      {/if}
    </button>
  </div>
  {#if error}<p role="alert">{error}</p>{/if}
  {#each agentIds as id (id)}
    {const agent = $derived(agents[id])}
    {const launcher = $derived(launchers[id])}
    {const validation = $derived(launcher.source && launcher.validation)}
    {const issue = $derived(problem(id, launcher))}
    {const state = $derived(status[id])}
    <section aria-label={agent.name}>
      <button class="summary" aria-expanded={!!expanded[id]}
        onclick={() => expanded = { ...expanded, [id]: !expanded[id] }}>
        <AgentIcon agent={id} size={19} />
        <span class="name">
          <strong>{agent.name}</strong>
          <small aria-live="polite">
            {#if pending[id]}
              <LoaderCircle class="spin" size={13} />
              {pending[id] === 'login' ? 'Finish in browser' : pending[id] === 'check' ? 'Checking account…' : 'Cancelling…'}
            {:else if state}
              {id === 'claude' && state === 'setup' ? 'Chat setup needed' : labels[state]}
            {/if}
          </small>
        </span>
        <span class={['source', { checking: isChecking }]} aria-live="polite" aria-busy={isChecking}>
          {#if launcher.source}
            <small title={validation?.minimum ? 'Minimum version for chat is ' + validation.minimum : undefined}>
              {launcher.source === 'installed' ? 'Installed CLI' : 'Bundled CLI'}
              {#if validation?.version} · {validation.version}{:else if validation && !issue} · ACP supported{/if}
              {#if validation && !issue}<Check class="verified" size={15} />{/if}
            </small>
          {/if}
          {#if issue}<small class="warning"><CircleAlert size={13} />{issue.label}</small>{/if}
        </span>
        <ChevronDown size={15} />
      </button>
      {#if expanded[id]}
        <div class="details" {@attach node => node.scrollIntoView({ block: 'nearest' })}>
          {#if issue}<p class="warning">{issue.help}</p>{/if}
          {#if id === 'claude'}
            <p>ACP chat uses a Console API key or cloud provider with separate billing.</p>
          {:else if id === 'antigravity'}
            <p>Use your Google account for Gemini through <code>agy acp</code>.</p>
          {:else}
            <p>Use your local Codex login. API keys incur separate charges.</p>
          {/if}
          <code>{agent.command}</code>
          <div class="controls">
            {#if pending[id]}
              <button disabled={pending[id] === 'cancelling'} onclick={() => cancel(id)}>Cancel</button>
            {:else if chatAvailable(launcher)}
              <button disabled={checkBusy} onclick={() => account(id, 'check')}>Check account</button>
              {#if id !== 'claude' && state !== 'signed-in' && state !== 'not-required'}
                <button disabled={checkBusy} onclick={() => account(id, 'login')}>Sign in with {id === 'codex' ? 'ChatGPT' : 'Google'}</button>
              {/if}
            {/if}
            <button class="guide" aria-label="{agent.name} setup guide" onclick={() => guide(id)}>
              Setup guide <ArrowUpRight size={14} />
            </button>
          </div>
          {#if state === 'failed' || state === 'unknown'}
            <p role="alert">Check your CLI version and sign in from a terminal, then check again.</p>
          {/if}
          {#if id === 'claude'}
            <div class="terminal">
              {#if onterminal}
                <p>{state === 'subscription' ? 'You’re signed in with a Claude subscription. Use it in the terminal.' : 'Use your subscription in Claude Code.'} Check billing with <code>/status</code>.</p>
                <button class={{ primary: state === 'subscription' }} onclick={onterminal}><Terminal size={14} />Open terminal</button>
              {:else}
                <p>Install Claude Code on PATH to use your subscription in a terminal.</p>
                <button onclick={() => guide('claude-terminal')}>Install guide <ArrowUpRight size={14} /></button>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    </section>
  {/each}
</div>

<style>
  .heading, .controls, small, .terminal { display: flex; align-items: center; gap: 8px; }
  .heading { justify-content: space-between; margin-bottom: 10px; }
  h3 { margin: 0; font-size: 15px; font-weight: 550; }
  section { margin: 2px -10px; border-radius: 10px; }
  section:has([aria-expanded="true"]) { background: #14161b; }
  .summary {
    width: 100%;
    padding: 10px;
    min-height: 46px;
    border-radius: inherit;
    gap: 10px;
    text-align: left;
  }
  .summary:hover { background: var(--hover); }
  .summary > :global(svg) { color: var(--muted); }
  [aria-expanded="true"] > :global(svg) { transform: rotate(180deg); }
  strong { font-weight: 500; }
  /* The account status sits beside the name, so a row keeps its height when it appears. */
  .name { display: flex; align-items: center; gap: 10px; min-width: 0; white-space: nowrap; }
  .name small { overflow: hidden; }
  .source { flex: none; margin-left: auto; font-size: 13px; color: var(--muted); transition: opacity 120ms; }
  .source.checking { opacity: .5; }
  small, p { color: var(--muted); font-size: 13px; line-height: 1.5; }
  small { gap: 5px; }
  .source small { justify-content: end; }
  .source :global(svg.verified) { color: #95d5b9; }
  .details { padding: 0 10px 14px 39px; }
  code { font-size: 12px; user-select: text; }
  .details > code { display: block; margin-top: 4px; }
  .controls { margin-top: 10px; flex-wrap: wrap; }
  .terminal { margin-top: 12px; gap: 12px; }
  .terminal button { color: var(--accent); flex: none; gap: 6px; }
  button:not(.summary) { font-size: 13px; border-radius: 7px; padding: 6px 10px; }
  button:not(.summary):hover:enabled { background: var(--selected); }
  button:disabled { cursor: default; opacity: .6; }
  .controls button:not(.guide), .terminal button { border: 1px solid var(--edge); }
  .terminal button.primary { color: var(--text); background: var(--selected); }
  .check, .guide { color: var(--accent); gap: 6px; margin-right: -10px; }
  .guide { margin-left: auto; gap: 2px; }
  .warning, [role="alert"] { color: #ffc097; }
  p.warning { margin-bottom: 6px; }
  [role="alert"] { margin-top: 6px; }
  @media (max-height: 720px) {
    .summary { padding-block: 8px; min-height: 40px; }
  }
</style>
