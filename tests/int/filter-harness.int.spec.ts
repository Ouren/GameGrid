/**
 * Tests Wave 3A Scoped Filter Harness (`readScopedFilter`/`writeScopedFilter`, `cleanViews`
 * cross-scope limits) and Unified Version Query Builder (`buildVersionsWhere`).
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { filterGroupSchema, MAX_FILTER_CLAUSES } from '@/model/filterSchema'
import { buildVersionsWhere } from '@/model/versionQuery'
import { cleanViews, MAX_VIEWS, readFilter, readScopedFilter, readTaskFilter, writeScopedFilter } from '@/prefs/filterState'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

describe('readScopedFilter / writeScopedFilter / cleanViews', () => {
  it('round-trips arbitrary clauses with colons, drops invalid clauses, and enforces maxClauses', () => {
    const params = new URLSearchParams()
    const group = {
      mode: 'any' as const,
      clauses: [
        { field: 'tag' as const, op: 'is' as const, value: 'a:b:c' },
        { field: 'path' as const, op: 'contains' as const, value: 'chars/hero' },
      ],
    }
    writeScopedFilter(params, group)
    expect(readScopedFilter(new URLSearchParams(params.toString()), filterGroupSchema)).toEqual(group)
    expect(readFilter(new URLSearchParams(params.toString()))).toEqual(group)

    // Invalid clauses are dropped silently without discarding valid ones
    const dirty = new URLSearchParams('c=bad&c=tag:is:ok&c=review:is:unknown&mode=any')
    expect(readFilter(dirty)).toEqual({
      mode: 'any',
      clauses: [{ field: 'tag', op: 'is', value: 'ok' }],
    })

    // Over MAX_FILTER_CLAUSES is capped cleanly
    const over = new URLSearchParams()
    for (let i = 0; i < MAX_FILTER_CLAUSES + 5; i++) {
      over.append('c', `tag:is:t${i}`)
    }
    expect(readScopedFilter(over, filterGroupSchema).clauses).toHaveLength(MAX_FILTER_CLAUSES)

    // Task filter delegates to the same codec
    const taskParams = new URLSearchParams('c=status:is:in-progress&c=bogus:is:1')
    expect(readTaskFilter(taskParams)).toEqual({
      mode: 'all',
      clauses: [{ field: 'status', op: 'is', value: 'in-progress' }],
    })
  })

  it('keeps views across scopes within combined MAX_VIEWS and deduplicates names per scope', () => {
    const fileView = (name: string) => ({
      id: `f-${name}`,
      name,
      layout: 'grid',
      sort: { key: 'name', dir: 'asc' },
      filters: { mode: 'all', clauses: [] },
    })
    const taskView = (name: string) => ({
      scope: 'tasks',
      id: `t-${name}`,
      name,
      layout: 'list',
      sort: { key: 'updated', dir: 'desc' },
      filters: { mode: 'all', clauses: [] },
    })

    // Same name in different scopes is allowed; duplicate case within same scope is dropped
    const cleaned = cleanViews([fileView('Mine'), fileView('mine'), taskView('Mine')])
    expect(cleaned.map((v) => v.id)).toEqual(['f-Mine', 't-Mine'])

    const many = [
      ...Array.from({ length: 30 }, (_, i) => fileView(`f${i}`)),
      ...Array.from({ length: 30 }, (_, i) => taskView(`t${i}`)),
    ]
    expect(cleanViews(many)).toHaveLength(MAX_VIEWS)
  })
})

tempDb('gg-filter-harness-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

describe('buildVersionsWhere (Payload SQLite)', () => {
  it('filters versions by project, review status, asset name, assetType, and preserves empty matches', async () => {
    const proj = await payload.create({ collection: 'projects', data: { name: 'VQueryProj' } })
    const otherProj = await payload.create({ collection: 'projects', data: { name: 'OtherProj' } })

    const hero = await payload.create({
      collection: 'assets',
      data: { project: proj.id, name: 'HeroKnight', assetType: 'character', status: 'todo' },
    })
    const crate = await payload.create({
      collection: 'assets',
      data: { project: proj.id, name: 'WoodenCrate', assetType: 'prop', status: 'todo' },
    })
    const alien = await payload.create({
      collection: 'assets',
      data: { project: otherProj.id, name: 'HeroAlien', assetType: 'character', status: 'todo' },
    })

    const f1 = await mkFile(payload)
    const f2 = await mkFile(payload)
    const f3 = await mkFile(payload)

    const vHero = await mkVersion(payload, hero.id, [f1.id], { reviewStatus: 'approved' })
    await mkVersion(payload, crate.id, [f2.id], { reviewStatus: 'pending' })
    await mkVersion(payload, alien.id, [f3.id], { reviewStatus: 'approved' })

    const badReview = await buildVersionsWhere(payload, { projectId: proj.id, review: 'bogus' })
    expect(badReview.empty).toBe(true)
    expect(badReview.error).toBe('Unknown review status.')

    const unmatchedQ = await buildVersionsWhere(payload, { projectId: proj.id, q: 'DoesNotExist' })
    expect(unmatchedQ.empty).toBe(true)
    expect(unmatchedQ.where).toBeNull()

    const byType = await buildVersionsWhere(payload, { projectId: proj.id, assetType: 'character', review: 'approved' })
    expect(byType.empty).toBe(false)
    const found = await payload.find({ collection: 'versions', where: byType.where!, depth: 0 })
    expect(found.docs.map((d) => Number(d.id))).toEqual([Number(vHero.id)])
  })
})
