<script lang="ts">
  import { tick } from 'svelte'
  import { ChevronLeft, ChevronRight } from '@lucide/svelte'
  import type { ElicitationContentValue } from '@agentclientprotocol/sdk/unstable'
  import { answerError, type Form } from '../../shared/forms'

  let { form, message, onanswer, disabled }: {
    message: string
    form: Form
    onanswer: (answers: Record<string, ElicitationContentValue> | null) => void
    disabled: boolean
  } = $props()

  const id = $props.id()
  const yesNo = [{ value: 'true', title: 'Yes' }, { value: 'false', title: 'No' }]
  let error = $state<{ field: string; message: string }>()
  let page = $state(0)
  let body: HTMLDivElement
  const pages = $derived.by(() => {
    let current = -1
    return form.fields.map((field, index) => {
      const previous = form.fields[index - 1]
      if (previous?.options && field.key === `${previous.key}_custom` && field.type === 'string' && !field.options) {
        return current
      }
      return ++current
    })
  })
  const last = $derived(pages[pages.length - 1])

  async function move(target: number) {
    page = target
    error = undefined
    await tick()
    body.scrollTop = 0
    body.querySelector<HTMLElement>('fieldset:not([hidden]) legend')?.focus({ preventScroll: true })
  }

  function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault()
    if (disabled) return
    const data = new FormData(event.currentTarget)
    const answers: Record<string, ElicitationContentValue> = {}
    for (const [index, field] of form.fields.entries()) {
      if (pages[index] > page) break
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
    if (page < last) void move(page + 1)
    else onanswer(answers)
  }
</script>

<form autocomplete="off" onsubmit={submit} oninput={() => error = undefined}>
  <div class="body" bind:this={body}>
    {#if message && message !== form.title && !/^The agent has \d+ questions?\.$/.test(message)}
      <p class="message">{message}</p>
    {/if}
    {#if form.title}<strong>{form.title}</strong>{/if}
    {#if form.description}<p>{form.description}</p>{/if}
    {#each form.fields as field, index (field.key)}
      {const name = $derived('field-' + index)}
      {const choices = $derived(field.type === 'boolean' ? yesNo : field.options)}
      {const custom = $derived(pages[index] === pages[index - 1])}
      <fieldset hidden={pages[index] !== page} disabled={disabled || pages[index] > page}>
        <legend tabindex="-1" class:compact={custom && field.title === 'Other' && !field.required}>
          {field.title}{#if field.required} <span>Required</span>{/if}
          {#if field.type === 'array'}<span>Select all that apply</span>{/if}
        </legend>
        {#if field.description && !(custom && field.description === `Optional free-form answer to: ${form.fields[index - 1].title}`)}
          <p>{field.description}</p>
        {/if}
        {#if choices}
          <div class="choices">
            {#each choices as option, i (option.value)}
              {const description = $derived('description' in option && option.description)}
              {const descriptionId = $derived(description ? `${id}-${index}-${i}` : undefined)}
              <label>
                <input type={field.type === 'array' ? 'checkbox' : 'radio'}
                  aria-label={option.title} aria-describedby={descriptionId}
                  {name} value={option.value} required={field.required && field.type !== 'array'} />
                <span>
                  {#if /^\(Recommended\)\s+./i.test(option.title)}
                    {option.title.replace(/^\(Recommended\)\s+/i, '')} <span class="recommended">Recommended</span>
                  {:else}
                    {option.title}
                  {/if}
                  {#if description}<small id={descriptionId}>{description}</small>{/if}
                </span>
              </label>
            {/each}
            {#if field.type !== 'array' && !field.required}
              <button type="button" class="clear" onclick={event => {
                const selected = event.currentTarget.parentElement?.querySelector<HTMLInputElement>('input:checked')
                if (selected) {
                  selected.checked = false
                  selected.focus()
                  error = undefined
                }
              }}>Clear selection</button>
            {/if}
          </div>
        {:else if field.type === 'string'}
          <textarea {name} aria-label={field.title} required={field.required} rows={custom ? 1 : 2}
            placeholder={custom ? 'Other answer or additional details…' : 'Your answer…'}></textarea>
        {:else}
          <input type="number" {name} aria-label={field.title} required={field.required}
            min={field.min} max={field.max} step={field.type === 'integer' ? 1 : 'any'} />
        {/if}
        {#if error?.field === field.key}<p role="alert">{error.message}</p>{/if}
      </fieldset>
    {/each}
    <p>Answers go to the agent. Don’t include passwords or API keys.</p>
  </div>
  <footer>
    <button type="button" class="skip" {disabled} onclick={() => onanswer(null)}>{last ? 'Skip all' : 'Skip'}</button>
    {#if last}
      <span role="status">{page + 1} of {last + 1}</span>
      {#if page}
        <button type="button" {disabled} onclick={() => move(page - 1)}><ChevronLeft size={15} />Back</button>
      {/if}
    {/if}
    <button type="submit" {disabled}>
      {#if page < last}Next<ChevronRight size={15} />{:else}Submit{/if}
    </button>
  </footer>
</form>

<style>
  form { display: flex; flex-direction: column; min-height: 0; overflow-wrap: anywhere; font-size: calc(var(--thread-size, 15px) - 1px); }
  .body { overflow-y: auto; overscroll-behavior: contain; padding: 0 16px 12px; display: grid; gap: 8px; }
  fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
  legend { font-weight: 550; font-size: calc(1em + 2px); padding: 0; outline: none; max-width: 100%; }
  .compact { position: absolute; clip-path: inset(50%); width: 1px; height: 1px; overflow: hidden; }
  legend span, p, small, .clear, footer span { font-size: 13px; color: var(--muted); font-weight: 400; }
  .message { color: var(--text); font-size: 14px; }
  legend span { margin-left: 6px; }
  p, small { display: block; white-space: pre-wrap; margin-top: 3px; }
  p[role="alert"] { color: #ffafa9; }
  .choices { margin-top: 8px; }
  label { display: flex; align-items: start; gap: 10px; padding: 8px 10px; border-radius: 8px; cursor: pointer; line-height: 1.4; }
  label:hover { background: var(--hover); }
  label:has(:checked) { background: #a6bcff1c; box-shadow: inset 0 0 0 1px #a6bcff66; }
  .recommended { color: var(--accent); font-size: 13px; margin-left: 5px; }
  .choices:not(:has(:checked)) .clear { display: none; }
  .clear, .skip { border: none; padding: 5px; color: var(--muted); }
  .skip { margin-right: auto; }
  input { margin: 3px 0 0; accent-color: var(--accent); flex-shrink: 0; }
  textarea, input[type="number"] {
    width: 100%; margin-top: 6px; padding: 8px 10px; background: #15171b; border: 1px solid var(--edge);
    border-radius: 6px; font: inherit; color: inherit; resize: vertical;
  }
  textarea:focus-visible { outline: 2px solid var(--accent); }
  textarea { display: block; field-sizing: content; max-height: 12dvh; }
  footer { display: flex; align-items: center; gap: 8px; border-top: 1px solid var(--edge); padding: 10px 16px; flex-wrap: wrap; }
  footer span { font-variant-numeric: tabular-nums; margin-right: 4px; }
  button { border: 1px solid var(--edge); border-radius: 7px; padding: 6px 12px; gap: 4px; }
  button:hover { background: var(--hover); }
  button[type="submit"] { color: #111216; background: var(--accent); border-color: transparent; }
  button[type="submit"]:hover { background: #bfd0ff; }
  button:disabled { opacity: 0.55; cursor: default; }
</style>
