import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, countFinds, mkAsset, mkFile, mkFiles, mkVersion, tempDb } from '../helpers/reviewFixtures'
import { perfBudget } from '../helpers/perfBudget'

tempDb('gg-filters-')
let payload: Payload
let model: typeof import('@/model')

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Group = import('@/model').FilterGroup
const G = (mode: 'all' | 'any', ...clauses: [string, string, string][]): Group =>
  ({ mode, clauses: clauses.map(([field, op, value]) => ({ field, op, value })) }) as Group

const file = {
  id: 1,
  name: 'Hero_Body.GLB',
  relPath: 'Characters/Hero/Hero_Body.GLB',
  assetType: 'gltf',
  class: 'asset',
  status: 'present',
  sourceId: '7',
}

describe('filterGroupSchema', () => {
  const ok = (g: unknown) => model.filterGroupSchema.safeParse(g).success

  it('accepts a valid group, and the empty group', () => {
    expect(ok(G('all'))).toBe(true)
    expect(ok(G('any', ['name', 'contains', 'hero'], ['tag', 'is-not', 'animated']))).toBe(true)
  })
  it('limits: at most 20 clauses, one level, values 1 to 200 characters', () => {
    const clause: [string, string, string] = ['name', 'contains', 'x']
    expect(ok(G('all', ...Array.from({ length: 20 }, () => clause)))).toBe(true)
    expect(ok(G('all', ...Array.from({ length: 21 }, () => clause)))).toBe(false)
    expect(ok(G('all', ['name', 'contains', '']))).toBe(false)
    expect(ok(G('all', ['name', 'contains', 'x'.repeat(200)]))).toBe(true)
    expect(ok(G('all', ['name', 'contains', 'x'.repeat(201)]))).toBe(false)
    expect(ok({ mode: 'all', clauses: [{ mode: 'any', clauses: [] }] })).toBe(false) // no nesting
  })
  it('rejects unknown modes, fields, ops, extra keys and non-objects', () => {
    expect(ok({ mode: 'none', clauses: [] })).toBe(false)
    expect(ok(G('all', ['colour', 'is', 'red']))).toBe(false)
    expect(ok(G('all', ['name', 'starts-with', 'x']))).toBe(false)
    expect(ok({ mode: 'all', clauses: [], extra: 1 })).toBe(false)
    expect(ok({ mode: 'all', clauses: [{ field: 'name', op: 'is', value: 'x', extra: 1 }] })).toBe(false)
    for (const bad of [null, undefined, 'all', [], 5, { clauses: [] }, { mode: 'all' }]) expect(ok(bad)).toBe(false)
  })
  it('published and review: is / is-not take only their own values, contains / not-contains take any text', () => {
    expect(ok(G('all', ['published', 'is', 'yes']))).toBe(true)
    expect(ok(G('all', ['published', 'is-not', 'changed']))).toBe(true)
    expect(ok(G('all', ['published', 'is', 'no']))).toBe(false)
    expect(ok(G('all', ['published', 'contains', 'chang']))).toBe(true)
    expect(ok(G('all', ['published', 'not-contains', 'yes']))).toBe(true)
    expect(ok(G('all', ['review', 'is', 'needs-changes']))).toBe(true)
    expect(ok(G('all', ['review', 'is-not', 'none']))).toBe(true)
    expect(ok(G('all', ['review', 'is', 'rejected']))).toBe(false)
    expect(ok(G('all', ['review', 'contains', 'approv']))).toBe(true)
    expect(ok(G('all', ['review', 'not-contains', 'approved']))).toBe(true)
  })
})

