<script lang="ts">
  import { onMount } from 'svelte'
  import { ArrowUpRight, CircleAlert, CircleCheck, LoaderCircle, LockKeyhole } from '@lucide/svelte'
  import type { Connection, Connections } from '../../shared/bridge'
  import { errorText } from './workspace'

  const api = window.nimbus
  let connections = $state.raw<Connections>()
  let connecting = $state<Connection['tracker']>()
  let problem = $state<{ tracker?: Connection['tracker']; text: string }>()
  let linear = $state('')
  let jira = $state({ site: '', email: '', token: '' })

  function check() {
    problem = undefined
    api.connections().then(next => connections = next, e => problem = { text: errorText(e) })
  }

  onMount(check)

  async function connect(event: SubmitEvent, connection: Connection) {
    event.preventDefault()
    if (connecting) return
    connecting = connection.tracker
    problem = undefined
    try {
      connections = await api.connect($state.snapshot(connection))
      linear = ''
      jira = { site: '', email: '', token: '' }
    } catch (e) {
      problem = { tracker: connection.tracker, text: errorText(e) }
    } finally {
      connecting = undefined
    }
  }

  async function disconnect(tracker: Connection['tracker']) {
    if (connecting) return
    connecting = tracker
    problem = undefined
    try { connections = await api.disconnect(tracker) }
    catch (e) { problem = { tracker, text: errorText(e) } }
    finally { connecting = undefined }
  }

  const open = (url: string) => api.openPage(url).catch(e => problem = { text: errorText(e) })
</script>

{#snippet issue(tracker?: Connection['tracker'])}
  {#if problem && problem.tracker === tracker}
    <p class="problem" role="alert"><CircleAlert size={16} />{problem.text}</p>
  {/if}
{/snippet}

{#snippet connected()}
  <span class="ui-badge" data-tone="success"><CircleCheck size={13} />Connected</span>
{/snippet}

<p class="about">Start from an issue on the home screen. Nimbus never edits your issues.</p>
{@render issue()}
{#if !connections}
  {#if problem}
    <button class="ui-button" onclick={check}>Try again</button>
  {:else}
    <p class="ui-empty" role="status"><LoaderCircle class="spin" size={16} />Checking connections…</p>
  {/if}
{:else}
  <div class="groups">
    <div class="group">
      <div class="service">
        <div>
          <div class="name">
            <h4>GitHub</h4>
            {#if connections.github.state === 'ready'}{@render connected()}
            {:else if connections.github.state === 'signed-out'}<span class="ui-badge" data-tone="warning">Signed out</span>{/if}
          </div>
          <p>{connections.github.state === 'ready' ? `Signed in as ${connections.github.name} through the GitHub CLI.`
            : connections.github.state === 'no-cli' ? 'Install the GitHub CLI to use GitHub issues, pull requests and checks.'
            : 'Run “gh auth login” in a terminal to use GitHub issues, pull requests and checks.'}</p>
        </div>
        {#if connections.github.state === 'no-cli'}<button onclick={() => open('https://cli.github.com')}>Get it<ArrowUpRight size={14} /></button>{/if}
      </div>
    </div>

    <div class="group">
      <div class="service">
        <div>
          <div class="name"><h4>Linear</h4>{#if connections.linear}{@render connected()}{/if}</div>
          <p>{connections.linear ? `Connected as ${connections.linear.name}.` : 'Connect with a personal API key. Read access is enough.'}</p>
        </div>
        {#if connections.linear}<button disabled={!!connecting} aria-label="Disconnect Linear" onclick={() => disconnect('linear')}>Disconnect</button>
        {:else}<button onclick={() => open('https://linear.app/settings/account/security')}>Create a key<ArrowUpRight size={14} /></button>{/if}
      </div>
      {#if !connections.linear}
        <form onsubmit={event => connect(event, { tracker: 'linear', token: linear })}>
          <input type="password" autocomplete="off" aria-label="Linear API key" placeholder="API key" bind:value={linear} />
          <button class="ui-button primary" disabled={!linear.trim() || !!connecting}>{connecting === 'linear' ? 'Connecting…' : 'Connect'}</button>
        </form>
      {/if}
      {@render issue('linear')}
    </div>

    <div class="group">
      <div class="service">
        <div>
          <div class="name"><h4>Jira</h4>{#if connections.jira}{@render connected()}{/if}</div>
          <p>{connections.jira ? `Connected to ${connections.jira.site} as ${connections.jira.name}.` : 'Use an Atlassian API token for Jira Cloud.'}</p>
        </div>
        {#if connections.jira}<button disabled={!!connecting} aria-label="Disconnect Jira" onclick={() => disconnect('jira')}>Disconnect</button>
        {:else}<button onclick={() => open('https://id.atlassian.com/manage-profile/security/api-tokens')}>Create a token<ArrowUpRight size={14} /></button>{/if}
      </div>
      {#if !connections.jira}
        <form onsubmit={event => connect(event, { tracker: 'jira', ...jira })}>
          <input aria-label="Jira address" placeholder="example.atlassian.net" spellcheck="false" bind:value={jira.site} />
          <input type="email" aria-label="Atlassian email" placeholder="Email" bind:value={jira.email} />
          <input type="password" autocomplete="off" aria-label="Jira API token" placeholder="API token" bind:value={jira.token} />
          <button class="ui-button primary" disabled={!jira.site.trim() || !jira.email.trim() || !jira.token.trim() || !!connecting}>{connecting === 'jira' ? 'Connecting…' : 'Connect'}</button>
        </form>
      {/if}
      {@render issue('jira')}
    </div>
  </div>

  <p class="privacy"><LockKeyhole size={15} />Linear and Jira keys are encrypted for your account on this computer. Issues you start from go to the agent’s provider with your message.</p>
{/if}

<style>
  .about { margin-bottom: 14px; }
  p { color: var(--muted); font-size: var(--text-sm); line-height: 1.5; overflow-wrap: anywhere; }
  .groups { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--space-3); }
  .privacy, .problem, .ui-empty { display: flex; gap: var(--space-2); }
  .ui-empty { align-items: center; justify-content: center; }
  .privacy { margin-top: 14px; }
  .privacy > :global(svg), .problem > :global(svg) { margin-top: 2px; }
  .service { display: flex; align-items: center; justify-content: space-between; gap: var(--space-4); padding: var(--space-3) var(--space-4); }
  .name { display: flex; align-items: center; gap: var(--space-2); margin-bottom: 2px; }
  h4 { margin: 0; font-size: var(--text-body); font-weight: 590; }
  .ui-badge { flex: none; }
  .service button { flex: none; gap: var(--space-1); min-height: 30px; font-size: var(--text-sm); font-weight: 500; color: var(--accent); }
  .service button:hover:enabled { text-decoration: underline; }
  .service button[aria-label] { color: var(--muted); }
  .service button[aria-label]:hover:enabled { color: var(--danger); }
  form { display: flex; flex-wrap: wrap; gap: var(--space-2); padding: var(--space-3) var(--space-4); }
  input { flex: 1 1 160px; min-width: 0; padding: 7px 11px; font-size: var(--text-sm); background: var(--panel); border: 1px solid var(--edge); border-radius: var(--radius-md); }
  input::placeholder { color: var(--muted); }
  .problem { margin-bottom: var(--space-3); color: var(--danger); }
  .group .problem { margin: 0; padding: 10px var(--space-4); }
</style>
