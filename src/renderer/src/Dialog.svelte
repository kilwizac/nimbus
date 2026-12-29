<script lang="ts">
  import type { Snippet } from 'svelte'
  import { X } from '@lucide/svelte'

  let { title, onclose, children }: {
    title: string
    onclose: () => void
    children: Snippet
  } = $props()

  function openDialog(dialog: HTMLDialogElement) {
    dialog.showModal()
    dialog.querySelector('input')?.focus()
  }
</script>

<dialog {@attach openDialog} {onclose} closedby="any" aria-label={title}>
  <header>
    <h2>{title}</h2>
    <button class="icon" aria-label="Close" onclick={onclose}><X size={17} /></button>
  </header>
  {@render children()}
</dialog>

<style>
  dialog {
    margin: auto;
    color: var(--text);
    background: #1b1d22;
    border: 1px solid var(--edge);
    border-radius: 16px;
    padding: 19px 22px 22px;
    width: min(var(--dialog-width, 460px), 90vw);
    max-height: var(--dialog-height, 80vh);
    scrollbar-width: thin;
    box-shadow: 0 24px 96px #0009;
  }
  dialog::backdrop { background: #03030898; backdrop-filter: blur(3px); }
  header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 18px; }
  h2 { font-size: 17px; font-weight: 580; letter-spacing: -0.3px; }
</style>
