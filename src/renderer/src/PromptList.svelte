<script lang="ts">
  import { tick } from 'svelte'
  import { Copy, Pencil, Plus, Trash2 } from '@lucide/svelte'
  import { deletePrompt, promptName, saved, savePrompt, type SavedPrompt } from './prompts.svelte'

  let editing = $state<SavedPrompt>()
  let error = $state('')
  let nameInput = $state<HTMLInputElement>()
  let opener: HTMLElement | null

  function edit(prompt?: SavedPrompt) {
    error = ''
    opener = document.activeElement as HTMLElement | null
    editing = prompt ? { ...prompt } : { id: crypto.randomUUID(), name: '', text: '' }
    tick().then(() => nameInput?.select())
  }

  function duplicate(prompt: SavedPrompt) {
    const names = new Set(saved.prompts.map(item => item.name))
    let name = ''
    for (let i = 1; !name || names.has(name); i++) {
      const suffix = i === 1 ? '-copy' : `-copy-${i}`
      name = prompt.name.slice(0, 60 - suffix.length).replace(/[\uD800-\uDBFF-]$/, '') + suffix
    }
    edit({ id: crypto.randomUUID(), name, text: prompt.text })
  }

  function closeEditor() {
    editing = undefined
    tick().then(() => opener?.focus())
  }

  function save(event: SubmitEvent) {
    event.preventDefault()
    if (!editing) return
    const prompt = { id: editing.id, name: promptName(editing.name), text: editing.text.trim() }
    if (!prompt.name || !prompt.text) error = 'Add a name and a message.'
    else if (saved.prompts.some(item => item.name === prompt.name && item.id !== prompt.id)) error = `You already have a prompt named /${prompt.name}.`
    else {
      savePrompt(prompt)
      closeEditor()
    }
  }
</script>

<p class="help">Type <kbd class="keycap">/</kbd> and a prompt’s name in the message box to use it. Put blanks in double braces, like <code>{'{{file}}'}</code>. Press <kbd class="keycap">Tab</kbd> to move between them.</p>
<div hidden={!!editing}>
  <button class="ui-button add" onclick={() => edit()}><Plus size={15} />New prompt</button>
  {#if saved.prompts.length}
    <div class="group">
      {#each saved.prompts as prompt (prompt.id)}
        <div class="row">
          <span class="about">
            <strong class="truncate" title={'/' + prompt.name}>/{prompt.name}</strong>
            <small class="truncate">{prompt.text}</small>
          </span>
          <button class="icon" aria-label={'Edit ' + prompt.name} title="Edit" onclick={() => edit(prompt)}><Pencil size={16} /></button>
          <button class="icon" aria-label={'Duplicate ' + prompt.name} title="Duplicate" onclick={() => duplicate(prompt)}><Copy size={16} /></button>
          <button class="icon delete" aria-label={'Delete ' + prompt.name} title="Delete" onclick={() => deletePrompt(prompt.id)}><Trash2 size={16} /></button>
        </div>
      {/each}
    </div>
  {/if}
</div>
{#if editing}
  <form onsubmit={save}>
    <div class="name">
      <label for="prompt-name">Name</label>
      {#if promptName(editing.name)}<code class="truncate">/{promptName(editing.name)}</code>{/if}
    </div>
    <input id="prompt-name" bind:this={nameInput} bind:value={editing.name} maxlength="60" placeholder="review-file" spellcheck="false" />
    <label>Message<textarea bind:value={editing.text} maxlength="100000" rows="5" placeholder={'Review {{file}} for bugs and missing tests.'}></textarea></label>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="actions">
      <button type="button" class="ui-button" onclick={closeEditor}>Cancel</button>
      <button type="submit" class="ui-button primary">Save prompt</button>
    </div>
  </form>
{/if}

<style>
  .help { margin-bottom: var(--space-4); color: var(--muted); font-size: var(--text-sm); line-height: 1.9; }
  code { font-size: var(--text-sm); color: var(--accent); }
  .add { margin-bottom: var(--space-3); }
  .row { display: flex; align-items: center; gap: var(--space-1); padding: var(--space-3) 10px var(--space-3) var(--space-4); }
  .about { display: grid; gap: var(--space-1); flex: 1; min-width: 0; margin-right: var(--space-2); }
  strong { font-weight: 560; }
  small { font-size: var(--text-sm); color: var(--muted); }
  button.delete:hover:enabled { color: var(--danger); }
  .name { display: flex; justify-content: space-between; gap: var(--space-3); margin-bottom: 6px; }
  label { display: grid; gap: 6px; font-weight: 540; }
  input { margin-bottom: var(--space-4); }
  input, textarea {
    width: 100%;
    padding: 8px 11px;
    font-size: var(--text-body);
    font-weight: 400;
    line-height: 1.5;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--edge);
    border-radius: var(--radius-md);
    resize: vertical;
  }
  input::placeholder, textarea::placeholder { color: var(--muted); }
  .error { margin-top: var(--space-2); color: var(--danger); font-size: var(--text-sm); overflow-wrap: anywhere; }
  .actions { display: flex; justify-content: flex-end; gap: var(--space-2); margin-top: var(--space-4); }
</style>
