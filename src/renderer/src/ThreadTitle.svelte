<script lang="ts">
  import { tick } from 'svelte'

  let { title, onrename }: { title: string; onrename: (title: string) => void } = $props()

  let editing = $state(false)
  let value = $state('')
  let input = $state<HTMLInputElement>()

  export async function edit() {
    value = title
    editing = true
    await tick()
    input?.select()
  }

  function finish(save: boolean) {
    if (!editing) return
    editing = false
    const next = value.replace(/\s+/g, ' ').trim()
    if (save && next && next !== title) onrename(next)
  }
</script>

{#if editing}
  <input bind:this={input} bind:value aria-label="Session name" maxlength="120" spellcheck="false"
    onblur={() => finish(true)}
    onkeydown={event => {
      if (event.isComposing) return
      // Esc would also stop the agent.
      event.stopPropagation()
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault()
        finish(event.key === 'Enter')
      }
    }} />
{:else}
  <!-- Rename is also in the session menu and on F2. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <span class="truncate title" title={title} ondblclick={edit}>{title}</span>
{/if}

<style>
  .title { font-weight: 500; padding-left: 8px; margin-right: auto; }
  input {
    flex: 1;
    min-width: 0;
    max-width: 520px;
    margin-right: auto;
    padding: 5px 7px;
    font-weight: 500;
    background: var(--surface);
    border: 1px solid var(--edge);
    border-radius: 7px;
    user-select: text;
  }
</style>
