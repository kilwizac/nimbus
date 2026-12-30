<script lang="ts">
  import type { ElicitationContentValue } from '@agentclientprotocol/sdk/unstable'
  import { answerError, type Form } from '../../shared/forms'

  let { form, onanswer, disabled }: {
    form: Form
    onanswer: (answers: Record<string, ElicitationContentValue> | null) => void
    disabled: boolean
  } = $props()

  const id = $props.id()
  const yesNo = [{ value: 'true', title: 'Yes' }, { value: 'false', title: 'No' }]
  let error = $state<{ field: string; message: string }>()

  function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault()
    if (disabled) return
    const data = new FormData(event.currentTarget)
    const answers: Record<string, ElicitationContentValue> = {}
    for (const [index, field] of form.fields.entries()) {
      const name = 'field-' + index
      const raw = data.get(name)
      let value: ElicitationContentValue | undefined
      if (typeof raw === 'string' && raw !== '') {
        if (field.type === 'array') value = data.getAll(name).map(String)
        else if (field.type === 'boolean') value = raw === 'true'
        else if (field.type === 'string') value = raw
        else value = Number(raw)
      }
      const message = answerError(field, value)
      if (message) {
        error = { field: field.key, message }
        event.currentTarget.querySelector<HTMLElement>(`[name="${name}"]`)?.focus()
        return
      }
      if (value !== undefined) answers[field.key] = value
    }
    onanswer(answers)
  }
</script>

{#key form}
  <form autocomplete="off" onsubmit={submit} oninput={() => error = undefined}>
    {#if form.title}<strong>{form.title}</strong>{/if}
    {#if form.description}<p>{form.description}</p>{/if}
    {#each form.fields as field, index (field.key)}
      {const name = $derived('field-' + index)}
      {const choices = $derived(field.type === 'boolean' ? yesNo : field.options)}
      <fieldset {disabled}>
        <legend>{field.title}{#if field.required} <span>Required</span>{/if}</legend>
        {#if field.description}<p>{field.description}</p>{/if}
        {#if choices}
          {#each choices as option, i (option.value)}
            {const description = $derived('description' in option && option.description)}
            {const descriptionId = $derived(description ? `${id}-${index}-${i}` : undefined)}
            <label>
              <input type={field.type === 'array' ? 'checkbox' : 'radio'}
                aria-label={option.title} aria-describedby={descriptionId}
                {name} value={option.value} required={field.required && field.type !== 'array'} />
              <span>
                {option.title}
                {#if description}<small id={descriptionId}>{description}</small>{/if}
              </span>
            </label>
          {/each}
          {#if field.type !== 'array' && !field.required}
            <label class="clear"><input type="radio" {name} value="" checked />No selection</label>
          {/if}
        {:else if field.type === 'string'}
          <textarea {name} aria-label={field.title} required={field.required} rows="2"></textarea>
        {:else}
          <input type="number" {name} aria-label={field.title} required={field.required}
            min={field.min} max={field.max} step={field.type === 'integer' ? 1 : 'any'} />
        {/if}
        {#if error?.field === field.key}<p role="alert">{error.message}</p>{/if}
      </fieldset>
    {/each}
    <p>Answers go to the agent. Keep passwords and API keys out of this form.</p>
    <footer>
      <button type="button" {disabled} onclick={() => onanswer(null)}>Skip</button>
      <button type="submit" {disabled}>Submit</button>
    </footer>
  </form>
{/key}

<style>
  form { display: grid; gap: 12px; overflow-wrap: anywhere; }
  fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
  legend { font-weight: 550; padding: 0; }
  legend span, p, small, .clear { font-size: 12px; color: var(--muted); }
  legend span { margin-left: 6px; }
  p, small { display: block; white-space: pre-wrap; margin-top: 3px; }
  p[role="alert"] { color: #ffafa9; }
  label { display: flex; align-items: start; gap: 9px; margin-left: -6px; padding: 6px; border-radius: 6px; cursor: pointer; }
  label:hover { background: var(--hover); }
  input { margin: 3px 0 0; accent-color: var(--accent); flex-shrink: 0; }
  textarea, input[type="number"] {
    width: 100%; margin-top: 6px; padding: 8px 10px; background: #15171b; border: 1px solid var(--edge);
    border-radius: 6px; font: inherit; color: inherit; resize: vertical;
  }
  textarea:focus-visible { outline: 2px solid var(--accent); }
  footer { display: flex; gap: 8px; justify-content: end; }
  button { border: 1px solid var(--edge); border-radius: 7px; padding: 6px 12px; }
  button:hover { background: var(--hover); }
  button[type="submit"] { color: #111216; background: var(--accent); border-color: transparent; }
  button[type="submit"]:hover { background: #bfd0ff; }
  button:disabled { opacity: 0.55; cursor: default; }
</style>
