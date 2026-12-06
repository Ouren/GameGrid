import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  createAssetWithV1,
  deleteAsset,
  deleteFacts,
  deleteVersion,
  reallyDeleteProject,
  recordNextVersion,
  removeFileFromVersion,
} from '@/model/entityLifecycle'
import { inTransaction, txDb } from '@/model/tx'
import { parsePrefs } from '@/prefs/schema'
import { currentOs } from '@/storage'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-entity-lifecycle-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

let seq = 0
const uid = () => `${++seq}-${Date.now()}`
const body = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'note body' }] }] }
const now = () => new Date().toISOString()

describe('Deepening #1: tx.ts & entityLifecycle.ts', () => {
  it('inTransaction commits and rolls back atomically using txDb', async () => {
    const okProj = await inTransaction(payload, async (req) => {
      const db = await txDb(payload, req)
      const [row] = await db.all<{ name: string }>(sql`SELECT 'ok' AS name`)
      expect(row?.name).toBe('ok')
      return payload.create({ collection: 'projects', data: { name: `tx-ok-${uid()}` }, depth: 0, req })
    })
    expect(await payload.findByID({ collection: 'projects', id: okProj.id, disableErrors: true })).toBeTruthy()

    const failName = `tx-rollback-${uid()}`
    await expect(
      inTransaction(payload, async (req) => {
        await payload.create({ collection: 'projects', data: { name: failName }, depth: 0, req })
        throw new Error('force rollback')
      }),
    ).rejects.toThrow('force rollback')
    const found = await payload.find({ collection: 'projects', where: { name: { equals: failName } }, depth: 0 })
    expect(found.totalDocs).toBe(0)
  })

  it('creates assets with v1, increments versions monotonically past deletes, and protects published files', async () => {
    const project = await payload.create({ collection: 'projects', data: { name: `asset-${uid()}` }, depth: 0 })
    const f1 = await mkFile(payload, { name: `hero-${seq}.glb`, relPath: `chars/hero-${seq}.glb` })
    const f2 = await mkFile(payload, { name: `hero2-${seq}.glb`, relPath: `chars/hero2-${seq}.glb` })

    const created = await createAssetWithV1(payload, {
      projectId: Number(project.id),
      name: `Hero-${seq}`,
      assetType: 'character',
      fileIds: [Number(f1.id)],
    })
    const v2 = await recordNextVersion(payload, {
      assetId: created.assetId,
      fileIds: [Number(f1.id), Number(f2.id)],
      description: 'second pass',
    })
    expect(v2).toEqual({ ok: true, versionId: expect.any(Number), number: 2 })

    // Publish f1 on v1 -> cannot remove f1 from v1, then verify superseded publish + reply note teardown.
    const pub1 = await payload.create({
      collection: 'publishes',
      data: { version: created.versionId, file: Number(f1.id), publishedAt: now(), checksumAtPublish: 'sha256:a', status: 'superseded' },
      depth: 0,
    })
    await payload.create({
      collection: 'publishes',
      data: {
        version: created.versionId,
        file: Number(f1.id),
        publishedAt: now(),
        checksumAtPublish: 'sha256:b',
        supersedes: pub1.id,
        status: 'current',
      },
      depth: 0,
    })
    const blocked = await removeFileFromVersion(payload, created.versionId, Number(f1.id))
    expect(blocked).toEqual({ ok: false, error: 'This file is published from this version, so it stays in it.' })

    // Delete v2 (monotonic counter stays at 2 -> next version becomes 3).
    const v2Facts = await deleteFacts(payload, 'version', v2.ok ? v2.versionId : -1)
    expect(v2Facts).not.toBeNull()
    expect(await deleteVersion(payload, v2.ok ? v2.versionId : -1, v2Facts!)).toEqual({ ok: true, assetId: created.assetId })

    const v3 = await recordNextVersion(payload, { assetId: created.assetId, fileIds: [Number(f2.id)] })
    expect(v3).toEqual({ ok: true, versionId: expect.any(Number), number: 3 })

    // Nested reply note on v1 + asset delete
    const rootNote = await payload.create({ collection: 'notes', data: { body, target: { relationTo: 'versions', value: created.versionId } }, depth: 0 })
    await payload.create({ collection: 'notes', data: { body, parent: rootNote.id, target: { relationTo: 'versions', value: created.versionId } }, depth: 0 })
    const aFacts = await deleteFacts(payload, 'asset', created.assetId)
    expect(aFacts?.versions).toBe(2)
    expect(aFacts?.publishes).toBe(2)
    expect(aFacts?.notes).toBe(2)

    // Stale seen refuses
    expect(await deleteAsset(payload, created.assetId, { ...aFacts!, versions: 99 })).toEqual({
      ok: false,
      error: 'This changed since you looked: check again.',
    })
    expect(await deleteAsset(payload, created.assetId, aFacts!)).toEqual({ ok: true, assetId: null })
  })

  it('reallyDeleteProject cleans tracked data, revokes grants pre-tx, unassigns folders, and preserves last-project invariant', async () => {
    const pName = `FullGame-${uid()}`
    const proj = await payload.create({ collection: 'projects', data: { name: pName }, depth: 0 })
    const pid = Number(proj.id)
    // Remove all other projects from earlier tests so `pid` is the sole remaining project.
    const existing = await payload.find({ collection: 'projects', limit: 200, depth: 0 })
    for (const ex of existing.docs) {
      if (Number(ex.id) !== pid) {
        await reallyDeleteProject(payload, Number(ex.id), { expectedName: String((ex as { name?: string }).name ?? '') })
      }
    }

    const prof = await payload.create({
      collection: 'profiles',
      data: { name: `Artist-${uid()}`, preferences: { currentProject: pid } },
      depth: 0,
    })

    const src = await payload.create({
      collection: 'folder-sources',
      data: { name: `Src-${uid()}`, mappings: { [currentOs()]: `C:/fake/${uid()}` }, caseSensitive: 'auto', project: pid },
      depth: 0,
    })
    const file = await mkFile(payload, { sourceId: String(src.id), name: `prop-${seq}.glb`, relPath: `props/prop-${seq}.glb` })

    const created = await createAssetWithV1(payload, {
      projectId: pid,
      name: `Crate-${uid()}`,
      assetType: 'prop',
      fileIds: [Number(file.id)],
    })
    const pubA = await payload.create({
      collection: 'publishes',
      data: { version: created.versionId, file: Number(file.id), publishedAt: now(), checksumAtPublish: 'sha256:1', status: 'superseded' },
      depth: 0,
    })
    await payload.create({
      collection: 'publishes',
      data: { version: created.versionId, file: Number(file.id), publishedAt: now(), checksumAtPublish: 'sha256:2', supersedes: pubA.id, status: 'current' },
      depth: 0,
    })
    await payload.create({ collection: 'version-reviews', data: { version: created.versionId, status: 'approved', at: now() }, depth: 0 })

    const ms = await payload.create({ collection: 'milestones', data: { project: pid, title: `M1-${uid()}` } as never, depth: 0 })
    const lbl = await payload.create({ collection: 'task-labels', data: { project: pid, name: `bug-${uid()}` } as never, depth: 0 })
    const task = await payload.create({
      collection: 'tasks',
      data: { project: pid, title: 'Fix LOD', milestone: ms.id, labels: [lbl.id], asset: created.assetId, version: created.versionId } as never,
      depth: 0,
    })

    const noteParent = await payload.create({ collection: 'notes', data: { body, target: { relationTo: 'tasks', value: Number(task.id) } }, depth: 0 })
    const noteChild = await payload.create({ collection: 'notes', data: { body, parent: noteParent.id, target: { relationTo: 'tasks', value: Number(task.id) } }, depth: 0 })

    const tag = await payload.create({ collection: 'tags', data: { name: `projtag-${uid()}`, scope: 'project', project: pid }, depth: 0 })
    await payload.create({ collection: 'tag-overrides', data: { tag: tag.id, target: { relationTo: 'assets', value: created.assetId }, action: 'add', at: now() } as never, depth: 0 })

    const conn = await payload.create({
      collection: 'task-connections',
      data: { project: pid, provider: 'github', accountId: 'acc:1', repos: [{ fullName: 'o/r', repoId: 9 }] } as never,
      depth: 0,
    })
    const remote = await payload.create({
      collection: 'remote-items',
      data: { connection: conn.id, remoteId: `node-${uid()}`, repo: 'o/r', number: 1, title: 'Remote', state: 'open' },
      depth: 0,
    })
    const link = await payload.create({
      collection: 'task-links',
      data: { task: task.id, connection: conn.id, remoteItem: remote.id, syncState: 'linked' },
      depth: 0,
    })
    await payload.create({
      collection: 'task-link-comments',
      data: { link: link.id, note: noteChild.id, remoteId: `c-${uid()}` },
      depth: 0,
    })

    const run = await payload.create({
      collection: 'audit-runs',
      data: { auditId: 'naming', project: String(pid), startedAt: now(), status: 'done' },
      depth: 0,
    })
    await payload.create({ collection: 'audit-run-chunks', data: { runId: Number(run.id), kind: 'findings', seq: 0, items: [] }, depth: 0 })

    // Wrong confirmation name refuses and leaves project intact.
    const revoke = vi.fn().mockResolvedValue(undefined)
    expect(await reallyDeleteProject(payload, pid, { expectedName: 'wrong name', revokeConnection: revoke })).toEqual({
      ok: false,
      error: 'Type the exact project name to confirm deletion.',
    })
    expect(revoke).not.toHaveBeenCalled()

    // Exact confirmation deletes everything, revokes grant pre-tx, unassigns folder source, keeps file, and recreates "My project".
    const deleted = await reallyDeleteProject(payload, pid, { expectedName: pName, revokeConnection: revoke })
    expect(deleted.ok).toBe(true)
    if (!deleted.ok) return
    expect(deleted.recreatedDefault).toBe(true)
    expect(deleted.nextProjectId).not.toBe(pid)
    expect(revoke).toHaveBeenCalledTimes(1)

    // Recreated empty "My project" exists and profile was re-pointed to it.
    const fallbackProj = (await payload.findByID({ collection: 'projects', id: deleted.nextProjectId })) as { name?: string }
    expect(fallbackProj.name).toBe('My project')
    const updatedProf = (await payload.findByID({ collection: 'profiles', id: prof.id })) as { preferences?: unknown }
    expect(parsePrefs(updatedProf.preferences).currentProject).toBe(deleted.nextProjectId)

    // Folder source stays Unassigned (project: null) and indexed file stays intact!
    const keptSrc = (await payload.findByID({ collection: 'folder-sources', id: src.id, depth: 0 })) as { project?: unknown }
    expect(keptSrc.project ?? null).toBeNull()
    expect(await payload.findByID({ collection: 'files', id: file.id, disableErrors: true })).toBeTruthy()

    // Tracked children are completely gone.
    for (const col of ['assets', 'versions', 'tasks', 'milestones', 'task-labels', 'notes', 'tags', 'publishes', 'version-reviews', 'task-connections', 'remote-items', 'task-links', 'task-link-comments', 'audit-runs', 'audit-run-chunks'] as const) {
      expect((await payload.count({ collection: col })).totalDocs).toBe(0)
    }
  })
})
