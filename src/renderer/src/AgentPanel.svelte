<script lang="ts">
  import { onDestroy } from 'svelte'
  import { ArrowUpRight, Check, ChevronDown, CircleAlert, Copy, LoaderCircle, RefreshCw, Terminal } from '@lucide/svelte'
  import {
    agents, agentIds, agentInstalled, chatAvailable, type AccountAction, type AccountState,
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
  let copyResult = $state<{ id: AgentId; success: boolean }>()

  async function copyCommand(id: AgentId) {
    try {
      await window.nimbus.copyText(agents[id].command)
      copyResult = { id, success: true }
    } catch {
      copyResult = { id, success: false }
    }
  }

  $effect(() => {
    if (!copyResult) return
    const timer = setTimeout(() => copyResult = undefined, 2500)
    return () => clearTimeout(timer)
  })

  $effect(() => {
    if (manualChecking === 'cancelling' && !checkingClis && !inFlightCheck) manualChecking = undefined
  })

  const labels: Record<AccountState, string> = {
    'signed-in': 'Signed in', subscription: 'Claude subscription', 'api-key': 'API key configured', cloud: 'Cloud provider configured',
    setup: 'Setup needed', unknown: 'Account unverified', 'not-required': 'No login needed',
    failed: 'Couldn’t connect'
  }

  const clis = { codex: 'Codex CLI (codex)', claude: 'Claude Code CLI (claude)', antigravity: 'Antigravity CLI (agy)' }

  function problem(id: AgentId, launcher: LauncherInfo) {
    const validation = launcher.source && launcher.validation
    const key = id === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE'
    switch (!agentInstalled(launcher) ? 'missing-cli' : launcher.source ? validation?.issue : launcher.reason) {
      case 'invalid-override':
        return { label: 'Invalid path', help: `Set ${key} to an absolute executable path or remove it, then restart Nimbus.` }
      case 'missing-node':
        return { label: 'Node.js missing', help: 'Install Node.js on PATH and restart Nimbus to use ACP chat.' }
      case 'missing-adapter':
        return { label: 'Adapter missing', help: 'Reinstall Nimbus dependencies to restore the ACP adapter.' }
      case 'adapter-failed':
        return { label: 'Adapter failed', help: 'Node.js couldn’t load the ACP adapter. Check the Node.js version on PATH and reinstall Nimbus dependencies.' }
      case 'missing-cli':
        return { label: 'Not installed', help: `Install the ${clis[id]} on PATH. Restart Nimbus if PATH changed.` }
      case 'outdated':
        return { label: 'Update needed', help: `Chat requires version ${validation?.minimum} or later. Update the CLI and check again.` }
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

<div class="heading">
  <h3>Agents</h3>
  <button class="ui-button" disabled={manualChecking === 'cancelling' || agentIds.some(id => pending[id])}
    onclick={isChecking ? cancelCheck : checkClis}
    title={isChecking ? 'Cancel CLI checks' : 'Refresh installations and check CLI compatibility without signing in'}>
    {#if checkBusy}
      <LoaderCircle class="spin" size={14} />{isChecking ? 'Cancel check' : 'Cancelling…'}
    {:else}
      <RefreshCw size={14} />Check CLIs
    {/if}
  </button>
</div>
{#if error}<p class="error" role="alert">{error}</p>{/if}
<div class="group">
  {#each agentIds as id (id)}
    {const agent = $derived(agents[id])}
    {const launcher = $derived(launchers[id])}
    {const validation = $derived(launcher.source && launcher.validation)}
    {const issue = $derived(problem(id, launcher))}
    {const state = $derived(status[id])}
    {const connected = $derived(!!state && !['setup', 'unknown', 'failed'].includes(state))}
    <section aria-label={agent.name}>
      <button class="summary" aria-expanded={!!expanded[id]}
        onclick={() => expanded = { ...expanded, [id]: !expanded[id] }}>
        <AgentIcon agent={id} size={22} />
        <span class="name">
          <strong>{agent.name}</strong>
          <small class="truncate" aria-live="polite" aria-busy={isChecking}
            title={validation?.minimum ? 'Minimum version for chat is ' + validation.minimum : undefined}>
            {#if launcher.source === 'installed'}
              Installed CLI
              {#if validation?.version} · {validation.version}{:else if validation && !issue} · ACP supported{/if}
            {:else}
              Unavailable
            {/if}
          </small>
        </span>
        <span class="status" aria-live="polite">
          {#if pending[id]}
            <span class="ui-badge" data-tone="accent">
              <LoaderCircle class="spin" size={14} />
              {pending[id] === 'login' ? 'Finish in browser' : pending[id] === 'check' ? 'Checking account…' : 'Cancelling…'}
            </span>
          {:else if checkBusy}
            <span class="checking">{isChecking ? 'Checking CLI…' : 'Cancelling…'}</span>
          {:else}
            {#if issue}<span class="ui-badge" data-tone="warning"><CircleAlert size={14} />{issue.label}</span>{/if}
            {#if state}
              <span class="ui-badge" data-tone={connected ? 'success' : state === 'failed' ? 'danger' : 'warning'}>
                {#if connected}<Check size={14} />{:else}<CircleAlert size={14} />{/if}{labels[state]}
              </span>
            {:else if validation && !issue}
              <span class="ui-badge" data-tone="success"><Check size={14} />CLI ready</span>
            {:else if !issue}
              <small>Not checked</small>
            {/if}
          {/if}
        </span>
        <ChevronDown size={16} />
      </button>
      {#if expanded[id]}
        <div class="details" {@attach node => node.scrollIntoView({ block: 'nearest' })}>
          {#if issue}<p class="warning">{issue.help}</p>{/if}
          {#if id === 'claude'}
            <p>Use your Claude subscription through Claude Code, or configure an API key or cloud provider.</p>
          {:else if id === 'antigravity'}
            <p>Use your Google account for Gemini through <code>agy acp</code>.</p>
          {:else}
            <p>Use your local Codex login. API keys incur separate charges.</p>
          {/if}
          <div class="command">
            <Terminal size={15} />
            <code>{agent.command}</code>
            <span role="status">
              {#if copyResult?.id === id}
                {#if copyResult.success}<span class="success">Copied</span>{:else}<span class="warning">Copy failed</span>{/if}
              {/if}
            </span>
            <button class="icon" aria-label="Copy {agent.name} sign-in command" title="Copy sign-in command"
              onclick={() => copyCommand(id)}>
              {#if copyResult?.id === id && copyResult.success}<Check size={16} />{:else}<Copy size={16} />{/if}
            </button>
          </div>
          <div class="controls">
            {#if pending[id]}
              <button class="ui-button" disabled={pending[id] === 'cancelling'} onclick={() => cancel(id)}>Cancel</button>
            {:else if chatAvailable(launcher)}
              <button class="ui-button" disabled={checkBusy} onclick={() => account(id, 'check')}>Check account</button>
              {#if !connected}
                <button class="ui-button primary" disabled={checkBusy} onclick={() => account(id, 'login')}>Sign in with {id === 'codex' ? 'ChatGPT' : id === 'claude' ? 'Claude' : 'Google'}</button>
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
                <p>Open the interactive Claude Code terminal. Check billing or limits with <code>/status</code> or <code>/usage</code>.</p>
                <button class="ui-button" onclick={onterminal}><Terminal size={14} />Open terminal</button>
              {:else}
                <p>Install Claude Code on PATH to also open an interactive terminal.</p>
                <button class="ui-button" onclick={() => guide('claude-terminal')}>Install guide <ArrowUpRight size={14} /></button>
              {/if}
            </div>
          {/if}
        </div>
      {/if}
    </section>
  {/each}
</div>

<style>
  .heading, .controls, .command, .terminal { display: flex; align-items: center; gap: var(--space-2); }
  .heading { align-items: flex-start; justify-content: space-between; }
  .summary { width: 100%; min-height: 64px; padding: var(--space-3) var(--space-4); gap: var(--space-3); text-align: left; }
  .summary:hover { background: var(--hover); }
  .summary:focus-visible { border-radius: var(--radius-md); }
  .summary > :global(svg) { color: var(--muted); transition: rotate var(--fast) var(--ease-out); }
  [aria-expanded="true"] > :global(svg) { rotate: 180deg; color: var(--accent); }
  strong { font-weight: 600; }
  small, p { color: var(--muted); font-size: var(--text-sm); line-height: 1.5; }
  .name { display: grid; flex: 1; min-width: 0; }
  .status { display: grid; justify-items: end; gap: var(--space-1); font-size: var(--text-sm); }
  .checking { color: var(--accent); }
  .details { padding: 0 var(--space-4) var(--space-4) 50px; }
  code { font-size: var(--text-sm); user-select: text; color: var(--text); overflow-wrap: anywhere; }
  .command {
    margin-top: var(--space-3);
    padding: var(--space-1) var(--space-1) var(--space-1) var(--space-3);
    color: var(--muted);
    background: var(--panel);
    border-radius: var(--radius-md);
    font-size: var(--text-sm);
  }
  .command [role="status"] { margin-left: auto; }
  .success { color: var(--success); }
  .controls { margin-top: var(--space-3); flex-wrap: wrap; }
  .terminal { margin-top: var(--space-4); padding-top: var(--space-4); gap: var(--space-4); border-top: 1px solid var(--edge); }
  .terminal p { flex: 1; }
  .guide { margin-left: auto; gap: var(--space-1); min-height: 32px; color: var(--accent); font-size: var(--text-sm); }
  .guide:hover { text-decoration: underline; }
  .warning { color: var(--warning); }
  p.warning { margin-bottom: var(--space-2); }
  [role="alert"] { margin-top: var(--space-2); color: var(--danger); }
  .error { margin: 0 0 var(--space-3); }
  @media (max-height: 720px) {
    .summary { padding-block: 7px; min-height: 52px; }
  }
</style>
