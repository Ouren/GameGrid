/**
 * Step-4 gate: data model (re-analysis keeps overrides; bad field definitions are rejected).
 * Written against the contract from File IO: slugs, `@/model` functions and hooks. Where the
 * contract leaves a payload shape open, the guess lives in the FACTORIES block so it is a
 * one-line fix when the real collections land.
 */
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { createIndexer } from '@/indexer'
import {
  applyDerivedTags,
  buildCustomFieldsSchema,
  CustomFieldsError,
  effectiveTags,
  fieldDefinitionSchema,
  setTagOverride,
  toStorageSource,
  validateCustomFields,
} from '@/model'
import { currentOs, localAdapter } from '@/storage'

import { bootPayload, fetchFiles, makeEnv, seedTree } from '../helpers/indexMatchesDisk'

type Target = { relationTo: 'assets' | 'versions' | 'files'; value: string | number }
type Doc = Record<string, unknown> & { id: string | number }
interface Loose {
  create(a: Record<string, unknown>): Promise<Doc>
  update(a: Record<string, unknown>): Promise<Doc>
  find(a: Record<string, unknown>): Promise<{ docs: Doc[] }>
  findByID(a: Record<string, unknown>): Promise<Doc>
  delete(a: Record<string, unknown>): Promise<unknown>
}

let payload: Payload
let L: Loose
let closePayload: () => Promise<void>
let n = 0
const uniq = (p: string) => `${p}-${++n}-${Math.random().toString(36).slice(2, 7)}`
const ident = (p: string) => uniq(p).replace(/-/g, '_')

beforeAll(async () => {
  const booted = await bootPayload()
  payload = booted.payload
  L = payload as unknown as Loose
  closePayload = booted.close
})
afterAll(async () => {
  await closePayload?.()
})

// ------------------------------------------------------------------ FACTORIES (shape guesses)
const mkProject = () => L.create({ collection: 'projects', data: { name: uniq('proj') } })
async function mkAsset(extra: Record<string, unknown> = {}) {
  const project = await mkProject()
  return L.create({ collection: 'assets', data: { name: uniq('asset'), project: project.id, ...extra } })
}
const mkVersion = (asset: Doc, extra: Record<string, unknown> = {}) =>
  L.create({ collection: 'versions', data: { asset: asset.id, ...extra } })
// Every definition a test creates is deleted afterwards, so no test depends on another's leftovers
// (a required definition left on 'assets' would make every later asset create fail).
const createdDefs: (string | number)[] = []
async function mkDef(data: Record<string, unknown>) {
  const d = await L.create({ collection: 'field-definitions', data: { entity: 'assets', label: 'L', required: false, ...data } })
  createdDefs.push(d.id)
  return d
}
afterEach(async () => {
  for (const id of createdDefs.splice(0)) {
    await L.delete({ collection: 'field-definitions', id, overrideAccess: true }).catch(() => undefined)
  }
})
const noteBody = (s: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: s }] }] })
const target = (asset: Doc): Target => ({ relationTo: 'assets', value: asset.id })
// ------------------------------------------------------------------

const asNames = (tags: { name: string }[]) => tags.map((t) => t.name)
async function overrideRows(t: Target) {
  const res = await L.find({ collection: 'tag-overrides', limit: 0, pagination: false, depth: 0, overrideAccess: true })
  return res.docs.filter((d) => {
    const x = d.target as Target
    return x.relationTo === t.relationTo && String(x.value) === String(t.value)
  })
}
const rowsKey = (rows: Doc[]) => JSON.stringify(rows.map((r) => [r.id, r.action, r.reason, r.at]).sort())

