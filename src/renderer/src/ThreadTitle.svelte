<script lang="ts">
  import { tick } from 'svelte'
  import { Pencil } from '@lucide/svelte'

  let { title, onrename }: { title: string; onrename: (title: string) => void } = $props()

  let editing = $state(false)
  let value = $state('')
  let input = $state<HTMLInputElement>()
  let rename = $state<HTMLButtonElement>()
  let opener: Element | null

  export async function edit() {
    opener = document.activeElement
    value = title
    editing = true
    await tick()
    input?.select()
  }

  async function finish(save: boolean, restoreFocus = false) {
    if (!editing) return
    editing = false
    const next = value.replace(/\s+/g, ' ').trim()
    if (save && next && next !== title) onrename(next)
    if (restoreFocus) {
      await tick()
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
      if (document.activeElement === document.body) rename?.focus()
    }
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
        void finish(event.key === 'Enter', true)
      }
    }} />
{:else}
  <!-- Rename is also in the session menu and on F2. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <span class="truncate title" {title} ondblclick={edit}>{title}</span>
  <button bind:this={rename} class="icon" aria-label="Rename session" aria-keyshortcuts="F2"
    title="Rename session (F2)" onclick={edit}><Pencil size={15} /></button>
{/if}

<style>
  .title, input { font-size: 15px; font-weight: 580; letter-spacing: -.015em; }
  .title { cursor: text; }
  .icon { opacity: 0; transition: opacity var(--fast); }
  .title:hover + .icon, .icon:is(:hover, :focus-visible) { opacity: 1; }
  input {
    flex: 1;
    min-width: 0;
    max-width: 90ch;
    padding: 5px 7px;
    background: var(--surface);
    border: 1px solid var(--edge);
    border-radius: var(--radius-md);
    user-select: text;
  }
</style>
