<script lang="ts">
  import { tick } from 'svelte'
  import { Pencil, Plus, Trash2 } from '@lucide/svelte'
  import { deletePrompt, promptName, saved, savePrompt, type SavedPrompt } from './prompts.svelte'

  let editing = $state<SavedPrompt>()
  let error = $state('')
  let nameInput = $state<HTMLInputElement>()

  function edit(prompt?: SavedPrompt) {
    error = ''
    editing = prompt ? { ...prompt } : { id: crypto.randomUUID(), name: '', text: '' }
    tick().then(() => nameInput?.focus())
  }

  function save(event: SubmitEvent) {
    event.preventDefault()
    if (!editing) return
    const prompt = { id: editing.id, name: promptName(editing.name), text: editing.text.trim() }
    if (!prompt.name || !prompt.text) error = 'Add a name and a message.'
    else if (saved.prompts.some(item => item.name === prompt.name && item.id !== prompt.id)) error = `You already have a prompt named /${prompt.name}.`
    else {
      savePrompt(prompt)
      editing = undefined
    }
  }
</script>

<p class="help">Type <code>/</code> and a prompt’s name in the message box to use it. Put anything you fill in each time in double braces, like <code>{'{{file}}'}</code>, and press Tab to move between them.</p>
{#if saved.prompts.length}
  <div class="group">
    {#each saved.prompts as prompt (prompt.id)}
      <div class="row">
        <span class="about">
          <strong class="truncate">/{prompt.name}</strong>
          <small class="truncate">{prompt.text}</small>
        </span>
        <button class="icon" aria-label={'Edit ' + prompt.name} title="Edit" onclick={() => edit(prompt)}><Pencil size={15} /></button>
        <button class="icon" aria-label={'Delete ' + prompt.name} title="Delete" onclick={() => {
          deletePrompt(prompt.id)
          if (editing?.id === prompt.id) editing = undefined
        }}><Trash2 size={15} /></button>
      </div>
    {/each}
  </div>
{/if}
{#if editing}
  <form onsubmit={save}>
    <label>Name<input bind:this={nameInput} bind:value={editing.name} maxlength="60" placeholder="review-file" spellcheck="false" /></label>
    <label>Message<textarea bind:value={editing.text} maxlength="100000" rows="5" placeholder={'Review {{file}} for bugs and missing tests.'}></textarea></label>
    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="actions">
      <button type="button" onclick={() => editing = undefined}>Cancel</button>
      <button type="submit" class="primary">Save prompt</button>
    </div>
  </form>
{:else}
  <button class="add" onclick={() => edit()}><Plus size={14} />New prompt</button>
{/if}

<style>
  .help { margin-bottom: 14px; color: var(--muted); font-size: 13px; line-height: 1.5; }
  code { font-size: 12px; color: var(--text); }
  .row { display: flex; align-items: center; gap: 4px; min-height: 52px; padding: 8px 10px 8px 14px; }
  .about { display: grid; flex: 1; min-width: 0; }
  strong { font-weight: 500; }
  small { font-size: 13px; color: var(--muted); }
  form { display: grid; gap: 12px; margin-top: 14px; }
  label { display: grid; gap: 6px; font-size: 13px; color: var(--muted); }
  input, textarea {
    width: 100%;
    padding: 8px 11px;
    font: inherit;
    font-size: 14px;
    line-height: 20px;
    color: var(--text);
    background: #17191c;
    border: 1px solid #3d4149;
    border-radius: 8px;
    resize: vertical;
  }
  textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .error { color: #ffc097; font-size: 13px; }
  .actions { display: flex; justify-content: flex-end; gap: 8px; }
  .actions button { padding: 6px 12px; font-size: 13px; background: #2c3037; border: 1px solid #3d4149; border-radius: 8px; }
  .actions button:hover { background: #32363e; }
  .actions .primary { color: #17191c; background: #ebedef; border-color: transparent; }
  .actions .primary:hover { background: var(--accent); }
  .add { gap: 6px; margin-top: 12px; padding: 6px 10px 6px 0; color: var(--accent); font-size: 13px; }
</style>
