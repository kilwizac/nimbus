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
    <button type="button" onclick={oncancel}>Cancel</button>
    <button type="button" class="primary" disabled={!value.trim()} onclick={save}>{action}</button>
  </div>
</div>

<style>
  .note { max-width: 640px; margin: 6px 12px 8px; padding: 9px 12px 7px; background: #1f222a; border: 1px solid var(--accent); border-radius: 10px; }
  textarea {
    display: block;
    width: 100%;
    min-height: 40px;
    max-height: 30dvh;
    field-sizing: content;
    padding: 0;
    font: 13px/1.5 'Geist Variable', 'Segoe UI', system-ui, sans-serif;
    color: inherit;
    background: none;
    border: 0;
    outline: none;
    resize: none;
  }
  .actions { display: flex; justify-content: flex-end; gap: 4px; margin-top: 4px; }
  button { height: 24px; padding: 0 8px; border-radius: 6px; font-size: 12px; color: var(--muted); }
  button:hover { color: var(--text); background: #ffffff12; }
  .primary { color: #162138; background: #b7caff; font-weight: 500; }
  .primary:hover:enabled { color: #162138; background: #cbd9ff; }
  .primary:disabled { opacity: .45; cursor: default; }
</style>
