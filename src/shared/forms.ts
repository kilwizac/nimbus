import type { ElicitationContentValue } from '@agentclientprotocol/sdk/unstable'

export interface Field {
  key: string
  title: string
  description?: string
  required: boolean
  type: 'string' | 'boolean' | 'integer' | 'number' | 'array'
  options?: { value: string; title: string; description?: string }[]
  min?: number
  max?: number
}

export interface Form {
  title?: string
  description?: string
  fields: Field[]
}

// The renderer can explain a rejected input before the main process checks it again.
export function answerError(field: Field, value: ElicitationContentValue | undefined) {
  if (value === undefined) return field.required ? 'Answer required.' : undefined
  const offered = (answer: string) => field.options?.some(option => option.value === answer)
  let size: number
  let unit = ''
  switch (field.type) {
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'Choose Yes or No.'
    case 'array':
      if (!Array.isArray(value) || new Set(value).size !== value.length || !value.every(offered)) {
        return 'Select from the listed options.'
      }
      if (field.required && !value.length) return 'Select at least one option.'
      size = value.length
      unit = ' selections'
      break
    case 'string':
      if (typeof value !== 'string' || (field.options && !offered(value))) return 'Invalid answer.'
      if (field.required && !value) return 'Answer required.'
      size = [...value].length
      unit = ' characters'
      break
    default:
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'Enter a number.'
      if (field.type === 'integer' && !Number.isSafeInteger(value)) return 'Enter a whole number.'
      size = value
  }
  if (field.min !== undefined && size < field.min) return `Minimum of ${field.min}${unit} required.`
  if (field.max !== undefined && size > field.max) return `Maximum of ${field.max}${unit} allowed.`
}