describe('matchesFilter: every field and operator', () => {
  const m = (g: Group, extra: Record<string, unknown> = {}) => model.matchesFilter({ ...file, ...extra } as never, g)

  it.each([
    ['name', 'Hero_Body.GLB', 'hero_body.glb', 'body', 'nothing'],
    ['path', 'Characters/Hero/Hero_Body.GLB', 'characters/hero/hero_body.glb', 'hero/hero_', 'enemies'],
    ['type', 'gltf', 'GLTF', 'glt', 'png'],
    ['class', 'asset', 'ASSET', 'sse', 'code'],
    ['status', 'present', 'Present', 'resen', 'missing'],
    ['source', '7', '7', '7', '8'],
  ])('%s', (field, exact, exactDifferentCase, substring, miss) => {
    expect(m(G('all', [field, 'is', exact]))).toBe(true)
    expect(m(G('all', [field, 'is', exactDifferentCase]))).toBe(true) // case-insensitive
    expect(m(G('all', [field, 'is', miss]))).toBe(false)
    expect(m(G('all', [field, 'is', substring]))).toBe(substring === exact) // `is` is not substring
    expect(m(G('all', [field, 'is-not', miss]))).toBe(true)
    expect(m(G('all', [field, 'is-not', exact]))).toBe(false)
    expect(m(G('all', [field, 'contains', substring.toUpperCase()]))).toBe(true)
    expect(m(G('all', [field, 'contains', miss]))).toBe(false)
    expect(m(G('all', [field, 'not-contains', miss]))).toBe(true)
    expect(m(G('all', [field, 'not-contains', substring]))).toBe(false)
  })

  it('missing optional fields behave as empty text', () => {
    const bare = { id: 2, name: 'a', relPath: 'a' }
    expect(model.matchesFilter(bare as never, G('all', ['type', 'is', 'gltf']))).toBe(false)
    expect(model.matchesFilter(bare as never, G('all', ['type', 'is-not', 'gltf']))).toBe(true)
    expect(model.matchesFilter(bare as never, G('all', ['source', 'not-contains', '7']))).toBe(true)
  })

  it('tag: is, contains and their negations work on any tag; no tags means no match for the positive forms', () => {
    const tags = ['animated', 'skinned']
    expect(m(G('all', ['tag', 'is', 'Animated']), { tags })).toBe(true)
    expect(m(G('all', ['tag', 'is', 'anim']), { tags })).toBe(false)
    expect(m(G('all', ['tag', 'contains', 'anim']), { tags })).toBe(true)
    expect(m(G('all', ['tag', 'is-not', 'animated']), { tags })).toBe(false) // it has the tag
    expect(m(G('all', ['tag', 'is-not', 'alpha']), { tags })).toBe(true)
    expect(m(G('all', ['tag', 'not-contains', 'skin']), { tags })).toBe(false)
    expect(m(G('all', ['tag', 'is', 'animated']), { tags: [] })).toBe(false)
    expect(m(G('all', ['tag', 'is-not', 'animated']), { tags: [] })).toBe(true)
    expect(m(G('all', ['tag', 'is', 'animated']))).toBe(false) // facts not loaded: no tags
  })

  it('review: is / is-not, and files in no version are "none"', () => {
    expect(m(G('all', ['review', 'is', 'approved']), { review: 'approved' })).toBe(true)
    expect(m(G('all', ['review', 'is', 'approved']), { review: 'pending' })).toBe(false)
    expect(m(G('all', ['review', 'is-not', 'approved']), { review: 'pending' })).toBe(true)
    expect(m(G('all', ['review', 'is', 'none']), {})).toBe(true)
    expect(m(G('all', ['review', 'is', 'none']), { review: 'none' })).toBe(true)
    expect(m(G('all', ['review', 'is-not', 'none']), { review: 'needs-changes' })).toBe(true)
  })

  it('files in no version (unreviewed): no positive test matches, every "not" form does', () => {
    const unreviewed = {} // no facts: in no version
    const none = { review: 'none' as const }
    for (const facts of [unreviewed, none]) {
      for (const status of ['pending', 'needs-changes', 'approved']) {
        expect(m(G('all', ['review', 'is', status]), facts), `is ${status}`).toBe(false)
        expect(m(G('all', ['review', 'is-not', status]), facts), `is-not ${status}`).toBe(true)
      }
      expect(m(G('all', ['review', 'contains', 'pend']), facts)).toBe(false)
      expect(m(G('all', ['review', 'contains', 'none']), facts)).toBe(false) // never matches an unreviewed file
      expect(m(G('all', ['review', 'not-contains', 'pend']), facts)).toBe(true)
      expect(m(G('all', ['review', 'not-contains', 'none']), facts)).toBe(true)
      expect(m(G('all', ['review', 'is', 'none']), facts)).toBe(true) // the explicit way to ask for them
    }
  })

  it('reviewed files: contains and not-contains work on the status text', () => {
    expect(m(G('all', ['review', 'contains', 'CHANGES']), { review: 'needs-changes' })).toBe(true)
    expect(m(G('all', ['review', 'contains', 'approv']), { review: 'needs-changes' })).toBe(false)
    expect(m(G('all', ['review', 'not-contains', 'approv']), { review: 'needs-changes' })).toBe(true)
    expect(m(G('all', ['review', 'not-contains', 'changes']), { review: 'needs-changes' })).toBe(false)
  })

  it('never-published files follow the same pattern: no positive test matches, every "not" form does', () => {
    for (const facts of [{}, { published: 'no' as const }]) {
      expect(m(G('all', ['published', 'is', 'yes']), facts)).toBe(false)
      expect(m(G('all', ['published', 'is', 'changed']), facts)).toBe(false)
      expect(m(G('all', ['published', 'is-not', 'yes']), facts)).toBe(true)
      expect(m(G('all', ['published', 'is-not', 'changed']), facts)).toBe(true)
      expect(m(G('all', ['published', 'contains', 'yes']), facts)).toBe(false)
      expect(m(G('all', ['published', 'contains', 'no']), facts)).toBe(false)
      expect(m(G('all', ['published', 'not-contains', 'yes']), facts)).toBe(true)
    }
    expect(m(G('all', ['published', 'contains', 'chang']), { published: 'changed' })).toBe(true)
    expect(m(G('all', ['published', 'not-contains', 'chang']), { published: 'yes' })).toBe(true)
    expect(m(G('all', ['published', 'not-contains', 'yes']), { published: 'yes' })).toBe(false)
  })

  it('the same holds when the facts come from the database, in both strategies', async () => {
    const asset = await mkAsset(payload)
    const [reviewed, unreviewed] = await mkFiles(payload, 2)
    const v = await mkVersion(payload, asset.id, [reviewed.id])
    await model.setReviewStatus(payload, v.id, 'approved')
    const both = [reviewed, unreviewed].map((f) => ({ id: f.id, name: f.name, relPath: f.relPath }))
    for (const strategy of ['batched', 'bulk'] as const) {
      const ids = async (g: Group) => (await model.filterFiles(payload, both, g, { strategy })).map((f) => f.id).sort()
      expect(await ids(G('all', ['review', 'is', 'approved']))).toEqual([reviewed.id])
      expect(await ids(G('all', ['review', 'is-not', 'approved']))).toEqual([unreviewed.id])
      expect(await ids(G('all', ['review', 'contains', 'approv']))).toEqual([reviewed.id])
      expect(await ids(G('all', ['review', 'not-contains', 'approv']))).toEqual([unreviewed.id])
      expect(await ids(G('all', ['review', 'is', 'none']))).toEqual([unreviewed.id])
      expect(await ids(G('all', ['published', 'not-contains', 'yes']))).toEqual([reviewed.id, unreviewed.id].sort())
    }
  })

  it('published: yes means published at all, changed means published and changed since', () => {
    for (const [p, isYes, isChanged] of [['no', false, false], ['yes', true, false], ['changed', true, true]] as const) {
      expect(m(G('all', ['published', 'is', 'yes']), { published: p }), `${p} is yes`).toBe(isYes)
      expect(m(G('all', ['published', 'is-not', 'yes']), { published: p }), `${p} is-not yes`).toBe(!isYes)
      expect(m(G('all', ['published', 'is', 'changed']), { published: p }), `${p} is changed`).toBe(isChanged)
      expect(m(G('all', ['published', 'is-not', 'changed']), { published: p }), `${p} is-not changed`).toBe(!isChanged)
    }
    expect(m(G('all', ['published', 'is', 'yes']))).toBe(false) // facts not loaded: not published
  })

  it('all needs every clause, any needs one, the empty group matches everything', () => {
    const yes: [string, string, string] = ['name', 'contains', 'hero']
    const no: [string, string, string] = ['name', 'contains', 'zzz']
    expect(m(G('all', yes, yes))).toBe(true)
    expect(m(G('all', yes, no))).toBe(false)
    expect(m(G('any', no, yes))).toBe(true)
    expect(m(G('any', no, no))).toBe(false)
    expect(m(G('all'))).toBe(true)
    expect(m(G('any'))).toBe(true)
    // a "not" clause inside any: matches when the not-clause holds even if the other fails
    expect(m(G('any', no, ['type', 'is-not', 'png']))).toBe(true)
  })

  it('treats values as text, not as patterns', () => {
    for (const v of ['.*', '[', '(', '\\', '%', 'a|b', '*']) {
      expect(m(G('all', ['name', 'contains', v]))).toBe(false)
      expect(m(G('all', ['name', 'not-contains', v]))).toBe(true)
    }
    expect(model.matchesFilter({ ...file, name: 'a.*b (1).png' } as never, G('all', ['name', 'contains', '.*b (']))).toBe(true)
  })
})

