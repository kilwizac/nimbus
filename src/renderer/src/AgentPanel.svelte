<script lang="ts">
  import { onDestroy } from 'svelte'
  import { ArrowUpRight, LoaderCircle, Terminal } from '@lucide/svelte'
  import {
    agents, agentIds, type AccountAction, type AccountState, type AgentId, type Launchers
  } from '../../shared/bridge'
  import AgentIcon from './AgentIcon.svelte'

  let { launchers, onterminal }: { launchers: Launchers; onterminal?: () => void } = $props()
  let pending = $state<Partial<Record<AgentId, AccountAction | 'cancelling'>>>({})
  let status = $state<Partial<Record<AgentId, AccountState>>>({})
  let rows = $derived(agentIds.map(id => ({ id, agent: agents[id], state: status[id] })))
  let docsError = $state(false)

  const labels: Record<AccountState, string> = {
    'signed-in': 'Signed in', 'api-key': 'API key configured', cloud: 'Cloud provider configured',
    setup: 'Setup needed', unknown: 'Account unverified', 'not-required': 'No login needed',
    failed: 'Couldn’t connect'
  }

  async function account(id: AgentId, action: AccountAction) {
    pending[id] = action
    delete status[id]
    try {
      const result = await window.nimbus.account(id, action)
      if (pending[id] === action) status[id] = result
    } catch {
      status[id] = 'failed'
    } finally {
      delete pending[id]
    }
  }

  function cancel(id: AgentId) {
    pending[id] = 'cancelling'
    void window.nimbus.cancelAccount(id)
  }

  onDestroy(() => {
    for (const id of agentIds) if (pending[id]) cancel(id)
  })
</script>

<p>Check your local CLI accounts or run the commands in a terminal.</p>
{#each rows as { id, agent, state } (id)}
  <section aria-label={agent.name}>
    <div class="heading">
      <AgentIcon agent={id} size={19} />
      <strong>{agent.name}</strong>
      <small aria-live="polite">
        {#if pending[id]}
          <LoaderCircle class="spin" size={13} />
          {pending[id] === 'login' ? 'Finish in browser' : pending[id] === 'check' ? 'Checking…' : 'Cancelling…'}
        {:else if state}
          {id === 'claude' && state === 'setup' ? 'Chat setup needed' : labels[state]}
        {:else if launchers[id]}
          {launchers[id] === 'installed' ? 'Installed CLI' : 'Bundled CLI'}
        {:else}
          Unavailable
        {/if}
      </small>
    </div>
    {#if !launchers[id]}
      <p>{id === 'antigravity' ? 'Install the Antigravity CLI (agy) on PATH.' :
        'Check Node.js, the ACP adapter and your ' + (id === 'codex' ? 'CODEX_PATH' : 'CLAUDE_CODE_EXECUTABLE') + ' setting.'} Restart Nimbus after changes.</p>
    {:else if id === 'claude'}
      <p>ACP chat uses a Console API key or cloud provider with separate billing.</p>
    {:else if id === 'antigravity'}
      <p>Use your Google account for Gemini through <code>agy acp</code>.</p>
    {:else}
      <p>Use your local Codex login. API keys incur separate charges.</p>
    {/if}
    <code>{agent.command}</code>
    <div class="controls">
      {#if pending[id]}
        <button onclick={() => cancel(id)}>Cancel</button>
      {:else if launchers[id]}
        <button onclick={() => account(id, 'check')}>Check account</button>
        {#if id !== 'claude' && state !== 'signed-in' && state !== 'not-required'}
          <button onclick={() => account(id, 'login')}>Sign in with {id === 'codex' ? 'ChatGPT' : 'Google'}</button>
        {/if}
      {/if}
      <button class="guide" aria-label="{agent.name} setup guide"
        onclick={() => window.nimbus.agentDocs(id).catch(() => docsError = true)}>
        Setup guide <ArrowUpRight size={14} />
      </button>
    </div>
    {#if state === 'failed' || state === 'unknown'}
      <p role="alert">Check your CLI version and sign in from a terminal, then check again.</p>
    {/if}
    {#if id === 'claude'}
      <div class="terminal">
        {#if onterminal}
          <p>Use your subscription in Claude Code. Check billing with <code>/status</code>.</p>
          <button onclick={onterminal}><Terminal size={14} />Open terminal</button>
        {:else}
          <p>Install Claude Code on PATH and restart Nimbus to use your subscription in a terminal.</p>
          <button onclick={() => window.nimbus.agentDocs('claude-terminal').catch(() => docsError = true)}>
            Install guide <ArrowUpRight size={14} />
          </button>
        {/if}
      </div>
    {/if}
  </section>
{/each}
{#if docsError}<p role="alert">Couldn’t open the browser. See docs/agents.md for setup links.</p>{/if}

<style>
  section { border-top: 1px solid var(--edge); padding-top: 13px; margin-top: 15px; }
  .heading, .controls, small { display: flex; align-items: center; gap: 8px; }
  .heading { margin-bottom: 5px; }
  strong { font-weight: 550; }
  small, .guide { margin-left: auto; }
  small, p { color: var(--muted); font-size: 13px; line-height: 1.5; }
  code { font-size: 12px; user-select: text; }
  section > code { display: block; margin-top: 4px; }
  .controls { margin-top: 9px; flex-wrap: wrap; }
  .terminal { margin-top: 12px; display: flex; gap: 12px; align-items: center; }
  .terminal button { color: var(--accent); flex: none; gap: 6px; }
  button { font-size: 13px; border: 1px solid var(--edge); border-radius: 7px; padding: 6px 10px; }
  button:hover { background: var(--selected); }
  .guide { color: var(--accent); border: 0; gap: 2px; }
  [role="alert"] { margin-top: 6px; color: #ffb8a5; }
</style>
