import {
  ElicitationPropertySchema as Property, MultiSelectItems,
  type ElicitationContentValue, type ElicitationSchema, type EnumOption
} from '@agentclientprotocol/sdk/unstable'
import { answerError, type Field, type Form } from '../shared/forms'

function options(items: (string | EnumOption)[]) {
  return items.map(item => typeof item === 'string'
    ? { value: item, title: item }
    : { value: item.const, title: item.title, description: item.description ?? undefined })
}

function parseField(key: string, schema: Property, required: boolean): Field | undefined {
  if (!key.trim() || ['__proto__', 'constructor', 'prototype'].includes(key)) return
  if (!Property.isString(schema) && !Property.isArray(schema) && !Property.isInteger(schema)
      && !Property.isNumber(schema) && !Property.isBoolean(schema)) return
  const field: Field = {
    key, required, type: schema.type, title: schema.title || key, description: schema.description ?? undefined
  }
  switch (schema.type) {
    case 'string': {
      // Never execute an agent-supplied regular expression.
      if (schema.pattern != null || schema.format != null || (schema.enum && schema.oneOf)) return
      const items = schema.enum ?? schema.oneOf
      if (items) field.options = options(items)
      field.min = schema.minLength ?? undefined
      field.max = schema.maxLength ?? undefined
      break
    }
    case 'array':
      if (MultiSelectItems.isString(schema.items)) field.options = options(schema.items.enum)
      else if (MultiSelectItems.isTitled(schema.items)) field.options = options(schema.items.anyOf)
      else return
      field.min = schema.minItems ?? undefined
      field.max = schema.maxItems ?? undefined
      if ((field.min ?? 0) > field.options.length) return
      break
    case 'number':
    case 'integer':
      field.min = schema.minimum ?? undefined
      field.max = schema.maximum ?? undefined
  }
  if (field.min !== undefined && field.max !== undefined && field.min > field.max) return
  if (field.options) {
    if (!field.options.length || field.options.some(item => !item.value || !item.title.trim())) return
    if (new Set(field.options.map(item => item.value)).size !== field.options.length) return
  }
  return field
}

export function parseForm(schema: ElicitationSchema): Form | undefined {
  const properties = schema.properties ?? {}
  const required = new Set(schema.required)
  for (const key of required) if (!Object.hasOwn(properties, key)) return
  const fields: Field[] = []
  for (const [key, property] of Object.entries(properties)) {
    const field = parseField(key, property, required.has(key))
    if (!field) return
    fields.push(field)
  }
  if (!fields.length) return
  return { title: schema.title ?? undefined, description: schema.description ?? undefined, fields }
}

export function validAnswers(form: Form, answers: Record<string, ElicitationContentValue>): boolean {
  const keys = new Set(Object.keys(answers))
  for (const field of form.fields) {
    const value = keys.delete(field.key) ? answers[field.key] : undefined
    if (answerError(field, value)) return false
  }
  return keys.size === 0
}
