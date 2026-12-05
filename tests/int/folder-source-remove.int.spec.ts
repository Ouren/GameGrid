/**
 * Folder-source unassign (`project: null`) and safe removal (`GET`/`DELETE /runtime/folder-sources/:id`):
 * - Unassigning a folder source to `project: null` succeeds and settles `scheduleProjectMove` cleanly
 * - Dry-run preview returns exact counts without mutating DB
 * - Cross-origin / missing-Origin DELETE returns 403 and touches nothing
 * - Confirmed removal stops runtime watcher/scan, deletes all DB rows owned by that source across every
 *   collection (`files`, `file-metadata`, `file-events`, `file-references`, `file-keys`, `clip-links`,
 *   `tag-assignments`, `tag-overrides`, `publishes`, `audit-waivers`, `git-repos`, `git-commits`),
 *   strips removed file IDs from preserved `assets`, `versions` (including `thumbnail`), and `tasks`,
 *   keeps `PRAGMA foreign_key_check` clean, preserves other sources, and NEVER touches disk files.
 */
import fs from 'node:fs'
import path from 'node:path'
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { projectMovesSettled } from '@/audits/projectMove'
import { currentOs } from '@/storage'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

const tmp = tempDb('gg-source-remove-')
process.env.GG_CACHE_DIR = path.join(tmp, 'cache')
delete process.env.GG_AUTOSTART

let payload: Payload
let rt: typeof import('@/runtime')
let previewSourceRoute: typeof import('@/app/(frontend)/runtime/folder-sources/[id]/route').GET
let deleteSourceRoute: typeof import('@/app/(frontend)/runtime/folder-sources/[id]/route').DELETE

beforeAll(async () => {
  payload = await boot()
  rt = await import('@/runtime')
  const route = await import('@/app/(frontend)/runtime/folder-sources/[id]/route')
  previewSourceRoute = route.GET
  deleteSourceRoute = route.DELETE
})
afterAll(async () => {
  await rt?.stopRuntime()
  await payload?.destroy?.()
})

type Doc = { id: number } & Record<string, unknown>
const create = async (collection: string, data: Record<string, unknown>) =>
  (await payload.create({ collection: collection as never, data: data as never, depth: 0, overrideAccess: true })) as unknown as Doc
const countWhere = async (collection: string, where: Record<string, unknown>) =>
  (await payload.count({ collection: collection as never, where: where as never })).totalDocs

function routeReq(id: number | string, method: 'GET' | 'DELETE', opts: { origin?: string; query?: string } = {}) {
  const url = `http://127.0.0.1:3000/runtime/folder-sources/${id}${opts.query ? `?${opts.query}` : ''}`
  return new Request(url, {
    method,
    headers: {
      host: '127.0.0.1:3000',
      ...(opts.origin ? { origin: opts.origin } : {}),
    },
  })
}

