<script lang="ts">
  import { untrack } from 'svelte'
  import { preferences } from './preferences.svelte'

  let { label, text = '', placeholder = 'What should change here?', action, onsave, oncancel }: {
    label: string
    text?: string
    placeholder?: string
    action: string
    onsave: (text: string) => void
    oncancel: () => void
  } = $props()

  let value = $state(untrack(() => text))

  function save() {
    if (value.trim()) onsave(value.trim())
  }

  function key(event: KeyboardEvent) {
    // Esc would stop the agent, and Enter would do nothing.
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key === 'Escape') oncancel()
    else if (event.key === 'Enter' && !event.shiftKey && (!preferences.modifiedEnter || event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      save()
    }
  }

  function focus(node: HTMLTextAreaElement) {
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
    // Focus only brings the text into view, not the buttons below it.
    node.parentElement?.scrollIntoView({ block: 'nearest' })
  }
</script>

<div class="note">
  <textarea aria-label={label} maxlength="5000" rows="2" {placeholder} bind:value onkeydown={key} {@attach focus}></textarea>
  <div class="actions">
    <button type="button" class="cancel" onclick={oncancel}>Cancel</button>
    <button type="button" class="ui-button primary" disabled={!value.trim()} onclick={save}>{action}</button>
  </div>
</div>

<style>
  .note { max-width: 640px; margin: 8px 12px; padding: 10px 12px; background: var(--surface); border: 1px solid var(--edge); border-radius: var(--radius-md); }
  .note:focus-within { border-color: var(--focus); box-shadow: 0 0 0 2px var(--accent-soft); }
  textarea {
    display: block;
    width: 100%;
    min-height: 40px;
    max-height: 30dvh;
    field-sizing: content;
    padding: 0;
    font: var(--text-body)/1.5 var(--font-ui);
    color: inherit;
    background: none;
    border: 0;
    outline: none;
    resize: none;
  }
  textarea::placeholder { color: var(--muted); }
  .actions { display: flex; justify-content: flex-end; gap: var(--space-2); margin-top: var(--space-2); }
  .cancel { padding: 0 9px; border-radius: var(--radius-sm); font-size: var(--text-sm); color: var(--muted); }
  .cancel:hover { color: var(--text); background: var(--hover); }
</style>
