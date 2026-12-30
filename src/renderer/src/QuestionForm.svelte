<script lang="ts">
  import { tick } from 'svelte'
  import { ChevronLeft, ChevronRight } from '@lucide/svelte'
  import type { ElicitationContentValue } from '@agentclientprotocol/sdk/unstable'
  import { answerError, type Field, type Form } from '../../shared/forms'

  let { form, message, onanswer, disabled }: {
    message: string
    form: Form
    onanswer: (answers: Record<string, ElicitationContentValue> | null) => void
    disabled: boolean
  } = $props()

  const id = $props.id()
  const yesNo = [{ value: 'true', title: 'Yes' }, { value: 'false', title: 'No' }]
  let error = $state<{ index: number; message: string }>()
  let counts = $state<number[]>([])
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

  function hint({ type, min, max }: Field) {
    if (type === 'array') {
      if (min && min === max) return `Select exactly ${min}`
      if (min && max !== undefined) return `Select ${min} to ${max}`
      if (min) return `Select at least ${min}`
      if (max !== undefined) return `Select up to ${max}`
      return 'Select all that apply'
    }
    if (min === undefined && max === undefined) return ''
    const unit = type !== 'string' ? '' : (max ?? min) === 1 ? ' character' : ' characters'
    if (min === max) return `Exactly ${min}${unit}`
    if (min === undefined) return `Maximum ${max}${unit}`
    if (max === undefined) return `Minimum ${min}${unit}`
    return `${min} to ${max}${unit}`
  }

  async function move(target: number) {
    page = target
    error = undefined
    await tick()
    body.scrollTop = 0
    body.querySelector<HTMLElement>('fieldset:not([hidden]) legend')?.focus({ preventScroll: true })
  }

  function readAnswer(data: FormData, index: number) {
    const field = form.fields[index]
    const name = 'field-' + index
    const raw = data.get(name)
    let value: ElicitationContentValue | undefined
    if (typeof raw === 'string' && raw !== '') {
      if (field.type === 'array') value = data.getAll(name).map(String)
      else if (field.type === 'boolean') value = raw === 'true'
      else if (field.type === 'string') value = raw
      else value = Number(raw)
    } else if ((field.type === 'integer' || field.type === 'number') &&
      body.querySelector<HTMLInputElement>(`[name="${name}"]`)?.validity.badInput) {
      value = NaN
    }
    return { value, message: answerError(field, value) }
  }

  function update(index: number, fieldset: HTMLFieldSetElement) {
    const multiple = form.fields[index].type === 'array'
    if (!multiple && error?.index !== index) return
    const { value, message } = readAnswer(new FormData(fieldset.form!), index)
    if (multiple) counts[index] = Array.isArray(value) ? value.length : 0
    if (error?.index === index) error = message ? { index, message } : undefined
  }

  async function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault()
    if (disabled) return
    const data = new FormData(event.currentTarget)
    const answers: Record<string, ElicitationContentValue> = {}
    for (const [index, field] of form.fields.entries()) {
      if (pages[index] > page) break
      const { value, message } = readAnswer(data, index)
      if (message) {
        error = { index, message }
        await tick()
        body.querySelector<HTMLElement>(`[name="field-${index}"]`)?.focus()
        body.querySelector('[role="alert"]')?.scrollIntoView({ block: 'nearest' })
        return
      }
      if (value !== undefined) answers[field.key] = value
    }
    if (page < last) void move(page + 1)
    else onanswer(answers)
  }
</script>

