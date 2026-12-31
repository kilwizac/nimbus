<script lang="ts">
  import type { Snippet } from 'svelte'
  import { X } from '@lucide/svelte'

  let { title, onclose, children }: {
    title: string
    onclose: () => void
    children: Snippet
  } = $props()

  function openDialog(dialog: HTMLDialogElement) {
    const opener = document.activeElement
    dialog.showModal()
    dialog.querySelector<HTMLElement>('input[type="search"], [role="tab"][aria-selected="true"]')?.focus()
    // Removing an open dialog drops focus. Return it to the control that opened the dialog.
    return () => {
      if (opener instanceof HTMLElement) opener.focus()
    }
  }
</script>

<!-- The close event waits for the next frame, and shortcuts are ignored until then.
  Cancel fires right away. Skip the late close event once the dialog is gone. -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog {@attach openDialog} oncancel={onclose} onclose={event => event.currentTarget.isConnected && onclose()}
  onkeydown={event => event.stopPropagation()} closedby="any" aria-label={title}>
  <header>
    <h2>{title}</h2>
    <button class="icon" aria-label="Close" onclick={onclose}><X size={17} /></button>
  </header>
  {@render children()}
</dialog>

<style>
  dialog {
    /* Anchored at the top so the header stays put while the content grows or shrinks. */
    --top: clamp(5vh, 50vh - 330px, 18vh);
    margin: var(--top) auto auto;
    color: var(--text);
    background: var(--panel);
    border: 1px solid var(--edge);
    border-radius: var(--radius-xl);
    padding: 19px 14px 22px;
    /* Reserve the scrollbar's space so a longer list doesn't narrow the content. */
    scrollbar-gutter: stable both-edges;
    width: min(var(--dialog-width, 460px), 90vw);
    max-height: calc(95vh - var(--top));
    scrollbar-width: thin;
    transition: opacity var(--normal) var(--ease-out);
    box-shadow: var(--shadow-dialog);
  }
  @starting-style { dialog { opacity: 0; } }
  dialog::backdrop { background: #03030898; backdrop-filter: blur(3px); }
  header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 18px; }
  h2 { font-size: var(--text-heading); font-weight: 610; letter-spacing: -.02em; }
</style>
