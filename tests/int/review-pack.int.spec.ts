import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { Payload } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createPlaylist } from '@/model/playlists'
import { applyReviewReply, buildPortableReviewPack, noteDocToPlainText, previewReviewReply } from '@/model/reviewPack'
import { thumbnailKeyFor } from '@/runtime/fileResponse'
import { createCacheStore } from '@/storage'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-review-pack-')
let payload: Payload
let cacheDir: string
let prevCacheEnv: string | undefined

beforeAll(async () => {
  prevCacheEnv = process.env.GG_CACHE_DIR
  cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-rpack-cache-'))
  process.env.GG_CACHE_DIR = cacheDir
  payload = await boot()
})

afterAll(async () => {
  if (prevCacheEnv === undefined) delete process.env.GG_CACHE_DIR
  else process.env.GG_CACHE_DIR = prevCacheEnv
  await payload?.destroy?.()
  fs.rmSync(cacheDir, { recursive: true, force: true })
})

describe('Portable HTML5 Review Pack & offline reply import', () => {
  it('builds a self-contained HTML5 review pack and previews/applies offline feedback with draw-overs', async () => {
    const project = await payload.create({ collection: 'projects', data: { name: 'ReviewPackProject' } })
    const asset = await payload.create({
      collection: 'assets',
      data: { project: project.id, name: 'Dropship', assetType: 'prop', status: 'todo' },
    })
    const checksum = `sha256:${'a'.repeat(64)}`
    const file = await mkFile(payload, { name: 'dropship.glb', ext: 'glb', checksum })
    const version = await mkVersion(payload, asset.id, [file.id], { description: 'Blocking pass' })

    // Populate a cached WebP thumbnail
    const webp = await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 60, g: 120, b: 180 } } }).webp().toBuffer()
    const cache = createCacheStore({ dir: cacheDir })
    await cache.put(thumbnailKeyFor(checksum)!, webp)

    const playlist = await createPlaylist(payload, {
      projectId: Number(project.id),
      name: 'Sprint 4 Screening',
      kind: 'manual',
      versionIds: [Number(version.id)],
    })

    const pack = await buildPortableReviewPack(payload, playlist.id)
    expect(pack.itemCount).toBe(1)
    expect(pack.embeddedThumbCount).toBe(1)
    expect(pack.filename).toBe('review-pack-sprint-4-screening.html')
    expect(pack.html).toContain('<!DOCTYPE html>')
    expect(pack.html).toContain('data:image/webp;base64,')
    expect(pack.html).not.toMatch(/https?:\/\//i)

    const reply = {
      schema: 1,
      playlistId: playlist.id,
      playlistName: 'Sprint 4 Screening',
      reviewer: 'Lead Artist',
      exportedAt: new Date().toISOString(),
      decisions: [
        {
          versionId: Number(version.id),
          assetName: 'Dropship',
          versionNumber: Number(version.number),
          status: 'needs-changes',
          note: 'Tighten fuselage seam',
          fileId: Number(file.id),
          strokes: [
            {
              kind: 'rect' as const,
              color: '#e03131',
              size: 0.008,
              x1: 0.2,
              y1: 0.25,
              x2: 0.6,
              y2: 0.55,
            },
          ],
        },
        {
          versionId: 999999,
          status: 'approved',
        },
      ],
    }

    const preview = await previewReviewReply(payload, reply)
    expect(preview.statusChanges).toBe(1)
    expect(preview.notesToAdd).toBe(1)
    expect(preview.strokesToAdd).toBe(1)
    expect(preview.missingVersions).toEqual([999999])

    const applied = await applyReviewReply(payload, reply)
    expect(applied).toEqual({ appliedStatuses: 1, notesCreated: 1, skippedMissing: 1 })

    const updatedVer = await payload.findByID({ collection: 'versions', id: version.id, depth: 0 })
    expect(updatedVer.reviewStatus).toBe('needs-changes')

    const notes = await payload.find({ collection: 'notes', limit: 10, depth: 0 })
    expect(notes.docs.length).toBeGreaterThanOrEqual(1)
    const createdNote = notes.docs.find((n) => (n.target as { value?: unknown })?.value === Number(version.id))!
    expect(noteDocToPlainText(createdNote.body)).toContain('[Lead Artist] Tighten fuselage seam')
    expect((createdNote.annotation as { strokes?: unknown[] })?.strokes).toHaveLength(1)
  })
})