<form autocomplete="off" novalidate onsubmit={submit}>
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
      {const bounds = $derived(hint(field))}
      {const invalid = $derived(error?.index === index)}
      {const fieldId = $derived(`${id}-${index}`)}
      {const describedBy = $derived(`${fieldId}-hint` + (invalid ? ` ${fieldId}-error` : ''))}
      <fieldset hidden={pages[index] !== page} disabled={disabled || pages[index] > page}
        oninput={event => update(index, event.currentTarget)}>
        <legend tabindex="-1" class={{ custom }}>{field.title}</legend>
        <div id="{fieldId}-hint">
          <div class="guidance">
            <span>{field.required ? 'Required' : 'Optional'}</span>
            {#if bounds}<span>{bounds}</span>{/if}
            {#if field.type === 'array'}<span role="status">{counts[index] ?? 0} selected</span>{/if}
          </div>
          {#if field.description && !(custom && field.description === `Optional free-form answer to: ${form.fields[index - 1].title}`)}
            <p>{field.description}</p>
          {/if}
        </div>
        {#if invalid && error}
          <p role="alert" id="{fieldId}-error">{error.message}</p>
        {/if}
        {#if choices}
          <div class="choices">
            {#each choices as option, i (option.value)}
              {const description = $derived('description' in option && option.description)}
              {const descriptionId = $derived(description ? `${id}-${index}-${i}` : undefined)}
              <label>
                <input type={field.type === 'array' ? 'checkbox' : 'radio'}
                  aria-label={option.title} aria-invalid={invalid}
                  aria-describedby={descriptionId ? `${descriptionId} ${describedBy}` : describedBy}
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
                  if (invalid) error = undefined
                }
              }}>Clear selection</button>
            {/if}
          </div>
        {:else if field.type === 'string'}
          <textarea {name} aria-label={field.title} required={field.required} rows={custom ? 1 : 2}
            aria-invalid={invalid} aria-describedby={describedBy}
            placeholder={custom ? 'Other answer or additional details…' : 'Your answer…'}></textarea>
        {:else}
          <input type="number" {name} aria-label={field.title} required={field.required}
            aria-invalid={invalid} aria-describedby={describedBy}
            min={field.min} max={field.max} step={field.type === 'integer' ? 1 : 'any'} />
        {/if}
      </fieldset>
    {/each}
    <p>Answers go to the agent. Don’t include passwords or API keys.</p>
  </div>
  <footer>
    <button type="button" class="skip" {disabled} onclick={() => onanswer(null)}>{last ? 'Skip all' : 'Skip'}</button>
    {#if last}
      <span role="status">Question {page + 1} of {last + 1}</span>
      {#if page}
        <button type="button" class="ui-button" {disabled} onclick={() => move(page - 1)}><ChevronLeft size={15} />Back</button>
      {/if}
    {/if}
    <button type="submit" class="ui-button primary" {disabled}>
      {#if page < last}Next<ChevronRight size={15} />{:else}Submit{/if}
    </button>
  </footer>
</form>

<style>
  form {
    display: flex;
    flex-direction: column;
    min-height: 0;
    font-size: max(var(--text-body), var(--thread-size, 15px) - 1px);
    line-height: 1.45;
  }
  .body {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-3);
    padding: 0 var(--space-4) var(--space-4);
    overflow-y: auto;
    overscroll-behavior: contain;
    scroll-padding-block: var(--space-2);
  }
  fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
  legend { font-weight: 600; font-size: max(var(--text-heading), 1em + 2px); padding: 0; max-width: 100%; }
  legend.custom { font-size: var(--text-body); float: left; margin-right: var(--space-2); }
  .guidance, p, small, .clear, footer span { font-size: var(--text-sm); color: var(--muted); font-weight: 400; }
  .guidance { display: flex; flex-wrap: wrap; gap: var(--space-2); align-items: baseline; margin-top: 2px; }
  .guidance span + span { border-left: 1px solid var(--edge); padding-left: var(--space-2); }
  .guidance [role="status"] { font-variant-numeric: tabular-nums; color: var(--accent); font-weight: 550; }
  .message { color: var(--text); font-size: var(--text-body); }
  p, small { display: block; white-space: pre-wrap; }
  fieldset p { margin-top: var(--space-1); }
  p[role="alert"] { color: var(--danger); font-weight: 550; }
  .choices { display: grid; gap: var(--space-1); margin-top: var(--space-2); }
  label {
    display: flex;
    align-items: start;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-3);
    border-radius: var(--radius-md);
    cursor: pointer;
    transition: background-color var(--fast);
  }
  label:hover { background: var(--hover); }
  label:has(:checked) { background: var(--selected); box-shadow: inset 3px 0 var(--accent); }
  label:has(:focus-visible) { outline: 2px solid var(--focus); outline-offset: -2px; }
  .recommended { color: var(--accent); font-size: var(--text-sm); font-weight: 550; margin-left: var(--space-2); }
  .choices:not(:has(:checked)) .clear { display: none; }
  .clear, .skip { justify-self: start; padding: 6px var(--space-2); color: var(--muted); border-radius: var(--radius-sm); }
  .clear:hover:enabled, .skip:hover:enabled { background: var(--hover); color: var(--text); }
  .skip { margin-right: auto; }
  label input { margin: calc(.725em - 8px) 0 0; width: 16px; height: 16px; flex: none; }
  textarea, input[type="number"] {
    display: block;
    width: 100%;
    margin-top: var(--space-2);
    padding: var(--space-2) var(--space-3);
    background: var(--canvas);
    border: 1px solid var(--edge);
    border-radius: var(--radius-md);
  }
  textarea { field-sizing: content; max-height: 12dvh; resize: vertical; }
  textarea::placeholder { color: var(--muted); }
  [aria-invalid="true"] { border-color: var(--danger); }
  footer {
    display: flex;
    flex: none;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2);
    border-top: 1px solid var(--line);
    padding: 10px var(--space-4);
  }
  footer span { font-variant-numeric: tabular-nums; margin-right: var(--space-1); }
  footer button { font-size: var(--text-body); }
  @media (max-height: 800px) {
    .body { gap: var(--space-2); padding-bottom: var(--space-2); }
    .choices { gap: 2px; margin-top: var(--space-1); }
    label { padding-block: 5px; }
    textarea, input[type="number"] { margin-top: var(--space-1); padding-block: 6px; }
    footer { padding-block: var(--space-2); }
  }
</style>
