import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, mkAsset, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-cforder-')
let payload: Payload
let model: typeof import('@/model')

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Entity = 'projects' | 'assets' | 'versions' | 'tasks'
const def = (entity: Entity, key: string, extra: Record<string, unknown> = {}) =>
  payload.create({ collection: 'field-definitions', data: { entity, key, label: key.toUpperCase(), type: 'text', ...extra } as never })
const keys = async (entity: Entity) => (await model.loadDefinitions(payload, entity)).map((d) => d.key)

describe('fieldDefinitionSchema: order', () => {
  const base = { entity: 'tasks', key: 'k', label: 'K', type: 'text' }
  const ok = (extra: Record<string, unknown>) => model.fieldDefinitionSchema.safeParse({ ...base, ...extra }).success

  it('is optional, a whole number from 0', () => {
    expect(ok({})).toBe(true) // existing rows and old clients keep working
    for (const order of [0, 1, 7, 1000, null]) expect(ok({ order }), String(order)).toBe(true)
    for (const order of [-1, 1.5, '1', NaN, Infinity, {}, [], true]) expect(ok({ order }), String(order)).toBe(false)
  })
  it('the schema is still strict about everything else', () => {
    expect(ok({ order: 1, extra: 1 })).toBe(false)
  })
})

describe('order on stored definitions', () => {
  it('a new definition goes after the last one of its entity (the first is 0), unless a position is given', async () => {
    const a = await def('tasks', 'appended_a')
    const b = await def('tasks', 'appended_b')
    const c = await def('tasks', 'appended_c')
    expect([a.order, b.order, c.order]).toEqual([0, 1, 2])
    const pinned = await def('tasks', 'appended_pinned', { order: 10 })
    const after = await def('tasks', 'appended_after')
    expect([pinned.order, after.order]).toEqual([10, 11])
    expect((await def('assets', 'first_of_assets')).order).toBe(0) // each entity counts for itself
  })

  it('loadDefinitions returns them by order, then by creation, for every entity form', async () => {
    // created in this order, with these positions: a=2, b=0, c=1, d=(none: goes last, so 3), e=1
    await def('versions', 'a', { order: 2 })
    await def('versions', 'b', { order: 0 })
    await def('versions', 'c', { order: 1 })
    await def('versions', 'd')
    await def('versions', 'e', { order: 1 })
    expect(await keys('versions')).toEqual(['b', 'c', 'e', 'a', 'd']) // c and e tie on 1: creation order
    const loaded = await model.loadDefinitions(payload, 'versions')
    expect(loaded.map((d) => d.order)).toEqual([0, 1, 1, 2, 3])
  })

  it('the Settings editor can rewrite the positions of a whole entity and the new order shows at once', async () => {
    const created = []
    for (const k of ['first', 'second', 'third', 'fourth']) created.push(await def('projects', k))
    expect(await keys('projects')).toEqual(['first', 'second', 'third', 'fourth']) // appended one after another
    // the user drags "fourth" to the top: positions are written for the whole entity
    const wanted = ['fourth', 'first', 'second', 'third']
    for (const [position, k] of wanted.entries()) {
      const row = created.find((c) => c.key === k)!
      await payload.update({ collection: 'field-definitions', id: row.id, data: { order: position } })
    }
    expect(await keys('projects')).toEqual(wanted)
    // and back again
    for (const [position, c] of created.entries()) await payload.update({ collection: 'field-definitions', id: c.id, data: { order: position } })
    expect(await keys('projects')).toEqual(['first', 'second', 'third', 'fourth'])
  })

  it('orders are per entity: another entity does not interfere', async () => {
    await def('assets', 'only_asset', { order: 5 })
    expect(await keys('assets')).toEqual(['first_of_assets', 'only_asset']) // 0, then 5: nothing from other entities
    expect((await keys('projects')).includes('only_asset')).toBe(false)
  })

  it('a partial update keeps the order; a bad order is refused and nothing changes', async () => {
    const d = await def('tasks', 'kept', { order: 3 })
    const renamed = await payload.update({ collection: 'field-definitions', id: d.id, data: { label: 'Renamed' } })
    expect(renamed.order).toBe(3)
    for (const order of [-1, 1.5, 'x']) {
      let err: unknown
      try {
        await payload.update({ collection: 'field-definitions', id: d.id, data: { order } as never })
      } catch (e) {
        err = e
      }
      expect(err, String(order)).toBeTruthy()
    }
    expect((await payload.findByID({ collection: 'field-definitions', id: d.id, depth: 0 })).order).toBe(3)
  })

  it('the order does not change what is valid: validation is by key, whatever the order', async () => {
    const schema = model.buildCustomFieldsSchema(await model.loadDefinitions(payload, 'versions'))
    expect(schema.safeParse({ a: 'x', b: 'y' }).success).toBe(true)
    expect(schema.safeParse({ nope: 'x' }).success).toBe(false)
  })
})

