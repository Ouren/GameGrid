/**
 * A synthetic library for the scale tests. Built with plain SQL inserts (50k payload.create calls
 * would take minutes); the code under test reads it back through the model functions the browser uses.
 *
 *  - N files, every 5th tagged 'animated', every 50th 'hero'; a few user adds and removals
 *  - 60 versions of about N/60 files: every third approved, every third needs changes
 *  - every 100th file published, a fifth of those changed since
 */
import type { Client } from '@libsql/client'
import type { Payload } from 'payload'

import { mkAsset } from './reviewFixtures'

export interface ScaleFile {
  id: number
  name: string
  relPath: string
  assetType: string
  class: string
  status: string
  sourceId: string
}

export async function buildScaleLibrary(payload: Payload, N = 50_000, VERSIONS = 60): Promise<{ files: ScaleFile[]; client: Client; animatedTag: number }> {
  const client = (payload.db as unknown as { client: Client }).client
  const now = new Date().toISOString()
  const insertMany = async (table: string, cols: string[], rows: unknown[][]) => {
    const sql = `insert into ${table} (${cols.join(',')}) values (${cols.map(() => '?').join(',')})`
    for (let i = 0; i < rows.length; i += 1000) {
      await client.batch(
        rows.slice(i, i + 1000).map((args) => ({ sql, args: args as never })),
        'write',
      )
    }
  }

  // The raw inserts below name columns directly: fail with a readable message if the schema moved.
  for (const [table, cols] of Object.entries({
    files: ['source_id', 'rel_path', 'identity_key', 'name', 'ext', 'kind', 'class', 'asset_type', 'size', 'mtime_ms', 'checksum', 'status', 'first_seen_at', 'last_seen_at', 'updated_at', 'created_at'],
    tag_assignments: ['tag_id', 'target_key', 'analyzer', 'analyzed_at', 'updated_at', 'created_at'],
    tag_overrides: ['tag_id', 'target_key', 'action', 'updated_at', 'created_at'],
    publishes: ['version_id', 'file_id', 'published_at', 'checksum_at_publish', 'status', 'updated_at', 'created_at'],
  })) {
    const have = (await client.execute(`pragma table_info(${table})`)).rows.map((r) => String(r.name))
    for (const c of cols) if (!have.includes(c)) throw new Error(`table ${table} has no column ${c} (has: ${have.join(', ')})`)
  }

  await insertMany(
    'files',
    ['source_id', 'rel_path', 'identity_key', 'name', 'ext', 'kind', 'class', 'asset_type', 'size', 'mtime_ms', 'checksum', 'status', 'first_seen_at', 'last_seen_at', 'updated_at', 'created_at'],
    Array.from({ length: N }, (_, i) => [
      '1', `dir${i % 100}/f${i}.glb`, `dir${i % 100}/f${i}.glb`, `f${i}.glb`, 'glb', 'file', 'asset', 'gltf', 100, 1,
      `sha256:${String(i).padStart(64, '0')}`, 'present', now, now, now, now,
    ]),
  )
  const rows = (await client.execute('select id, name, rel_path from files order by id')).rows
  const files: ScaleFile[] = rows.map((r) => ({ id: Number(r.id), name: String(r.name), relPath: String(r.rel_path), assetType: 'gltf', class: 'asset', status: 'present', sourceId: '1' }))

  const animated = await payload.create({ collection: 'tags', data: { name: 'animated', scope: 'global' } })
  const hero = await payload.create({ collection: 'tags', data: { name: 'hero', scope: 'global' } })
  await insertMany('tag_assignments', ['tag_id', 'target_key', 'analyzer', 'analyzed_at', 'updated_at', 'created_at'], [
    ...files.filter((_, i) => i % 5 === 0).map((f) => [animated.id, `files:${f.id}`, 'gltf', now, now, now]),
    ...files.filter((_, i) => i % 50 === 0).map((f) => [hero.id, `files:${f.id}`, 'gltf', now, now, now]),
  ])
  await insertMany('tag_overrides', ['tag_id', 'target_key', 'action', 'updated_at', 'created_at'], [
    ...files.slice(0, 200).filter((_, i) => i % 5 === 0).map((f) => [animated.id, `files:${f.id}`, 'remove', now, now]), // user removed it
    ...files.slice(1, 100).filter((_, i) => (i + 1) % 5 !== 0).map((f) => [animated.id, `files:${f.id}`, 'add', now, now]), // user added it
  ])

  const asset = await mkAsset(payload)
  const per = Math.ceil(N / VERSIONS)
  for (let v = 0; v < VERSIONS; v++) {
    const slice = files.slice(v * per, (v + 1) * per).map((f) => f.id)
    const version = await payload.create({ collection: 'versions', data: { asset: asset.id, files: slice } as never })
    if (v % 3 === 0) await client.execute({ sql: "update versions set review_status = 'approved' where id = ?", args: [version.id as number] })
    if (v % 3 === 1) await client.execute({ sql: "update versions set review_status = 'needs-changes' where id = ?", args: [version.id as number] })
  }

  const versionId = Number((await client.execute('select min(id) as id from versions')).rows[0].id)
  const published = files.filter((_, i) => i % 100 === 0)
  await insertMany('publishes', ['version_id', 'file_id', 'published_at', 'checksum_at_publish', 'status', 'updated_at', 'created_at'],
    published.map((f, i) => [versionId, f.id, now, i % 5 === 0 ? 'sha256:old' : `sha256:${String(f.id - 1).padStart(64, '0')}`, 'current', now, now]),
  )
  return { files, client, animatedTag: animated.id as number }
}
