/**
 * The contract's scale target: whole-library filters on tag, review and published at 50,000 files.
 * The library is built with plain SQL inserts (50k payload.create calls would take minutes); the
 * code under test reads it back through the same model functions the browser uses.
 */
import fs from 'fs'
import path from 'path'
import type { Client } from '@libsql/client'
import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, fastestOf, mkAsset, tempDb } from '../helpers/reviewFixtures'
import { perfBudget } from '../helpers/perfBudget'


tempDb('gg-filterscale-')
const N = 50_000
const VERSIONS = 60
let payload: Payload
let client: Client
let model: typeof import('@/model')
let files: { id: number; name: string; relPath: string; assetType: string; class: string; status: string; sourceId: string }[]
let animatedTag: number

const now = new Date().toISOString()

async function insertMany(table: string, cols: string[], rows: unknown[][]) {
  const sql = `insert into ${table} (${cols.join(',')}) values (${cols.map(() => '?').join(',')})`
  for (let i = 0; i < rows.length; i += 1000) {
    await client.batch(
      rows.slice(i, i + 1000).map((args) => ({ sql, args: args as never })),
      'write',
    )
  }
}

async function columns(table: string): Promise<string[]> {
  return (await client.execute(`pragma table_info(${table})`)).rows.map((r) => String(r.name))
}

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
  client = (payload.db as unknown as { client: Client }).client

  // The raw inserts below name columns directly: fail with a readable message if the schema moved.
  for (const [table, cols] of Object.entries({
    files: ['source_id', 'rel_path', 'identity_key', 'name', 'ext', 'kind', 'class', 'asset_type', 'size', 'mtime_ms', 'checksum', 'status', 'first_seen_at', 'last_seen_at', 'updated_at', 'created_at'],
    tag_assignments: ['tag_id', 'target_key', 'analyzer', 'analyzed_at', 'updated_at', 'created_at'],
    tag_overrides: ['tag_id', 'target_key', 'action', 'updated_at', 'created_at'],
    publishes: ['version_id', 'file_id', 'published_at', 'checksum_at_publish', 'status', 'updated_at', 'created_at'],
  })) {
    const have = await columns(table)
    for (const c of cols) if (!have.includes(c)) throw new Error(`table ${table} has no column ${c} (has: ${have.join(', ')})`)
  }

  // 50,000 files.
  await insertMany(
    'files',
    ['source_id', 'rel_path', 'identity_key', 'name', 'ext', 'kind', 'class', 'asset_type', 'size', 'mtime_ms', 'checksum', 'status', 'first_seen_at', 'last_seen_at', 'updated_at', 'created_at'],
    Array.from({ length: N }, (_, i) => [
      '1', `dir${i % 100}/f${i}.glb`, `dir${i % 100}/f${i}.glb`, `f${i}.glb`, 'glb', 'file', 'asset', 'gltf', 100, 1,
      `sha256:${String(i).padStart(64, '0')}`, 'present', now, now, now, now,
    ]),
  )
  const rows = (await client.execute('select id, name, rel_path from files order by id')).rows
  files = rows.map((r) => ({ id: Number(r.id), name: String(r.name), relPath: String(r.rel_path), assetType: 'gltf', class: 'asset', status: 'present', sourceId: '1' }))
  expect(files).toHaveLength(N)

  // Tags: 'animated' on every 5th file (10,000), 'hero' on every 50th, a few user adds and removals.
  const animated = await payload.create({ collection: 'tags', data: { name: 'animated', scope: 'global' } })
  const hero = await payload.create({ collection: 'tags', data: { name: 'hero', scope: 'global' } })
  animatedTag = animated.id as number
  await insertMany('tag_assignments', ['tag_id', 'target_key', 'analyzer', 'analyzed_at', 'updated_at', 'created_at'], [
    ...files.filter((_, i) => i % 5 === 0).map((f) => [animated.id, `files:${f.id}`, 'gltf', now, now, now]),
    ...files.filter((_, i) => i % 50 === 0).map((f) => [hero.id, `files:${f.id}`, 'gltf', now, now, now]),
  ])
  await insertMany('tag_overrides', ['tag_id', 'target_key', 'action', 'updated_at', 'created_at'], [
    ...files.slice(0, 200).filter((_, i) => i % 5 === 0).map((f) => [animated.id, `files:${f.id}`, 'remove', now, now]), // user removed it
    ...files.slice(1, 100).filter((_, i) => (i + 1) % 5 !== 0).map((f) => [animated.id, `files:${f.id}`, 'add', now, now]), // user added it (files that were not already tagged)
  ])

  // 60 versions of ~833 files each; every third is approved, every third needs changes.
  const asset = await mkAsset(payload)
  const per = Math.ceil(N / VERSIONS)
  for (let v = 0; v < VERSIONS; v++) {
    const slice = files.slice(v * per, (v + 1) * per).map((f) => f.id)
    const version = await payload.create({ collection: 'versions', data: { asset: asset.id, files: slice } as never })
    if (v % 3 === 0) await client.execute({ sql: "update versions set review_status = 'approved' where id = ?", args: [version.id as number] })
    if (v % 3 === 1) await client.execute({ sql: "update versions set review_status = 'needs-changes' where id = ?", args: [version.id as number] })
  }

  // 500 published files, 100 of them changed since.
  const versionId = Number((await client.execute('select min(id) as id from versions')).rows[0].id)
  const published = files.filter((_, i) => i % 100 === 0)
  await insertMany('publishes', ['version_id', 'file_id', 'published_at', 'checksum_at_publish', 'status', 'updated_at', 'created_at'],
    published.map((f, i) => [versionId, f.id, now, i % 5 === 0 ? 'sha256:old' : `sha256:${String(f.id - 1).padStart(64, '0')}`, 'current', now, now]),
  )
}, 600_000)

