import { expect, test } from '@playwright/test'
import { parseForm, validAnswers } from '../src/main/forms'

test('Claude questions preserve choice labels, descriptions and optional custom answers', () => {
  const options = [
    { const: 'ts', title: 'TypeScript', description: 'Use strict types' },
    { const: 'js', title: 'JavaScript' }
  ]
  const form = parseForm({
    type: 'object',
    properties: {
      question_0: { type: 'string', title: 'Language', oneOf: options },
      question_0_custom: { type: 'string', title: 'Other' },
      question_1: { type: 'array', items: { anyOf: options } }
    }
  })!
  expect(form.fields[0].options?.[0]).toEqual({ value: 'ts', title: 'TypeScript', description: 'Use strict types' })
  expect(validAnswers(form, { question_0: 'ts', question_0_custom: 'Use ESM', question_1: ['js', 'ts'] })).toBe(true)
  expect(validAnswers(form, { question_0_custom: 'Rust' })).toBe(true)
  expect(validAnswers(form, { question_0: 'TypeScript' })).toBe(false)
  expect(validAnswers(form, { question_1: ['ts', 'ts'] })).toBe(false)
  expect(validAnswers(form, { question_1: ['other'] })).toBe(false)
  expect(validAnswers(form, { unexpected: true })).toBe(false)
})

test('form validation checks required keys, types, ranges and selection counts', () => {
  const form = parseForm({
    properties: {
      proceed: { type: 'boolean' },
      count: { type: 'integer', minimum: 1, maximum: 3 },
      ratio: { type: 'number' },
      name: { type: 'string', maxLength: 4 },
      pick: { type: 'string', enum: ['a', 'b'] },
      list: { type: 'array', items: { type: 'string', enum: ['a', 'b'] }, minItems: 1, maxItems: 1 }
    },
    required: ['proceed']
  })!
  const answers = { proceed: false, count: 1, ratio: 0.5, name: 'test', pick: 'a', list: ['b'] }
  expect(validAnswers(form, answers)).toBe(true)
  expect(validAnswers(form, {})).toBe(false)
  for (const change of [
    { proceed: 'false' }, { count: 1.5 }, { count: 4 }, { ratio: Infinity }, { name: 'tests' },
    { pick: 'c' }, { list: [] }, { list: ['a', 'b'] }, { list: 'a' }
  ]) expect(validAnswers(form, { ...answers, ...change })).toBe(false)
})

test('unsupported fields or constraints reject the entire form', () => {
  expect(parseForm({ properties: { name: { type: 'string' }, extra: { type: 'object' } } })).toBeUndefined()
  expect(parseForm({ properties: { name: { type: 'string', pattern: '.*' } } })).toBeUndefined()
  expect(parseForm({ properties: { name: { type: 'string' } }, required: ['missing'] })).toBeUndefined()
  expect(parseForm({ properties: { constructor: { type: 'boolean' } } })).toBeUndefined()
})

test('optional selections can be omitted but supplied answers respect selection and character limits', () => {
  const form = parseForm({
    properties: {
      checks: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'string', enum: ['a', 'b', 'c'] } },
      checks_custom: { type: 'string', minLength: 1, maxLength: 2 }
    }
  })!
  expect(validAnswers(form, {})).toBe(true)
  expect(validAnswers(form, { checks_custom: '𠮷田' })).toBe(true)
  expect(validAnswers(form, { checks: ['a'] })).toBe(false)
  expect(validAnswers(form, { checks: ['a', 'b'] })).toBe(true)
  expect(validAnswers(form, { checks: ['a', 'b', 'c'] })).toBe(false)
  expect(validAnswers(form, { checks_custom: '𠮷田市' })).toBe(false)
})