describe('filterFiles: facts come from the database, in batches', () => {
  async function library() {
    const asset = await mkAsset(payload)
    const [animated, plain, approvedOnly, published, changed, lonely] = await mkFiles(payload, 6)
    const v1 = await mkVersion(payload, asset.id, [animated.id, plain.id, published.id, changed.id])
    const v2 = await mkVersion(payload, asset.id, [approvedOnly.id])
    await model.setReviewStatus(payload, v1.id, 'needs-changes')
    await model.setReviewStatus(payload, v2.id, 'approved')
    await model.applyDerivedTags(payload, { relationTo: 'files', value: animated.id }, 'gltf', ['animated', 'skinned'])
    await model.applyDerivedTags(payload, { relationTo: 'files', value: plain.id }, 'gltf', ['textured'])
    await model.setTagOverride(payload, { relationTo: 'files', value: plain.id }, 'animated', 'add') // manual add
    await model.setTagOverride(payload, { relationTo: 'files', value: animated.id }, 'skinned', 'remove')
    await model.publishFile(payload, { versionId: v1.id, fileId: published.id })
    await model.publishFile(payload, { versionId: v1.id, fileId: changed.id })
    await payload.update({ collection: 'files', id: changed.id, data: { checksum: `sha256:${'f'.repeat(64)}` } })
    const all = (await payload.find({ collection: 'files', where: { id: { in: [animated.id, plain.id, approvedOnly.id, published.id, changed.id, lonely.id] } }, limit: 0, pagination: false, depth: 0 })).docs
    const name = (id: number | string) => all.find((f) => f.id === id)!.name
    return { all, ids: { animated: animated.id, plain: plain.id, approvedOnly: approvedOnly.id, published: published.id, changed: changed.id, lonely: lonely.id }, name }
  }
  const idsOf = (files: { id: number | string }[]) => files.map((f) => f.id).sort()

  it('tags use effective tags (derived, manual adds, removals)', async () => {
    const { all, ids } = await library()
    expect(idsOf(await model.filterFiles(payload, all, G('all', ['tag', 'is', 'animated'])))).toEqual([ids.animated, ids.plain].sort())
    expect(idsOf(await model.filterFiles(payload, all, G('all', ['tag', 'is', 'skinned'])))).toEqual([]) // removed by the user
    expect(idsOf(await model.filterFiles(payload, all, G('all', ['tag', 'contains', 'text'])))).toEqual([ids.plain])
  })

  it('review: the newest version decides, and files in no version are none', async () => {
    const { all, ids } = await library()
    expect(idsOf(await model.filterFiles(payload, all, G('all', ['review', 'is', 'approved'])))).toEqual([ids.approvedOnly])
    expect(idsOf(await model.filterFiles(payload, all, G('all', ['review', 'is', 'needs-changes'])))).toEqual([ids.animated, ids.plain, ids.published, ids.changed].sort())
    expect(idsOf(await model.filterFiles(payload, all, G('all', ['review', 'is', 'none'])))).toEqual([ids.lonely])
  })

  it('published: yes, changed, and their negations', async () => {
    const { all, ids } = await library()
    expect(idsOf(await model.filterFiles(payload, all, G('all', ['published', 'is', 'yes'])))).toEqual([ids.published, ids.changed].sort())
    expect(idsOf(await model.filterFiles(payload, all, G('all', ['published', 'is', 'changed'])))).toEqual([ids.changed])
    expect(idsOf(await model.filterFiles(payload, all, G('all', ['published', 'is-not', 'yes'])))).toEqual([ids.animated, ids.plain, ids.approvedOnly, ids.lonely].sort())
  })

  it('combines fields: three chips with any and a not', async () => {
    const { all, ids } = await library()
    const group = G('any', ['tag', 'is', 'animated'], ['review', 'is', 'approved'], ['published', 'is-not', 'yes'])
    // animated|plain (tag), approvedOnly (review), animated|plain|approvedOnly|lonely (not published)
    expect(idsOf(await model.filterFiles(payload, all, group))).toEqual([ids.animated, ids.plain, ids.approvedOnly, ids.lonely].sort())
    const strict = G('all', ['tag', 'is', 'animated'], ['review', 'is-not', 'approved'], ['published', 'is-not', 'yes'])
    expect(idsOf(await model.filterFiles(payload, all, strict))).toEqual([ids.animated, ids.plain].sort())
  })

  it('the bulk strategy gives exactly the same answer as the batched one, for every field', async () => {
    const { all } = await library()
    for (const group of [
      G('all', ['tag', 'is', 'animated']),
      G('all', ['tag', 'contains', 'ani'], ['tag', 'is-not', 'textured']),
      G('any', ['tag', 'is', 'skinned'], ['review', 'is', 'approved']),
      G('all', ['review', 'is', 'needs-changes'], ['published', 'is-not', 'changed']),
      G('any', ['published', 'is', 'yes'], ['review', 'is', 'none']),
      G('any', ['published', 'is', 'changed'], ['tag', 'not-contains', 'anim']),
    ]) {
      const bulk = idsOf(await model.filterFiles(payload, all, group, { strategy: 'bulk' }))
      const batched = idsOf(await model.filterFiles(payload, all, group, { strategy: 'batched' }))
      expect(bulk, JSON.stringify(group)).toEqual(batched)
    }
  })

  it('an empty group returns everything without touching the database', async () => {
    const { all } = await library()
    const { result, finds } = await countFinds(payload, () => model.filterFiles(payload, all, G('all')))
    expect(result).toHaveLength(all.length)
    expect(finds).toEqual({})
  })

  it('plain-field groups never query; other groups load only the facts they use, in batches', async () => {
    const { all } = await library()
    const plain = await countFinds(payload, () => model.filterFiles(payload, all, G('all', ['name', 'contains', 'file'], ['class', 'is', 'asset'])))
    expect(plain.finds).toEqual({})
    const tagsOnly = await countFinds(payload, () => model.filterFiles(payload, all, G('all', ['tag', 'is', 'animated'])))
    expect(Object.keys(tagsOnly.finds).sort()).toEqual(['tag-assignments', 'tag-overrides', 'tags'])
    const reviewOnly = await countFinds(payload, () => model.filterFiles(payload, all, G('all', ['review', 'is', 'none'])))
    expect(Object.keys(reviewOnly.finds)).toEqual(['versions'])
  })

  it('never queries per file: batched costs one query per 400 files, bulk a fixed few', async () => {
    const many = Array.from({ length: 3000 }, (_, i) => ({ id: 700000 + i, name: `f${i}.glb`, relPath: `d/f${i}.glb`, assetType: 'gltf', class: 'asset', status: 'present', sourceId: '1' }))
    const group = G('all', ['tag', 'is', 'animated'], ['review', 'is-not', 'approved'], ['published', 'is-not', 'yes'])
    const batched = await countFinds(payload, () => model.filterFiles(payload, many, group, { strategy: 'batched' }))
    expect(batched.result).toEqual([]) // nothing has the tag
    const chunks = Math.ceil(many.length / 400) // 8
    expect(batched.finds['tag-assignments']).toBe(chunks)
    expect(batched.finds['tag-overrides']).toBe(chunks)
    expect(batched.finds.versions).toBe(chunks)
    expect(batched.finds.publishes).toBe(chunks)
    // Bulk (the default above 400 files): the same answer in a handful of queries, however many files.
    const bulk = await countFinds(payload, () => model.filterFiles(payload, many, group))
    expect(bulk.result).toEqual([])
    expect(bulk.finds.versions).toBe(1)
    expect(bulk.finds.publishes).toBe(1)
    expect(Object.values(bulk.finds).reduce((x, y) => x + y, 0)).toBeLessThanOrEqual(6)
  })

  it('50,000 in-memory evaluations are fast', () => {
    const files = Array.from({ length: 50_000 }, (_, i) => ({
      id: i, name: `Asset_${i}.glb`, relPath: `a/b/Asset_${i}.glb`, assetType: 'gltf', class: 'asset', status: 'present', sourceId: '1',
      tags: i % 3 ? ['animated'] : [], review: 'pending' as const, published: 'no' as const,
    }))
    const group = G('all', ['name', 'contains', 'asset_4'], ['tag', 'is', 'animated'], ['review', 'is-not', 'approved'], ['published', 'is-not', 'yes'])
    const t = performance.now()
    const hits = files.filter((f) => model.matchesFilter(f, group))
    expect(performance.now() - t).toBeLessThan(perfBudget(1000))
    expect(hits.length).toBeGreaterThan(0)
  })
})
