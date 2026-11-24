import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-limits-')
let payload: Payload
let model: typeof import('@/model')

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
})
afterAll(async () => {
  await payload?.destroy?.()
})

const clause = { field: 'name', op: 'contains', value: 'x' }
const group = (n: number) => ({ mode: 'all', clauses: Array.from({ length: n }, () => clause) })
const view = (i: number, clauses = 1) => ({
  id: `view-${i}`,
  name: `View ${i}`,
  layout: 'grid',
  sort: { key: 'name', dir: 'asc' },
  filters: group(clauses),
})
const prefs = (views: unknown[]) => ({ fileBrowser: { savedViews: views } })
let counter = 0
const newProfile = (preferences?: unknown) =>
  payload.create({ collection: 'profiles', data: { name: `P${++counter}-${Math.random()}`, ...(preferences ? { preferences } : {}) } as never })

describe('filter groups: the 21st condition is refused, not dropped', () => {
  it('parseFilterGroup accepts up to 20 and throws a typed FilterLimitError for 21 or more', () => {
    expect(model.parseFilterGroup(group(20)).clauses).toHaveLength(20)
    expect(model.parseFilterGroup(group(0)).clauses).toHaveLength(0)
    for (const n of [21, 22, 500]) {
      let err: unknown
      try {
        model.parseFilterGroup(group(n))
      } catch (e) {
        err = e
      }
      expect(err, String(n)).toBeInstanceOf(model.FilterLimitError)
      expect((err as InstanceType<typeof model.FilterLimitError>).code).toBe('too-many-clauses')
      expect((err as InstanceType<typeof model.FilterLimitError>).count).toBe(n)
      expect((err as Error).message).toMatch(/at most 20/)
    }
  })

  it('other mistakes are still ordinary validation errors, not limit errors', () => {
    for (const bad of [{ mode: 'all', clauses: [{ field: 'nope', op: 'is', value: 'x' }] }, { mode: 'some', clauses: [] }, null, 'x', {}]) {
      expect(() => model.parseFilterGroup(bad)).toThrow()
      expect(() => model.parseFilterGroup(bad)).not.toThrow(model.FilterLimitError)
    }
  })

  it('filterGroupSchema itself also rejects the 21st (no truncation)', () => {
    expect(model.filterGroupSchema.safeParse(group(21)).success).toBe(false)
    expect(model.filterGroupSchema.safeParse(group(20)).success).toBe(true)
  })
})

describe('saved views: the 51st view and the 21st condition are refused when a profile is saved', () => {
  it('50 views are accepted', async () => {
    const p = await newProfile(prefs(Array.from({ length: 50 }, (_, i) => view(i))))
    expect(p.id).toBeTruthy()
  })

  it('the 51st is refused with a typed error, on create and on update, and nothing is saved', async () => {
    const fifty = Array.from({ length: 50 }, (_, i) => view(i))
    await expect(newProfile(prefs([...fifty, view(50)]))).rejects.toBeInstanceOf(model.ViewLimitError)
    const p = await newProfile(prefs(fifty))
    const before = JSON.stringify((await payload.findByID({ collection: 'profiles', id: p.id, depth: 0 })).preferences)
    let err: unknown
    try {
      await payload.update({ collection: 'profiles', id: p.id, data: { preferences: prefs([...fifty, view(50)]) } as never })
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(model.ViewLimitError)
    expect((err as InstanceType<typeof model.ViewLimitError>).code).toBe('too-many-views')
    expect((err as Error).message).toMatch(/at most 50 saved views/)
    // Not truncated to 50, not partly applied: the stored preferences did not change at all.
    expect(JSON.stringify((await payload.findByID({ collection: 'profiles', id: p.id, depth: 0 })).preferences)).toBe(before)
  })

  it('a saved view whose filter has 21 conditions is refused; 20 is fine', async () => {
    expect((await newProfile(prefs([view(1, 20)]))).id).toBeTruthy()
    let err: unknown
    try {
      await newProfile(prefs([view(1), view(2, 21)]))
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(model.ViewLimitError)
    expect((err as InstanceType<typeof model.ViewLimitError>).code).toBe('too-many-clauses')
  })

  it('assertViewLimits ignores shapes that are not views, so the preferences schema keeps deciding those', () => {
    for (const p of [null, undefined, 'x', 5, [], {}, { fileBrowser: null }, { fileBrowser: {} }, { fileBrowser: { savedViews: 'no' } }, { fileBrowser: { savedViews: [null, 5, {}] } }]) {
      expect(() => model.assertViewLimits(p), JSON.stringify(p)).not.toThrow()
    }
    expect(model.MAX_SAVED_VIEWS).toBe(50)
  })

  it('profiles without saved views, or with other preferences, are unaffected', async () => {
    expect((await newProfile()).id).toBeTruthy()
    expect((await newProfile({ theme: 'dark' })).id).toBeTruthy()
  })
})
