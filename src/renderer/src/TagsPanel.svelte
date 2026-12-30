<script lang="ts">
  import { X } from '@lucide/svelte'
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
  <p>Tags help you find this thread later. Search for one with # in Threads.</p>
{/if}
{#if suggestions.length}
  <div class="suggestions" role="group" aria-label="Your other tags">
    {#each suggestions as tag (tag)}<button onclick={() => add(tag)}>{tag}</button>{/each}
  </div>
{/if}

<style>
  input { width: 100%; background: var(--surface); border: 1px solid var(--edge); border-radius: 7px; padding: 8px 10px; }
  input::placeholder { color: var(--muted); }
  ul { display: flex; flex-wrap: wrap; gap: 6px; margin: 14px 0 0; padding: 0; list-style: none; }
  li, .suggestions button {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 2px 5px 2px 10px;
    font-size: 12.5px;
    line-height: 20px;
    color: #c7d6ff;
    background: #293653;
    border: 1px solid #4a5c87;
    border-radius: 999px;
  }
  li button { padding: 3px; border-radius: 50%; }
  li button:hover { background: #ffffff1f; }
  p { margin-top: 14px; color: var(--muted); font-size: 13px; line-height: 1.6; }
  .suggestions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--line); }
  .suggestions button { padding-inline: 10px; color: var(--muted); background: var(--surface); border-color: var(--edge); }
  .suggestions button:hover { color: var(--text); }
</style>