describe('the migration gives existing definitions their id as the order', () => {
  it('runs against a table that already has rows, and keeps their creation order', async () => {
    const { createClient } = await import('@libsql/client')
    const { drizzle } = await import('drizzle-orm/libsql')
    const client = createClient({ url: ':memory:' })
    // The table as it was before this migration, with three definitions whose ids are not 1, 2, 3.
    await client.execute('create table field_definitions (id integer primary key autoincrement, entity text not null, key text not null)')
    await client.execute("insert into field_definitions (id, entity, key) values (4, 'assets', 'old_b'), (2, 'assets', 'old_a'), (9, 'tasks', 'old_c')")
    const { up, down } = await import('@/migrations/20261124_190419_field_definitions_order')
    const db = drizzle(client)
    await up({ db, payload, req: {} as never } as never)
    const rows = (await client.execute('select id, "order" from field_definitions order by id')).rows.map((r) => [Number(r.id), Number(r.order)])
    expect(rows).toEqual([[2, 2], [4, 4], [9, 9]]) // each existing row's order is its id: the order they were made in
    await client.execute("insert into field_definitions (entity, key, \"order\") values ('assets', 'new_one', 10)")
    await down({ db, payload, req: {} as never } as never)
    const cols = (await client.execute('pragma table_info(field_definitions)')).rows.map((r) => String(r.name))
    expect(cols).not.toContain('order')
    client.close()
  })
})

describe('what a failed custom field save throws (for inline errors)', () => {
  let assetId: number | string
  // The one asset exists BEFORE the required field is defined, like a record that predates its definition.
  beforeAll(async () => {
    assetId = (await mkAsset(payload, 'cf asset')).id
  })

  async function failure(values: unknown) {
    try {
      await payload.update({ collection: 'assets', id: assetId, data: { customFields: values } as never })
    } catch (e) {
      return e as InstanceType<typeof model.CustomFieldsError>
    }
    return null
  }

  beforeAll(async () => {
    await def('assets', 'title', { required: true, order: 0 })
    await def('assets', 'polys', { type: 'number', order: 1 })
    await def('assets', 'tier', { type: 'select', options: ['low', 'high'], order: 2 })
    await def('assets', 'due', { type: 'date', order: 3 })
  })

  it('is a CustomFieldsError: .issues lists [{ path, message }] with the field key as the path', async () => {
    const e = await failure({ polys: 'many', tier: 'medium', due: 'tomorrow' }) // title missing too
    expect(e).toBeInstanceOf(model.CustomFieldsError)
    const byPath = Object.fromEntries(e!.issues.map((i) => [i.path, i.message]))
    expect(Object.keys(byPath).sort()).toEqual(['due', 'polys', 'tier', 'title'])
    expect(byPath.title).toBe('This field is required.')
    expect(byPath.polys).toBe('Must be a number.')
    expect(byPath.tier).toBe('Pick one of the listed options.')
    expect(byPath.due).toMatch(/ISO 8601 date/i)
    expect(e!.message).toContain('title')
  })

  it('it is also a Payload ValidationError: .data.errors has the same issues with the path "customFields.<key>"', async () => {
    const e = await failure({ polys: 'many' })
    const errors = (e as unknown as { data: { errors: { path: string; message: string }[] } }).data.errors
    expect(errors.map((x) => x.path).sort()).toEqual(['customFields.polys', 'customFields.title'])
    expect(errors.find((x) => x.path === 'customFields.title')!.message).toBe('This field is required.')
    expect(errors.map((x) => x.message)).toEqual(e!.issues.map((i) => i.message))
  })

  it('unknown keys come back as ONE issue whose path lists them, comma separated; a non-object has the empty path', async () => {
    const e = await failure({ title: 'ok', surprise: 1, other: 2 })
    expect(e!.issues).toEqual([{ path: 'surprise, other', message: 'This field is not defined for this kind of item.' }])
    const root = await failure([1, 2])
    expect(root!.issues).toEqual([{ path: '', message: 'must be an object' }])
    expect((root as unknown as { data: { errors: { path: string }[] } }).data.errors[0].path).toBe('customFields')
  })

  it('null for a required field reads as required; null for an optional one is fine; good values save', async () => {
    expect((await failure({ title: null }))!.issues[0]).toEqual({ path: 'title', message: 'This field is required.' })
    expect(await failure({ title: 'Hero', polys: null, tier: null })).toBeNull()
    expect(await failure({ title: 'Hero', polys: 5, tier: 'low', due: '2026-12-01' })).toBeNull()
  })
})