describe('folder-source unassign and safe removal', () => {
  it('unassigns a folder source via project: null and settles scheduleProjectMove cleanly', async () => {
    const dir = path.join(tmp, 'unassign-folder')
    fs.mkdirSync(dir, { recursive: true })
    const project = await create('projects', { name: `unassign-proj-${Date.now()}` })
    const source = await create('folder-sources', {
      name: 'Unassignable',
      project: project.id,
      mappings: { [currentOs()]: dir },
      caseSensitive: 'auto',
    })
    expect(source.project).toBe(project.id)

    const updated = (await payload.update({
      collection: 'folder-sources',
      id: source.id,
      data: { project: null },
      depth: 0,
    })) as unknown as Doc
    expect(updated.project).toBeNull()
    await projectMovesSettled()

    const reloaded = (await payload.findByID({ collection: 'folder-sources', id: source.id, depth: 0 })) as unknown as Doc
    expect(reloaded.project).toBeNull()
  }, 60_000)

  it('previews counts, refuses cross-origin DELETE, cascades DB cleanup, preserves assets/versions/tasks, and never touches disk', async () => {
    const doomedDir = path.join(tmp, 'doomed-source')
    const keptDir = path.join(tmp, 'kept-source')
    fs.mkdirSync(doomedDir, { recursive: true })
    fs.mkdirSync(keptDir, { recursive: true })
    const diskFileA = path.join(doomedDir, 'hero.png')
    const diskFileB = path.join(doomedDir, 'hero_walk.glb')
    fs.writeFileSync(diskFileA, 'keep-me-on-disk-A')
    fs.writeFileSync(diskFileB, 'keep-me-on-disk-B')

    const project = await create('projects', { name: `remove-proj-${Date.now()}` })
    const doomed = await create('folder-sources', {
      name: 'Doomed folder',
      project: project.id,
      mappings: { [currentOs()]: doomedDir },
      caseSensitive: 'auto',
    })
    const kept = await create('folder-sources', {
      name: 'Kept folder',
      project: project.id,
      mappings: { [currentOs()]: keptDir },
      caseSensitive: 'auto',
    })

    const doomedSid = String(doomed.id)
    const keptSid = String(kept.id)

    const f1 = await mkFile(payload, { name: 'hero.png', relPath: 'hero.png', sourceId: doomedSid })
    const f2 = await mkFile(payload, { name: 'hero_walk.glb', relPath: 'hero_walk.glb', sourceId: doomedSid })
    const keptFile = await mkFile(payload, { name: 'keep.png', relPath: 'keep.png', sourceId: keptSid })

    // Satellite rows owned by doomed source
    await create('file-metadata', { fileRecordId: String(f1.id), analyzer: 'image', analyzerVersion: 1, checksum: 'c1', data: {}, analyzedAt: '2026-12-05T00:00:00.000Z' })
    await create('file-metadata', { fileRecordId: String(keptFile.id), analyzer: 'image', analyzerVersion: 1, checksum: 'ck', data: {}, analyzedAt: '2026-12-05T00:00:00.000Z' })
    await create('file-events', { fileRecordId: String(f1.id), sourceId: doomedSid, type: 'added', toPath: 'hero.png', at: '2026-12-05T00:00:00.000Z' })
    await create('file-events', { fileRecordId: 'orphan-ev', sourceId: doomedSid, type: 'removed', fromPath: 'old.png', at: '2026-12-05T00:00:00.000Z' })
    await create('file-references', { sourceFileId: String(f1.id), analyzer: 'godot', kind: 'texture', targetFileId: String(f2.id), targetPath: 'hero_walk.glb' })
    const incomingRef = await create('file-references', { sourceFileId: String(keptFile.id), analyzer: 'godot', kind: 'texture', targetFileId: String(f1.id), targetPath: 'hero.png', via: 'path' })
    await create('file-keys', { writerFileId: String(f1.id), analyzer: 'godot', key: 'uid://doomed', ownerFileId: String(f1.id) })
    const keptKey = await create('file-keys', { writerFileId: String(keptFile.id), analyzer: 'godot', key: 'uid://kept-points-doomed', ownerFileId: String(f1.id) })
    await create('clip-links', { modelId: String(f2.id), clipFileId: String(f1.id), state: 'use', clipFileName: 'hero.png', clipFilePath: 'hero.png' })

    const tag = await create('tags', { name: `rmtag-${Date.now()}`, scope: 'global' })
    await create('tag-assignments', { tag: tag.id, target: { relationTo: 'files', value: f1.id }, analyzer: 'image', analyzedAt: '2026-12-05T00:00:00.000Z' })
    await create('tag-overrides', { tag: tag.id, target: { relationTo: 'files', value: f1.id }, action: 'add' })
    await create('audit-waivers', { auditId: 'naming', code: 'BAD', fileId: String(f1.id), checksum: 'c1', reason: 'ok', at: '2026-12-05T00:00:00.000Z' })

    const gitRepo = await create('git-repos', { sourceId: doomedSid, rootRelPath: '' })
    await create('git-commits', { repo: gitRepo.id, oid: 'deadbeef00000001', message: 'initial', source: 'local' })

    // Preserved entities linking BOTH doomed files AND keptFile
    const asset = await create('assets', { project: project.id, name: 'Hero', assetType: 'character', files: [f1.id, keptFile.id] })
    const version = await create('versions', { asset: asset.id, files: [f1.id, f2.id, keptFile.id], thumbnail: f1.id })
    const task = await create('tasks', { project: project.id, title: 'Polish hero', files: [f2.id, keptFile.id] })

    // Publishes chain on doomed file (including supersedes self-FK)
    const pub1 = await create('publishes', { version: version.id, file: f1.id, publishedAt: '2026-12-05T00:00:00.000Z', checksumAtPublish: 'c1', status: 'superseded' })
    await create('publishes', { version: version.id, file: f1.id, publishedAt: '2026-12-05T01:00:00.000Z', checksumAtPublish: 'c2', supersedes: pub1.id, status: 'current' })

    // Start runtime so stopFolderSource is exercised against a live runtime entry
    await rt.startRuntime(payload)

    // 1. Dry-run preview via GET and DELETE?dryRun=1
    const getPrev = await previewSourceRoute(routeReq(doomed.id, 'GET'), { params: Promise.resolve({ id: String(doomed.id) }) })
    expect(getPrev.status).toBe(200)
    const previewJson = await getPrev.json()
    expect(previewJson).toEqual({
      sourceId: doomed.id,
      name: 'Doomed folder',
      files: 2,
      gitRepos: 1,
      linkedAssets: 1,
      linkedVersions: 1,
      linkedTasks: 1,
    })

    const delDry = await deleteSourceRoute(routeReq(doomed.id, 'DELETE', { origin: 'http://127.0.0.1:3000', query: 'dryRun=1' }), {
      params: Promise.resolve({ id: String(doomed.id) }),
    })
    expect(delDry.status).toBe(200)
    expect(await delDry.json()).toEqual(previewJson)

    // 2. Cross-origin and missing-Origin DELETE are refused with 403
    const badOrigin = await deleteSourceRoute(routeReq(doomed.id, 'DELETE', { origin: 'https://evil.example' }), {
      params: Promise.resolve({ id: String(doomed.id) }),
    })
    expect(badOrigin.status).toBe(403)
    const noOrigin = await deleteSourceRoute(routeReq(doomed.id, 'DELETE'), {
      params: Promise.resolve({ id: String(doomed.id) }),
    })
    expect(noOrigin.status).toBe(403)
    expect(await countWhere('folder-sources', { id: { equals: doomed.id } })).toBe(1)

    // 3. Confirmed same-origin DELETE cleans all DB rows owned by doomed source
    const delRes = await deleteSourceRoute(routeReq(doomed.id, 'DELETE', { origin: 'http://127.0.0.1:3000' }), {
      params: Promise.resolve({ id: String(doomed.id) }),
    })
    expect(delRes.status).toBe(200)
    expect(await delRes.json()).toEqual({
      removed: true,
      sourceId: doomed.id,
      counts: { files: 2, gitRepos: 1, linkedAssets: 1, linkedVersions: 1, linkedTasks: 1 },
    })

    // Folder source and all owned DB rows are gone
    expect(await countWhere('folder-sources', { id: { equals: doomed.id } })).toBe(0)
    expect(await countWhere('files', { sourceId: { equals: doomedSid } })).toBe(0)
    expect(await countWhere('file-metadata', { fileRecordId: { equals: String(f1.id) } })).toBe(0)
    expect(await countWhere('file-events', { sourceId: { equals: doomedSid } })).toBe(0)
    expect(await countWhere('file-references', { sourceFileId: { equals: String(f1.id) } })).toBe(0)
    expect(await countWhere('file-keys', { writerFileId: { equals: String(f1.id) } })).toBe(0)
    expect(await countWhere('clip-links', { modelId: { equals: String(f2.id) } })).toBe(0)
    expect(await countWhere('tag-assignments', { targetKey: { equals: `files:${f1.id}` } })).toBe(0)
    expect(await countWhere('tag-overrides', { targetKey: { equals: `files:${f1.id}` } })).toBe(0)
    expect(await countWhere('audit-waivers', { fileId: { equals: String(f1.id) } })).toBe(0)
    expect(await countWhere('publishes', { file: { equals: f1.id } })).toBe(0)
    expect(await countWhere('git-repos', { sourceId: { equals: doomedSid } })).toBe(0)
    expect(await countWhere('git-commits', { repo: { equals: gitRepo.id } })).toBe(0)

    // Incoming cross-source reference & key had their target/owner nulled cleanly
    const afterRef = (await payload.findByID({ collection: 'file-references', id: incomingRef.id, depth: 0 })) as unknown as Doc
    expect(afterRef.targetFileId).toBeNull()
    const afterKey = (await payload.findByID({ collection: 'file-keys', id: keptKey.id, depth: 0 })) as unknown as Doc
    expect(afterKey.ownerFileId).toBeNull()

    // Kept source and its files/metadata are untouched
    expect(await countWhere('folder-sources', { id: { equals: kept.id } })).toBe(1)
    expect(await countWhere('files', { id: { equals: keptFile.id } })).toBe(1)
    expect(await countWhere('file-metadata', { fileRecordId: { equals: String(keptFile.id) } })).toBe(1)

    // Assets, versions, and tasks SURVIVED with removed file IDs stripped and thumbnail nulled
    const afterAsset = (await payload.findByID({ collection: 'assets', id: asset.id, depth: 0 })) as unknown as Doc
    expect(afterAsset.files).toEqual([keptFile.id])
    const afterVersion = (await payload.findByID({ collection: 'versions', id: version.id, depth: 0 })) as unknown as Doc
    expect(afterVersion.files).toEqual([keptFile.id])
    expect(afterVersion.thumbnail).toBeNull()
    const afterTask = (await payload.findByID({ collection: 'tasks', id: task.id, depth: 0 })) as unknown as Doc
    expect(afterTask.files).toEqual([keptFile.id])

    // Zero SQLite foreign key violations
    const db = (payload.db as unknown as { drizzle: { all: (q: unknown) => Promise<unknown[]> } }).drizzle
    expect(await db.all(sql`PRAGMA foreign_key_check`)).toEqual([])

    // User files on disk are 100% untouched
    expect(fs.readFileSync(diskFileA, 'utf8')).toBe('keep-me-on-disk-A')
    expect(fs.readFileSync(diskFileB, 'utf8')).toBe('keep-me-on-disk-B')

    // Second DELETE returns 404
    const second = await deleteSourceRoute(routeReq(doomed.id, 'DELETE', { origin: 'http://127.0.0.1:3000' }), {
      params: Promise.resolve({ id: String(doomed.id) }),
    })
    expect(second.status).toBe(404)
  }, 60_000)
})