afterAll(async () => {
  await payload?.destroy?.()
})

const G = (mode: 'all' | 'any', ...clauses: [string, string, string][]) =>
  ({ mode, clauses: clauses.map(([field, op, value]) => ({ field, op, value })) }) as import('@/model').FilterGroup

describe('whole-library filters at 50,000 files', () => {
  it('the library is what we think it is', async () => {
    expect(Number((await client.execute('select count(*) as n from files')).rows[0].n)).toBe(N)
    expect(Number((await client.execute('select count(*) as n from tag_assignments')).rows[0].n)).toBe(10_000 + 1_000)
    expect(animatedTag).toBeGreaterThan(0)
  })

  it('a 3-clause "any" filter with a "not" (tag, review, published) finishes in under a second', async () => {
    const group = G('any', ['tag', 'is', 'animated'], ['review', 'is', 'approved'], ['published', 'is-not', 'yes'])
    await model.filterFiles(payload, files.slice(0, 10), group, { strategy: 'bulk' }) // warm up the connection and statements
    const { ms, result: hits } = await fastestOf(() => model.filterFiles(payload, files, group), 3, 700)
    fs.appendFileSync(path.join(process.env.TEMP ?? '.', 'gg-filterscale.log'), `any(tag,review,published-not) over ${N}: ${ms.toFixed(0)} ms, ${hits.length} hits\n`)
    expect(hits.length).toBeGreaterThan(0)
    expect(ms).toBeLessThan(perfBudget(1000))
  }, 60_000)

  it('an "all" filter on the same three fields also stays under a second', async () => {
    const group = G('all', ['tag', 'contains', 'anim'], ['review', 'is-not', 'none'], ['published', 'is-not', 'changed'])
    const { ms } = await fastestOf(() => model.filterFiles(payload, files, group), 3, 700)
    expect(ms).toBeLessThan(perfBudget(1000))
  }, 60_000)

  it('uses a fixed handful of queries, not one per batch of files', async () => {
    const counts: Record<string, number> = {}
    const holder = payload as unknown as { find: typeof payload.find }
    const orig = holder.find.bind(payload)
    holder.find = ((args: { collection: string }) => {
      counts[args.collection] = (counts[args.collection] ?? 0) + 1
      return orig(args as never)
    }) as typeof payload.find
    try {
      await model.filterFiles(payload, files, G('any', ['tag', 'is', 'animated'], ['review', 'is', 'approved'], ['published', 'is-not', 'yes']))
    } finally {
      holder.find = orig as typeof payload.find
    }
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(8)
    expect(counts.versions).toBe(1)
    expect(counts.publishes).toBe(1)
  }, 60_000)

  it('bulk and batched strategies agree on every row (slice of 3,000 files)', async () => {
    const slice = files.slice(0, 3000)
    for (const group of [
      G('any', ['tag', 'is', 'animated'], ['review', 'is', 'approved'], ['published', 'is-not', 'yes']),
      G('all', ['tag', 'contains', 'her'], ['review', 'is-not', 'needs-changes']),
      G('any', ['published', 'is', 'changed'], ['tag', 'is-not', 'animated']),
      G('all', ['review', 'is', 'none'], ['name', 'contains', 'f1']),
    ]) {
      const bulk = (await model.filterFiles(payload, slice, group, { strategy: 'bulk' })).map((f) => f.id)
      const batched = (await model.filterFiles(payload, slice, group, { strategy: 'batched' })).map((f) => f.id)
      expect(bulk).toEqual(batched)
    }
  }, 120_000)
})
