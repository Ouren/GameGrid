import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { down, up } from '@/migrations/20261206_200000_v1_3_baseline'

import { boot, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-v13-baseline-')

let payload: Payload
beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Db = { run: (q: unknown) => Promise<unknown>; all: (q: unknown) => Promise<Record<string, unknown>[]> }

describe('v1.3 single baseline migration', () => {
  it('applies only 20261206_200000_v1_3_baseline and supports FTS5, counters, and Wave 1-4 schema additions', async () => {
    const db = (payload.db as unknown as { drizzle: Db }).drizzle
    const applied = await db.all(sql`SELECT name, batch FROM payload_migrations ORDER BY id`)
    expect(applied.map((r) => r.name)).toEqual(['20261206_200000_v1_3_baseline'])

    const proj = await payload.create({ collection: 'projects', data: { name: 'BaselineProj' } })
    const asset = await payload.create({
      collection: 'assets',
      data: { project: proj.id, name: 'MechWarrior', assetType: 'character', status: 'todo' },
    })
    const version = await mkVersion(payload, asset.id, [], { step: 'model', reviewStatus: 'pending' })
    expect((version as { step?: string | null }).step).toBe('model')

    const playlist = await payload.create({
      collection: 'playlists',
      data: { project: proj.id, name: 'V1.3 Dailies', kind: 'manual', versionIds: [version.id] } as never,
    })
    expect(playlist.name).toBe('V1.3 Dailies')

    const task = await payload.create({
      collection: 'tasks',
      data: { project: proj.id, title: 'Sculpt armor plates', step: 'model', status: 'todo', priority: 'high' },
    })
    expect(task.ref).toBe(1)

    const ftsRows = await db.all(sql`SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH '"armor"'`)
    expect(ftsRows.map((r) => Number(r.rowid))).toContain(Number(task.id))
  })

  it('cleanly tears down via down() and recreates via up() inside a transaction without foreign-key errors', async () => {
    const txId = (await payload.db.beginTransaction())!
    const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
    await down({ db: session.db, payload, req: {} } as never)
    const afterDown = await session.db.all(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('assets', 'tasks', 'playlists', 'tasks_fts', 'counters')`,
    )
    expect(afterDown).toEqual([])

    await up({ db: session.db, payload, req: {} } as never)
    const afterUp = await session.db.all(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('assets', 'tasks', 'playlists', 'tasks_fts', 'counters')`,
    )
    expect(afterUp.map((r) => r.name).sort()).toEqual(['assets', 'counters', 'playlists', 'tasks', 'tasks_fts'])
    await payload.db.commitTransaction(txId)
  })
})