describe('tags', () => {
  it('re-analysis keeps overrides', async () => {
    const t = target(await mkAsset())
    await applyDerivedTags(payload, t, 'gltf', ['animated', 'rigged'])
    await setTagOverride(payload, t, 'rigged', 'remove')
    await setTagOverride(payload, t, 'hero', 'add')
    expect(asNames(await effectiveTags(payload, t))).toEqual(['animated', 'hero'])
    const rowsBefore = rowsKey(await overrideRows(t))

    await applyDerivedTags(payload, t, 'gltf', ['animated', 'rigged', 'morphs'])
    const eff = await effectiveTags(payload, t)
    expect(asNames(eff)).toEqual(['animated', 'hero', 'morphs'])
    expect(eff.find((e) => e.name === 'hero')).toMatchObject({ source: 'manual' })
    expect(eff.find((e) => e.name === 'animated')).toMatchObject({ source: 'derived', analyzers: ['gltf'] })
    expect(rowsKey(await overrideRows(t))).toBe(rowsBefore)
  })

  it('a second analyzer does not wipe the first', async () => {
    const t = target(await mkAsset())
    await applyDerivedTags(payload, t, 'gltf', ['animated'])
    await applyDerivedTags(payload, t, 'godot', ['scene'])
    await applyDerivedTags(payload, t, 'godot', ['scene', 'animated'])
    const eff = await effectiveTags(payload, t)
    expect(asNames(eff)).toEqual(['animated', 'scene'])
    expect([...eff.find((e) => e.name === 'animated')!.analyzers].sort()).toEqual(['gltf', 'godot'])
    await applyDerivedTags(payload, t, 'godot', [])
    expect(asNames(await effectiveTags(payload, t))).toEqual(['animated'])
  })

  it('derived tags that disappear drop out, but a manual add of the same tag stays', async () => {
    const t = target(await mkAsset())
    await applyDerivedTags(payload, t, 'gltf', ['skinned', 'morphs'])
    await setTagOverride(payload, t, 'skinned', 'add')
    await applyDerivedTags(payload, t, 'gltf', [])
    const eff = await effectiveTags(payload, t)
    expect(asNames(eff)).toEqual(['skinned'])
    expect(eff[0]).toMatchObject({ source: 'manual', analyzers: [] })
  })

  it('clearing an override with null restores the derived value', async () => {
    const t = target(await mkAsset())
    await applyDerivedTags(payload, t, 'gltf', ['animated', 'rigged'])
    await setTagOverride(payload, t, 'rigged', 'remove')
    expect(asNames(await effectiveTags(payload, t))).toEqual(['animated'])
    await setTagOverride(payload, t, 'rigged', null)
    expect(asNames(await effectiveTags(payload, t))).toEqual(['animated', 'rigged'])
    expect(await overrideRows(t)).toHaveLength(0)
    await setTagOverride(payload, t, 'never-set', null) // clearing nothing must not throw
  })

  it('tag names are case- and whitespace-normalized', async () => {
    const t = target(await mkAsset())
    await applyDerivedTags(payload, t, 'gltf', ['  Animated ', 'RIGGED'])
    await applyDerivedTags(payload, t, 'godot', ['animated'])
    await setTagOverride(payload, t, ' Rigged  ', 'remove')
    const eff = await effectiveTags(payload, t)
    expect(asNames(eff)).toEqual(['animated'])
    expect(eff[0]!.analyzers.length).toBe(2)
  })

  it('keeps only one override per tag and target', async () => {
    const t = target(await mkAsset())
    await setTagOverride(payload, t, 'hero', 'add')
    await setTagOverride(payload, t, 'Hero', 'remove')
    await setTagOverride(payload, t, 'hero', 'remove')
    const rows = await overrideRows(t)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.action).toBe('remove')
  })

  it('effective tags are sorted by name and scoped to the target', async () => {
    const a = target(await mkAsset())
    const b = target(await mkAsset())
    await applyDerivedTags(payload, a, 'gltf', ['zeta', 'alpha', 'mid'])
    await applyDerivedTags(payload, b, 'gltf', ['other'])
    expect(asNames(await effectiveTags(payload, a))).toEqual(['alpha', 'mid', 'zeta'])
    expect(asNames(await effectiveTags(payload, b))).toEqual(['other'])
  })
})

describe('field definitions are validated', () => {
  const ok = { label: 'Poly count', type: 'number' }

  it('accepts a good definition (zod and collection)', async () => {
    expect(fieldDefinitionSchema.safeParse({ entity: 'assets', key: 'polycount', ...ok, required: false }).success).toBe(true)
    expect((await mkDef({ ...ok, key: ident('good') })).id).toBeDefined()
  })

  it.each([
    ['a key with spaces', { key: 'bad key' }],
    ['a key starting with a digit', { key: '1abc' }],
    ['an empty key', { key: '' }],
    ['an unknown type', { type: 'colour' }],
    ['a select with no options', { type: 'select', options: [] }],
    ['options on a non-select', { type: 'number', options: ['a', 'b'] }],
  ])('rejects %s', async (_name, patch) => {
    const data = { entity: 'assets', ...ok, key: ident('k'), required: false, ...patch }
    expect(fieldDefinitionSchema.safeParse(data).success).toBe(false)
    await expect(mkDef({ ...ok, key: ident('k'), ...patch })).rejects.toThrow()
  })

  it('rejects a duplicate key on the same entity but allows it on another entity', async () => {
    const key = ident('dup')
    await mkDef({ key, label: 'A', type: 'text' })
    await expect(mkDef({ key, label: 'B', type: 'text' })).rejects.toThrow()
    await expect(mkDef({ key, label: 'C', type: 'text', entity: 'tasks' })).resolves.toBeTruthy()
  })

  it('buildCustomFieldsSchema rejects duplicate keys too', () => {
    const d = { entity: 'assets', key: 'x', label: 'X', type: 'text', required: false }
    expect(() => buildCustomFieldsSchema([d, d] as never)).toThrow()
  })
})

