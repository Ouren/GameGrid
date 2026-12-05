/**
 * Other files' animation for a model (src/preview/clipMatches.ts): which clip files fit by joint names, which
 * play without asking, what the user's choices and the project's switch change, and the clip_links migration.
 * The skeleton index rows are written the way the glTF analyzer writes them; no file is read.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { down } from '@/migrations/20261203_002759_clip_links'
import { clipMatchesFor, parseChoiceBody, saveClipChoice } from '@/preview/clipMatches'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

const tmp = tempDb('gg-clipmatches-')
let payload: Payload
let postClipMatches: typeof import('@/app/(frontend)/files/[id]/clip-matches/route').POST
let projectId: number
let sourceId: string

const joints = Array.from({ length: 10 }, (_, i) => `j${i}`)
const clip = { name: 'Take 001', length: 1.5, tracks: 10 }

async function rigFile(name: string, relPath: string, rig: Record<string, unknown>) {
  const f = await mkFile(payload, { name, relPath, sourceId })
  await payload.create({
    collection: 'file-metadata',
    data: { fileRecordId: String(f.id), analyzer: 'gltf', analyzerVersion: 2, checksum: 'x', data: { rig }, analyzedAt: new Date().toISOString() } as never,
  })
  return f
}

beforeAll(async () => {
  payload = await boot()
  postClipMatches = (await import('@/app/(frontend)/files/[id]/clip-matches/route')).POST
  projectId = (await payload.create({ collection: 'projects', data: { name: 'clips' } })).id
  const source = await payload.create({ collection: 'folder-sources', data: { name: 'src', project: projectId, mappings: { [process.platform]: tmp }, caseSensitive: 'auto' } as never })
  sourceId = String(source.id)
})
afterAll(async () => {
  await payload?.destroy?.()
})

describe('clip matches for a model', () => {
  it('uses an exact match in its folder, suggests one elsewhere, and keeps choices and the switch', async () => {
    const model = await rigFile('Hero.glb', 'chars/Hero.glb', { joints, animated: [], clips: [], hasMesh: true })
    const near = await rigFile('_ANIM_Hero_Walk.glb', 'chars/_ANIM_Hero_Walk.glb', { joints: [], animated: joints, clips: [clip], hasMesh: false })
    const far = await rigFile('_ANIM_Hero_Run.glb', 'shared/_ANIM_Hero_Run.glb', { joints: [], animated: joints, clips: [clip], hasMesh: false })
    await rigFile('Other.glb', 'chars/Other.glb', { joints: ['a', 'b', 'c', 'd'], animated: ['a', 'b', 'c', 'd'], clips: [clip], hasMesh: false })

    const first = await clipMatchesFor(payload, model.id)
    expect(first?.projectId).toBe(projectId)
    expect(first?.autoUse).toBe(true)
    const byId = (r: typeof first, id: string | number) => r?.matches.find((m) => m.fileId === String(id))
    expect(first?.matches).toHaveLength(2) // the unrelated skeleton is not a match
    expect(byId(first, near.id)).toMatchObject({ kind: 'exact', used: true, choice: null, label: 'Hero Walk' })
    expect(byId(first, far.id)).toMatchObject({ kind: 'exact', used: false })

    // Not these, and use these.
    expect(await saveClipChoice(payload, model.id, { clipFileId: String(near.id), state: 'reject' })).toBe(true)
    expect(await saveClipChoice(payload, model.id, { clipFileId: String(far.id), state: 'use' })).toBe(true)
    const chosen = await clipMatchesFor(payload, model.id)
    expect(byId(chosen, near.id)).toMatchObject({ used: false, choice: 'reject' })
    expect(byId(chosen, far.id)).toMatchObject({ used: true, choice: 'use' })

    // Back to the default, and the project's switch off: a match in the folder waits to be chosen.
    await saveClipChoice(payload, model.id, { clipFileId: String(near.id), state: 'clear' })
    await saveClipChoice(payload, model.id, { autoUse: false })
    const off = await clipMatchesFor(payload, model.id)
    expect(off?.autoUse).toBe(false)
    expect(byId(off, near.id)).toMatchObject({ used: false, choice: null })
    expect(byId(off, far.id)?.used).toBe(true) // a choice stands without the switch
    await saveClipChoice(payload, model.id, { autoUse: true })
    expect((await clipMatchesFor(payload, model.id))?.autoUse).toBe(true)
    const project = await payload.findByID({ collection: 'projects', id: projectId, depth: 0 })
    expect(Object.keys((project.settings as Record<string, unknown>) ?? {})).not.toContain('autoClips')
  })

  it('names a chosen clip file that is gone, and has nothing for a file without a skeleton', async () => {
    const zJoints = joints.map((j) => `z_${j}`)
    const model = await rigFile('Zed.glb', 'z/Zed.glb', { joints: zJoints, animated: [], clips: [], hasMesh: true })
    const gone = await rigFile('_ANIM_Zed_Idle.glb', 'z/_ANIM_Zed_Idle.glb', { joints: [], animated: zJoints, clips: [clip], hasMesh: false })
    await saveClipChoice(payload, model.id, { clipFileId: String(gone.id), state: 'use' })
    await payload.update({ collection: 'files', id: gone.id, data: { status: 'missing' } as never })
    const result = await clipMatchesFor(payload, model.id)
    expect(result?.matches).toHaveLength(0)
    expect(result?.missing).toEqual([{ fileId: String(gone.id), name: '_ANIM_Zed_Idle.glb', relPath: 'z/_ANIM_Zed_Idle.glb', choice: 'use' }])

    const prop = await rigFile('Prop.glb', 'z/Prop.glb', { joints: [], animated: [], clips: [], hasMesh: true })
    expect(await clipMatchesFor(payload, prop.id)).toBeNull()
    expect(await clipMatchesFor(payload, 999999)).toBeNull()
  })

  it('accepts only the two request shapes', () => {
    expect(parseChoiceBody({ autoUse: false })).toEqual({ autoUse: false })
    expect(parseChoiceBody({ clipFileId: '12', state: 'use' })).toEqual({ clipFileId: '12', state: 'use' })
    expect(parseChoiceBody({ clipFileId: '12', state: 'drop' })).toBeNull()
    expect(parseChoiceBody({ clipFileId: '../x', state: 'use' })).toBeNull()
    expect(parseChoiceBody({ autoUse: true, extra: 1 })).toBeNull()
    expect(parseChoiceBody('use')).toBeNull()
  })

  it('refuses cross-origin and missing-Origin POST requests with 403, and allows same-origin POST', async () => {
    const model = await rigFile('OriginHero.glb', 'origin/OriginHero.glb', { joints, animated: [], clips: [], hasMesh: true })
    const makeReq = (origin?: string) =>
      new Request(`http://127.0.0.1:3000/files/${model.id}/clip-matches`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          host: '127.0.0.1:3000',
          ...(origin ? { origin } : {}),
        },
        body: JSON.stringify({ autoUse: true }),
      })

    const crossOrigin = await postClipMatches(makeReq('https://evil.example'), { params: Promise.resolve({ id: String(model.id) }) })
    expect(crossOrigin.status).toBe(403)

    const missingOrigin = await postClipMatches(makeReq(), { params: Promise.resolve({ id: String(model.id) }) })
    expect(missingOrigin.status).toBe(403)

    const sameOrigin = await postClipMatches(makeReq('http://127.0.0.1:3000'), { params: Promise.resolve({ id: String(model.id) }) })
    expect(sameOrigin.status).toBe(200)
    expect(await sameOrigin.json()).toEqual({ ok: true })
  })
})

describe('clip_links migration', () => {
  type Db = { run: (q: unknown) => Promise<unknown>; all: (q: unknown) => Promise<Record<string, unknown>[]> }

  it('exists after start-up, holds one row per model and clip file, and goes away on down', async () => {
    const db = (payload.db as unknown as { drizzle: Db }).drizzle
    const table = async () => (await db.all(sql`SELECT name FROM sqlite_master WHERE type='table' AND name='clip_links'`)).length
    expect(await table()).toBe(1)
    await payload.create({ collection: 'clip-links', data: { modelId: '1', clipFileId: '2', state: 'use' } })
    await expect(payload.create({ collection: 'clip-links', data: { modelId: '1', clipFileId: '2', state: 'reject' } })).rejects.toThrow()

    const txId = (await payload.db.beginTransaction())!
    const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
    await down({ db: session.db, payload, req: {} } as never)
    await payload.db.commitTransaction(txId)
    expect(await table()).toBe(0)
    const columns = (await db.all(sql`SELECT name FROM pragma_table_info('payload_locked_documents_rels')`)).map((c) => c.name)
    expect(columns).not.toContain('clip_links_id')
    expect(columns).toContain('tags_id') // the rebuilt table kept its other columns
  })
})
