import { describe, expect, it } from 'vitest'

import { buildCustomFieldsSchema, fieldDefinitionSchema, mergeCustomFields } from '@/model/customFields'

const def = (over: Record<string, unknown>) => ({ entity: 'assets', key: 'poly', label: 'Poly', type: 'text', ...over })

describe('fieldDefinitionSchema', () => {
  it('accepts a valid definition of each type', () => {
    for (const type of ['text', 'number', 'boolean', 'date', 'url']) expect(fieldDefinitionSchema.safeParse(def({ type })).success).toBe(true)
    expect(fieldDefinitionSchema.safeParse(def({ type: 'select', options: ['a', 'b'] })).success).toBe(true)
  })
  it.each(['Poly', '1poly', 'poly-count', '', 'a'.repeat(41), 'poly count', 'ünï'])('rejects the key %j', (key) => {
    expect(fieldDefinitionSchema.safeParse(def({ key })).success).toBe(false)
  })
  it('accepts keys at the length limits', () => {
    expect(fieldDefinitionSchema.safeParse(def({ key: 'a' })).success).toBe(true)
    expect(fieldDefinitionSchema.safeParse(def({ key: 'a'.repeat(40) })).success).toBe(true)
    expect(fieldDefinitionSchema.safeParse(def({ key: 'a_1' })).success).toBe(true)
  })
  it('requires non-empty options on select, and forbids options elsewhere', () => {
    expect(fieldDefinitionSchema.safeParse(def({ type: 'select' })).success).toBe(false)
    expect(fieldDefinitionSchema.safeParse(def({ type: 'select', options: [] })).success).toBe(false)
    expect(fieldDefinitionSchema.safeParse(def({ type: 'select', options: ['a', 'a'] })).success).toBe(false)
    expect(fieldDefinitionSchema.safeParse(def({ type: 'text', options: ['a'] })).success).toBe(false)
    expect(fieldDefinitionSchema.safeParse(def({ type: 'text', options: [] })).success).toBe(true)
  })
  it('rejects an unknown entity, type, extra keys and an empty label', () => {
    expect(fieldDefinitionSchema.safeParse(def({ entity: 'notes' })).success).toBe(false)
    expect(fieldDefinitionSchema.safeParse(def({ type: 'color' })).success).toBe(false)
    expect(fieldDefinitionSchema.safeParse(def({ extra: 1 })).success).toBe(false)
    expect(fieldDefinitionSchema.safeParse(def({ label: '  ' })).success).toBe(false)
  })
})

describe('mergeCustomFields (the update rule)', () => {
  const schema = buildCustomFieldsSchema([
    { key: 'name', type: 'text', required: true },
    { key: 'polys', type: 'number' },
  ])
  const check = (original: unknown, incoming: unknown) => schema.safeParse(mergeCustomFields(original, incoming)).success

  it('incoming values go on top of the stored ones', () => {
    expect(mergeCustomFields({ a: 1, b: 2 }, { b: 3 })).toEqual({ a: 1, b: 3 })
    expect(mergeCustomFields(undefined, { b: 3 })).toEqual({ b: 3 })
    expect(mergeCustomFields(null, {})).toEqual({})
  })
  it('a partial update passes when the stored values already satisfy the required fields', () => {
    expect(check({ name: 'Hero' }, { polys: 10 })).toBe(true)
  })
  it('a record stored before a required field existed must supply it when it sends customFields', () => {
    expect(check({}, { polys: 10 })).toBe(false)
    expect(check({}, { name: 'Hero', polys: 10 })).toBe(true)
  })
  it('type and unknown-key checks still apply to what is sent', () => {
    expect(check({ name: 'Hero' }, { polys: 'many' })).toBe(false)
    expect(check({ name: 'Hero' }, { surprise: 1 })).toBe(false)
  })
  it('a non-object is passed through so validation can reject it', () => {
    expect(mergeCustomFields({ a: 1 }, 'text')).toBe('text')
    expect(mergeCustomFields({ a: 1 }, [1])).toEqual([1])
  })
})

describe('buildCustomFieldsSchema', () => {
  const defs = [
    { key: 'name', type: 'text' as const, required: true },
    { key: 'polys', type: 'number' as const },
    { key: 'hero', type: 'boolean' as const },
    { key: 'tier', type: 'select' as const, options: ['low', 'high'] },
    { key: 'due', type: 'date' as const },
    { key: 'ref', type: 'url' as const },
  ]
  const schema = buildCustomFieldsSchema(defs)
  const ok = (v: unknown) => schema.safeParse(v).success

  it('accepts valid values, with optional ones absent or null', () => {
    expect(ok({ name: 'x' })).toBe(true)
    expect(ok({ name: 'x', polys: 12, hero: false, tier: 'low', due: '2026-11-24', ref: 'https://example.com/a' })).toBe(true)
    expect(ok({ name: 'x', polys: null, tier: null })).toBe(true)
  })
  it('rejects unknown keys', () => {
    expect(ok({ name: 'x', surprise: 1 })).toBe(false)
  })
  it('enforces required fields', () => {
    expect(ok({})).toBe(false)
    expect(ok({ name: null })).toBe(false)
  })
  it('checks types', () => {
    expect(ok({ name: 5 })).toBe(false)
    expect(ok({ name: 'x', polys: '12' })).toBe(false)
    expect(ok({ name: 'x', polys: Infinity })).toBe(false)
    expect(ok({ name: 'x', hero: 'yes' })).toBe(false)
  })
  it('checks select values against the options', () => {
    expect(ok({ name: 'x', tier: 'medium' })).toBe(false)
  })
  it('checks dates are real ISO dates', () => {
    for (const due of ['2026-11-24T10:00:00Z', '2026-11-24T10:00', '2026-11-24']) expect(ok({ name: 'x', due })).toBe(true)
    for (const due of ['24/11/2026', 'tomorrow', '2026-02-31', '2026-13-01', 1700000000000]) expect(ok({ name: 'x', due })).toBe(false)
  })
  it('checks urls, and refuses non-web schemes', () => {
    for (const ref of ['http://localhost:3000/a', 'https://a.b/c?d=e']) expect(ok({ name: 'x', ref })).toBe(true)
    for (const ref of ['not a url', 'javascript:alert(1)', 'file:///etc/passwd', '']) expect(ok({ name: 'x', ref })).toBe(false)
  })
  it('does not let prototype keys through', () => {
    expect(ok(JSON.parse('{"name":"x","__proto__":{"a":1}}'))).toBe(false)
  })
  it('a select with no options accepts nothing but absence', () => {
    const s = buildCustomFieldsSchema([{ key: 'broken', type: 'select' }])
    expect(s.safeParse({}).success).toBe(true)
    expect(s.safeParse({ broken: 'a' }).success).toBe(false)
  })
  it('with no definitions, only an empty object is valid', () => {
    const s = buildCustomFieldsSchema([])
    expect(s.safeParse({}).success).toBe(true)
    expect(s.safeParse({ a: 1 }).success).toBe(false)
  })
})