describe('custom field values', () => {
  type Keys = Record<'name' | 'poly' | 'shipped' | 'status' | 'ref' | 'due', string>
  async function setupDefs(): Promise<Keys> {
    const k: Keys = { name: ident('nick'), poly: ident('poly'), shipped: ident('shipped'), status: ident('status'), ref: ident('ref'), due: ident('due') }
    await mkDef({ key: k.name, label: 'Nick', type: 'text', required: true })
    await mkDef({ key: k.poly, label: 'Polys', type: 'number' })
    await mkDef({ key: k.shipped, label: 'Shipped', type: 'boolean' })
    await mkDef({ key: k.status, label: 'Status', type: 'select', options: ['wip', 'final'] })
    await mkDef({ key: k.ref, label: 'Ref', type: 'url' })
    await mkDef({ key: k.due, label: 'Due', type: 'date' })
    return k
  }
  const good = (k: Keys): Record<string, unknown> => ({
    [k.name]: 'Hero', [k.poly]: 1200, [k.shipped]: true, [k.status]: 'wip', [k.ref]: 'https://example.com/ref', [k.due]: '2026-12-01',
  })

  const withAll = (k: Keys) => good(k)

  it('valid values save and read back', async () => {
    const k = await setupDefs()
    const values = withAll(k)
    await validateCustomFields(payload, 'assets', values) // must not throw
    const created = await mkAsset({ customFields: values })
    const read = await L.findByID({ collection: 'assets', id: created.id })
    expect(read.customFields).toMatchObject({ [k.name]: 'Hero', [k.poly]: 1200, [k.shipped]: true, [k.status]: 'wip' })
  })

  it.each([
    ['an unknown key', (k: Keys, v: Record<string, unknown>) => ({ ...v, nope: 1 })],
    ['a missing required field', (k: Keys, v: Record<string, unknown>) => { const c = { ...v }; delete c[k.name]; return c }],
    ['a wrong type (number as text)', (k: Keys, v: Record<string, unknown>) => ({ ...v, [k.poly]: 'many' })],
    ['a wrong type (boolean)', (k: Keys, v: Record<string, unknown>) => ({ ...v, [k.shipped]: 'yes' })],
    ['a select value not in options', (k: Keys, v: Record<string, unknown>) => ({ ...v, [k.status]: 'archived' })],
    ['a bad url', (k: Keys, v: Record<string, unknown>) => ({ ...v, [k.ref]: 'not a url' })],
    ['a bad date', (k: Keys, v: Record<string, unknown>) => ({ ...v, [k.due]: '2026-13-45' })],
  ])('rejects %s', async (_n, mutate) => {
    const k = await setupDefs()
    const goodValues = withAll(k)
    const bad = mutate(k, goodValues)
    await expect(validateCustomFields(payload, 'assets', bad)).rejects.toBeInstanceOf(CustomFieldsError)
    await expect(mkAsset({ customFields: bad })).rejects.toThrow() // beforeValidate hook on create
    const existing = await mkAsset({ customFields: goodValues })
    if (_n === 'a missing required field') {
      // Updates merge stored values under incoming ones, so omitting a stored required key is fine.
      await expect(L.update({ collection: 'assets', id: existing.id, data: { customFields: bad } })).resolves.toBeTruthy()
    } else {
      await expect(
        L.update({ collection: 'assets', id: existing.id, data: { customFields: bad } }), // and on update
      ).rejects.toThrow()
    }
    const reread = await L.findByID({ collection: 'assets', id: existing.id })
    expect(reread.customFields).toMatchObject({ [k.name]: 'Hero' }) // the bad update left it alone
  })
})

