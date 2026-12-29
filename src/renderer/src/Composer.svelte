<script lang="ts">
  import { ArrowRight, Paperclip, Square } from '@lucide/svelte'
  import { agentIds, type AgentId, type Project } from '../../shared/bridge'
  import { agents, errorText, type Thread } from './workspace'
  import AgentIcon from './AgentIcon.svelte'
  import blueHour from './blue-hour.png'

  let {
    thread, project, available, agent = $bindable(), value = $bindable(),
    modifiedEnter, onproject, onsend, oncancel, onnew
  }: {
    thread?: Thread
    project?: Project
    available: Record<AgentId, boolean>
    agent: AgentId
    value: string
    modifiedEnter: boolean
    onproject: () => void
    onsend: () => void
    oncancel: () => void
    onnew: () => void
  } = $props()

  let input = $state<HTMLTextAreaElement>()
  let error = $state('')
  let canSend = $derived(!thread?.busy && !!value.trim() && available[agent])

  export function focus() { input?.focus() }

  function handleKey(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.isComposing || event.shiftKey) return
    if (modifiedEnter && !event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    if (canSend) onsend()
  }

  async function referenceFiles() {
    if (!project) return onproject()
    error = ''
    try {
      const paths = await window.nimbus.pickFiles(project.path)
      if (paths.length) {
        const references = paths.map(path => '@"' + path + '"').join(' ')
        value = (value ? value.trimEnd() + ' ' : '') + references + ' '
        focus()
      }
    } catch (e) {
      error = errorText(e)
    }
  }
</script>

<section class={{ welcome: !thread }} aria-label="Prompt">
  {#if !thread}
    <img src={blueHour} class="sky" width="792" height="250" alt="" draggable="false" />
    <h1>What shall we build?</h1>
  {/if}

  {#if thread?.closed}
    <div class="closed">Session ended <button onclick={onnew}>New session</button></div>
  {:else}
    <div class="composer">
      <textarea
        bind:this={input}
        bind:value
        onkeydown={handleKey}
        rows="2"
        maxlength="100000"
        placeholder={thread ? 'Send a follow-up…' : 'Describe a task…'}
        aria-label="Message"
        spellcheck="false"
      ></textarea>
      <div class="toolbar">
        <button class="icon" aria-label="Reference project files" title="Reference project files" onclick={referenceFiles}>
          <Paperclip size={18} />
        </button>
        {#if thread}
          <div class="context"><AgentIcon agent={thread.agent} />{agents[thread.agent].name}</div>
        {/if}
        {#if thread?.busy}
          <button class="send" title="Stop" aria-label="Stop" onclick={oncancel}>
            <Square size={14} fill="currentColor" />
          </button>
        {:else}
          <button class="send" title="Send" aria-label="Send" disabled={!canSend} onclick={onsend}>
            <ArrowRight size={20} />
          </button>
        {/if}
      </div>
    </div>

    {#if !thread}
      <div class="agents" role="group" aria-label="Choose an agent">
        {#each agentIds as id (id)}
          <button aria-pressed={agent === id} onclick={() => { agent = id; focus() }}>
            <AgentIcon agent={id} />
            {agents[id].name}
          </button>
        {/each}
      </div>
    {/if}
    {#if !available[agent]}
      <p class="error" role="status">{agents[agent].name} is unavailable. Check Agents for setup instructions.</p>
    {:else if error}
      <p class="error" role="alert">{error}</p>
    {/if}
  {/if}
</section>

<style>
  section { flex: none; width: var(--content); margin: 0 auto 34px; }
  .welcome {
    width: 100%;
    max-height: 100%;
    margin: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    padding-block: max(0px, 50dvh - 412px) 24px;
  }
  .sky {
    flex-shrink: 1;
    width: min(792px, 100% - 40px);
    height: auto;
    min-height: 84px;
    max-height: clamp(160px, 100dvh - 425px, 250px);
    object-fit: contain;
  }
  h1 {
    flex: none;
    font: 400 41px/51px 'Newsreader Variable', Georgia, serif;
    letter-spacing: -.032em;
    color: #f0efed;
    margin: 18px 0 30px;
    text-align: center;
  }
  .composer {
    padding: 18px 16px 14px 20px;
    background: var(--surface);
    border: 1px solid var(--edge);
    border-radius: 22px;
    box-shadow: 0 2px 5px #00000029;
    transition: border-color 150ms;
  }
  .welcome .composer { flex: none; width: var(--content); }
  .composer:focus-within { border-color: #798bb6; }
  textarea {
    display: block;
    resize: none;
    width: 100%;
    field-sizing: content;
    min-height: 38px;
    max-height: min(26dvh, 220px);
    padding: 0;
    background: none;
    border: none;
    outline: none;
    font: inherit;
    font-size: 16px;
    letter-spacing: -.01em;
    line-height: 24px;
    color: var(--text);
  }
  .welcome textarea { min-height: 58px; }
  textarea::placeholder { color: var(--muted); }
  .toolbar, .context, .closed, .agents { display: flex; align-items: center; }
  .toolbar { margin-top: 8px; gap: 16px; }
  .toolbar .icon { color: #cdd2d9; margin-left: -4px; }
  .context { gap: 8px; border-left: 1px solid var(--edge); padding-left: 16px; font-size: 13px; }
  .send {
    margin-left: auto;
    border-radius: 50%;
    width: 36px;
    height: 36px;
    justify-content: center;
    background: #ebedef;
    color: #17191c;
  }
  .send :global(svg) { stroke-width: 2.1; }
  .send:hover:enabled { background: var(--accent); }
  .send:disabled { cursor: default; }
  .agents { flex: none; margin-top: 26px; gap: 12px; justify-content: center; flex-wrap: wrap; }
  .agents button {
    border-radius: 20px;
    height: 38px;
    padding-inline: 17.5px;
    gap: 9px;
    color: #ced2d8;
    letter-spacing: -.01em;
  }
  .agents button:hover { background: var(--hover); color: var(--text); }
  .agents [aria-pressed="true"] {
    font-weight: 500;
    background: var(--selected);
    color: var(--text);
    border: 1px solid var(--edge);
  }
  .error { font-size: 13px; color: #ffb8a5; padding-top: 12px; }
  .closed { gap: 12px; justify-content: center; color: var(--muted); }
  .closed button { color: var(--accent); }
  @media (max-height: 720px) {
    h1 { font-size: 36px; line-height: 44px; margin: 10px 0 18px; }
    .agents { margin-top: 16px; }
    section { margin-bottom: 18px; }
  }
</style>
