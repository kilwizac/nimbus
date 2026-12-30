<script lang="ts">
  import { onMount } from 'svelte'
  import type { Connection, Connections } from '../../shared/bridge'
  import { errorText } from './workspace'

  const api = window.nimbus
  let connections = $state.raw<Connections>()
  let connecting = $state<Connection['tracker']>()
  let problem = $state<{ tracker?: Connection['tracker']; text: string }>()
  let linear = $state('')
  let jira = $state({ site: '', email: '', token: '' })

  onMount(() => {
    api.connections().then(next => connections = next, e => problem = { text: errorText(e) })
  })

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
    problem = undefined
    try { connections = await api.disconnect(tracker) }
    catch (e) { problem = { tracker, text: errorText(e) } }
  }

  const open = (url: string) => api.openPage(url).catch(e => problem = { text: errorText(e) })
</script>

{#snippet issue(tracker?: Connection['tracker'])}
  {#if problem && problem.tracker === tracker}<p class="problem" role="alert">{problem.text}</p>{/if}
{/snippet}

<p class="about">Start a task from an issue on the home screen. Nimbus only reads issues. It never changes them.</p>
{@render issue()}

<div class="groups">
  <div class="group">
    <div class="service">
      <div>
        <h4>GitHub</h4>
        <p>{!connections ? 'Checking…' : connections.github.state === 'ready' ? `Signed in as ${connections.github.name} through the GitHub CLI.`
          : connections.github.state === 'no-cli' ? 'Install the GitHub CLI to use GitHub issues, pull requests and checks.'
          : 'Run “gh auth login” in a terminal to use GitHub issues, pull requests and checks.'}</p>
      </div>
      {#if connections?.github.state === 'no-cli'}<button onclick={() => open('https://cli.github.com')}>Get it</button>{/if}
    </div>
  </div>

  <div class="group">
    <div class="service">
      <div>
        <h4>Linear</h4>
        <p>{connections?.linear ? `Connected as ${connections.linear.name}.` : 'Connect with a personal API key. Read access is enough.'}</p>
      </div>
      {#if connections?.linear}<button aria-label="Disconnect Linear" onclick={() => disconnect('linear')}>Disconnect</button>
      {:else}<button onclick={() => open('https://linear.app/settings/account/security')}>Create a key</button>{/if}
    </div>
    {#if connections && !connections.linear}
      <form onsubmit={event => connect(event, { tracker: 'linear', token: linear })}>
        <input type="password" autocomplete="off" aria-label="Linear API key" placeholder="API key" bind:value={linear} />
        <button class="connect" disabled={!linear.trim() || !!connecting}>{connecting === 'linear' ? 'Connecting…' : 'Connect'}</button>
        {@render issue('linear')}
      </form>
    {/if}
  </div>

  <div class="group">
    <div class="service">
      <div>
        <h4>Jira</h4>
        <p>{connections?.jira ? `Connected to ${connections.jira.site} as ${connections.jira.name}.` : 'Connect to Jira Cloud with an API token from your Atlassian account.'}</p>
      </div>
      {#if connections?.jira}<button aria-label="Disconnect Jira" onclick={() => disconnect('jira')}>Disconnect</button>
      {:else}<button onclick={() => open('https://id.atlassian.com/manage-profile/security/api-tokens')}>Create a token</button>{/if}
    </div>
    {#if connections && !connections.jira}
      <form onsubmit={event => connect(event, { tracker: 'jira', ...jira })}>
        <input aria-label="Jira address" placeholder="example.atlassian.net" spellcheck="false" bind:value={jira.site} />
        <input type="email" aria-label="Atlassian email" placeholder="Email" bind:value={jira.email} />
        <input type="password" autocomplete="off" aria-label="Jira API token" placeholder="API token" bind:value={jira.token} />
        <button class="connect" disabled={!jira.site.trim() || !jira.email.trim() || !jira.token.trim() || !!connecting}>{connecting === 'jira' ? 'Connecting…' : 'Connect'}</button>
        {@render issue('jira')}
      </form>
    {/if}
  </div>
</div>

<p class="about">Linear and Jira keys are encrypted for your account on this computer. Issues you start from go to the agent’s provider with your message.</p>

<style>
  .about { margin-bottom: 14px; }
  p { color: var(--muted); font-size: 13px; line-height: 1.5; }
  .groups { display: grid; gap: 12px; }
  .groups + .about { margin: 14px 0 0; }
  .service { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 12px 14px; }
  h4 { margin: 0; font-size: 14px; font-weight: 450; }
  button { flex: none; font-size: 13px; font-weight: 500; color: var(--accent); }
  button:hover:enabled { text-decoration: underline; }
  button:disabled { opacity: .45; cursor: default; }
  form { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px 14px; }
  input { flex: 1 1 180px; min-width: 0; padding: 7px 11px; font-size: 13px; background: #2c3037; border: 1px solid #3d4149; border-radius: 8px; }
  .connect { padding: 0 6px; }
  .problem { flex: 1 0 100%; color: #ffc097; overflow-wrap: anywhere; }
</style>