describe('required fields added later', () => {
  async function addRequired() {
    const key = ident('req')
    await mkDef({ key, label: 'Required later', type: 'text', required: true })
    return key
  }

  it('do not block an update that does not send customFields', async () => {
    const asset = await mkAsset() // exists before the field does
    await addRequired()
    const renamed = uniq('renamed')
    const updated = await L.update({ collection: 'assets', id: asset.id, data: { name: renamed } })
    expect(updated.name).toBe(renamed)
  })

  it('an update that sends customFields must satisfy the required field', async () => {
    const asset = await mkAsset()
    const key = await addRequired()
    await expect(L.update({ collection: 'assets', id: asset.id, data: { customFields: {} } })).rejects.toThrow()
    const saved = await L.update({ collection: 'assets', id: asset.id, data: { customFields: { [key]: 'ok' } } })
    expect(saved.customFields).toMatchObject({ [key]: 'ok' })
    expect((await L.findByID({ collection: 'assets', id: asset.id })).customFields).toMatchObject({ [key]: 'ok' })
  })

  it('a create without the required field still throws', async () => {
    const key = await addRequired()
    await expect(mkAsset()).rejects.toThrow()
    await expect(mkAsset({ customFields: {} })).rejects.toThrow()
    await expect(mkAsset({ customFields: { [key]: 'ok' } })).resolves.toBeTruthy()
  })
})

describe('versions', () => {
  it('numbers go 1, 2, 3 per asset, independently', async () => {
    const a = await mkAsset()
    const b = await mkAsset()
    const nums = async (asset: Doc, count: number) => {
      const out: unknown[] = []
      for (let i = 0; i < count; i++) out.push((await mkVersion(asset)).number)
      return out
    }
    expect(await nums(a, 2)).toEqual([1, 2])
    expect(await nums(b, 1)).toEqual([1])
    expect(await nums(a, 1)).toEqual([3])
    expect(await nums(b, 2)).toEqual([2, 3])
  })

  it('a caller cannot choose a number that collides', async () => {
    const a = await mkAsset()
    await mkVersion(a)
    const v2 = await mkVersion(a, { number: 1 })
    expect(v2.number).toBe(2)
  })
})

describe('notes', () => {
  const mkNote = (data: Record<string, unknown>) =>
    L.create({ collection: 'notes', data: { body: noteBody('hello'), ...data } })

  it('threads replies and inherits the target', async () => {
    const asset = await mkAsset()
    const root = await mkNote({ target: target(asset) })
    const r1 = await mkNote({ parent: root.id })
    const r2 = await mkNote({ parent: r1.id, body: noteBody('nested') })
    for (const r of [r1, r2]) {
      const read = await L.findByID({ collection: 'notes', id: r.id, depth: 0 })
      expect(read.target).toMatchObject({ relationTo: 'assets', value: asset.id })
      expect(read.parent).toBeDefined()
    }
    const replies = await L.find({ collection: 'notes', where: { parent: { equals: root.id } }, depth: 0 })
    expect(replies.docs.map((d) => d.id)).toEqual([r1.id])
  })

  it('rejects a root note with no target', async () => {
    await expect(mkNote({})).rejects.toThrow()
  })
})

describe('folder sources', () => {
  it('toStorageSource works with the step-3 indexer (files get sourceId = doc id)', async () => {
    const env = makeEnv('model-src')
    try {
      const files = seedTree(env.root)
      const doc = await L.create({
        collection: 'folder-sources',
        data: { name: uniq('src'), mappings: { [currentOs()]: env.root }, caseSensitive: 'auto' },
      })
      const source = toStorageSource(doc as never)
      expect(source.id).toBe(String(doc.id))
      const indexer = createIndexer({ payload, adapter: localAdapter, source, watchMode: 'off' })
      const r = await indexer.reconcile()
      expect(r.guarded).toBeFalsy()
      const recs = await fetchFiles(payload, String(doc.id))
      expect(recs).toHaveLength(Object.keys(files).length)
      expect(recs.every((x) => x.sourceId === String(doc.id) && x.status === 'present')).toBe(true)
    } finally {
      env.cleanup()
    }
  })
})

describe('derived data is not writable from outside', () => {
  it('POST to tag-assignments is refused through the access layer', async () => {
    const t = target(await mkAsset())
    await applyDerivedTags(payload, t, 'gltf', ['animated'])
    const tag = (await L.find({ collection: 'tags', where: { name: { equals: 'animated' } }, depth: 0 })).docs[0]!
    await expect(
      L.create({
        collection: 'tag-assignments',
        data: { tag: tag.id, target: t, analyzer: 'evil', analyzedAt: new Date().toISOString() },
        overrideAccess: false,
      }),
    ).rejects.toThrow()
    const rows = await L.find({ collection: 'tag-assignments', depth: 0, limit: 0, pagination: false, overrideAccess: true })
    expect(rows.docs.some((d) => d.analyzer === 'evil')).toBe(false)
    // and an existing derived row cannot be edited from outside either
    const mine = rows.docs.find((d) => d.analyzer === 'gltf')!
    await expect(
      L.update({ collection: 'tag-assignments', id: mine.id, data: { analyzer: 'evil' }, overrideAccess: false }),
    ).rejects.toThrow()
  })
})
