/**
 * The file_references migration: both tables and their indexes, the locked-documents columns, and a rollback that
 * drops only what it added (the clip_links column stays).
 */
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { down, up } from '@/migrations/20261203_120000_file_references'

import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-references-migration-')
let payload: Payload
beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Db = { run(q: unknown): Promise<unknown>; all<T = Record<string, unknown>>(q: unknown): Promise<T[]> }
const db = () => (payload.db as unknown as { drizzle: Db }).drizzle
/** The way Payload runs a migration: inside one transaction. */
const migrate = async (step: (args: never) => Promise<void>) => {
  const txId = (await payload.db.beginTransaction())!
  const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
  await step({ db: session.db, payload, req: {} } as never)
  await payload.db.commitTransaction(txId)
}
const tables = async () => (await db().all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table'`)).map((t) => t.name)
const columns = async (table: string) => (await db().all<{ name: string }>(sql`SELECT name FROM pragma_table_info(${table})`)).map((c) => c.name)
const indexCols = async (index: string) => (await db().all<{ name: string }>(sql`SELECT name FROM pragma_index_info(${index}) ORDER BY seqno`)).map((c) => c.name)

describe('the file_references migration', () => {
  it('has the tables, the indexes and the locked-documents columns', async () => {
    expect(await tables()).toEqual(expect.arrayContaining(['file_references', 'file_keys']))
    expect(await indexCols('sourceFileId_analyzer_idx')).toEqual(['source_file_id', 'analyzer'])
    expect(await indexCols('writerFileId_analyzer_idx')).toEqual(['writer_file_id', 'analyzer'])
    expect(await indexCols('file_references_target_file_id_idx')).toEqual(['target_file_id'])
    expect(await indexCols('file_keys_key_idx')).toEqual(['key'])
    expect(await indexCols('file_keys_writer_file_id_idx')).toEqual(['writer_file_id'])
    expect(await indexCols('file_keys_owner_file_id_idx')).toEqual(['owner_file_id'])
    expect(await indexCols('file_references_target_path_idx')).toEqual(['target_path'])
    expect(await indexCols('file_references_target_key_idx')).toEqual(['target_key'])
    expect(await indexCols('file_keys_owner_path_idx')).toEqual(['owner_path'])
    const rels = await columns('payload_locked_documents_rels')
    expect(rels).toEqual(expect.arrayContaining(['file_references_id', 'file_keys_id', 'clip_links_id']))
  })

  it('rolls back to the old shape without losing the older columns, and applies again', async () => {
    await migrate(down as never)
    expect(await tables()).not.toContain('file_references')
    expect(await tables()).not.toContain('file_keys')
    const rels = await columns('payload_locked_documents_rels')
    expect(rels).not.toContain('file_references_id')
    expect(rels).not.toContain('file_keys_id')
    expect(rels).toEqual(expect.arrayContaining(['clip_links_id', 'file_metadata_id', 'tag_overrides_id']))
    expect(await indexCols('payload_locked_documents_rels_clip_links_id_idx')).toEqual(['clip_links_id'])

    await migrate(up as never)
    expect(await tables()).toEqual(expect.arrayContaining(['file_references', 'file_keys']))
    await payload.create({ collection: 'file-references', data: { sourceFileId: '1', analyzer: 'a', kind: 'k' }, overrideAccess: true })
    expect((await payload.find({ collection: 'file-references', limit: 5, overrideAccess: true })).totalDocs).toBe(1)
  })
})
