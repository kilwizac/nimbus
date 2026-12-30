<script lang="ts">
  import { Plus, X } from '@lucide/svelte'
  import { parseTags, type Thread } from './workspace'

  let { thread, known }: { thread: Thread; known: string[] } = $props()

  let value = $state('')
  let tags = $derived(thread.tags ?? [])
  let suggestions = $derived(known.filter(tag => !tags.includes(tag) && tag.toLowerCase().includes(value.trim().toLowerCase())))

  function add(text: string) {
    // Reuse the spelling of a tag that already exists.
    const added = parseTags(text).map(tag => known.find(other => other.toLowerCase() === tag.toLowerCase()) ?? tag)
    if (added.length) thread.tags = parseTags([...tags, ...added].join(','))
    value = ''
  }

  function remove(tag: string) {
    const rest = tags.filter(item => item !== tag)
    thread.tags = rest.length ? rest : undefined
  }
</script>

<!-- Closing the dialog keeps a tag that was typed but not entered. -->
<form onsubmit={event => { event.preventDefault(); add(value) }}>
  <input type="search" aria-label="Add a tag" placeholder="Add a tag…" maxlength="60" bind:value
    onblur={event => { if (!(event.relatedTarget instanceof HTMLElement && event.relatedTarget.closest('.suggestions'))) add(value) }} />
</form>
{#if tags.length}
  <ul aria-label="Tags">
    {#each tags as tag (tag)}
      <li>{tag}<button aria-label={'Remove ' + tag} onclick={() => remove(tag)}><X size={13} /></button></li>
    {/each}
  </ul>
{:else}
  <p class="ui-empty">Tags help you find this thread later. Search for one with # in Threads.</p>
{/if}
{#if suggestions.length}
  <div class="suggestions" role="group" aria-label="Your other tags">
    {#each suggestions as tag (tag)}<button onclick={() => add(tag)}><Plus size={14} />{tag}</button>{/each}
  </div>
{/if}

<style>
  input { width: 100%; background: var(--surface); border: 1px solid var(--edge); border-radius: var(--radius-md); padding: 9px var(--space-3); }
  input::placeholder { color: var(--muted); }
  ul, .suggestions { display: flex; flex-wrap: wrap; gap: var(--space-2); margin: var(--space-4) 0 0; padding: 0; list-style: none; }
  li, .suggestions button {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 2px 5px 2px 10px;
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
    line-height: 20px;
    color: var(--accent);
    background: var(--accent-soft);
    border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent);
    border-radius: 999px;
  }
  li button { padding: 5px; border-radius: 50%; }
  li button:hover { background: var(--pressed); color: var(--text); }
  .suggestions { padding-top: var(--space-4); border-top: 1px solid var(--line); }
  .suggestions button { padding-inline: 10px; color: var(--muted); background: var(--surface); border-color: var(--edge); }
  .suggestions button:hover { color: var(--text); border-color: var(--edge-strong); }
</style>
