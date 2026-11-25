/**
 * Regression: rolling back the notes_author migration rebuilt the notes table. Inside the
 * migration's transaction `PRAGMA foreign_keys=OFF` does nothing, so dropping the old table ran its
 * ON DELETE actions: every reply link and note target was erased.
 */
import { sql } from '@payloadcms/db-sqlite'
import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { down } from '@/migrations/20261124_183927_notes_author'

import { boot, mkAsset, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-notesdown-')
let payload: Payload
beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Db = { run: (q: unknown) => Promise<unknown>; all: (q: unknown) => Promise<Record<string, unknown>[]> }

describe('notes_author down()', () => {
  it('keeps replies and note targets', async () => {
    const asset = await mkAsset(payload, 'noted')
    const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] }] }
    const note = (data: Record<string, unknown>) => payload.create({ collection: 'notes', data: { body, ...data } as never })
    const top = await note({ target: { relationTo: 'assets', value: asset.id } })
    await note({ parent: top.id })
    await note({ parent: top.id })

    const db = (payload.db as unknown as { drizzle: Db }).drizzle
    const links = () => db.all(sql`SELECT id, parent_id FROM notes ORDER BY id`)
    const targets = () => db.all(sql`SELECT parent_id, assets_id FROM notes_rels ORDER BY id`)
    const before = { links: await links(), targets: await targets() }
    expect(before.links.filter((r) => r.parent_id !== null)).toHaveLength(2)
    expect(before.targets.length).toBeGreaterThan(0)

    // Run it the way Payload runs a migration: inside one transaction.
    const txId = (await payload.db.beginTransaction())!
    const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
    await down({ db: session.db, payload, req: {} } as never)
    await payload.db.commitTransaction(txId)

    expect({ links: await links(), targets: await targets() }).toEqual(before)
    const columns = (await db.all(sql`SELECT name FROM pragma_table_info('notes')`)).map((c) => c.name)
    expect(columns).not.toContain('profile_id')
    expect(columns).not.toContain('deleted')
  })
})
