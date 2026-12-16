import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'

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

  it('caps offline review pack strokes at 32 and accepts a max-length note with reviewer prefix', async () => {
    const project = await payload.create({ collection: 'projects', data: { name: 'LimitsPackProject' } })
    const asset = await payload.create({
      collection: 'assets',
      data: { project: project.id, name: 'Rover', assetType: 'prop', status: 'todo' },
    })
    const file = await mkFile(payload, { name: 'rover.glb', ext: 'glb', checksum: `sha256:${'b'.repeat(64)}` })
    const version = await mkVersion(payload, asset.id, [file.id], { description: 'Limits check' })
    const playlist = await createPlaylist(payload, {
      projectId: Number(project.id),
      name: 'Limits Queue',
      kind: 'manual',
      versionIds: [Number(version.id)],
    })

    const pack = await buildPortableReviewPack(payload, playlist.id)
    const dataMatch = pack.html.match(/<script id="gg-pack-data" type="application\/json">([\s\S]*?)<\/script>/)
    const scriptMatch = pack.html.match(/<\/script>\s*<script>([\s\S]*?)<\/script>\s*<\/body>/)
    expect(dataMatch?.[1]).toBeTruthy()
    expect(scriptMatch?.[1]).toBeTruthy()

    const elements = new Map<string, Record<string, unknown>>()
    const mkEl = (id: string) => {
      const listeners = new Map<string, Array<(e: unknown) => void>>()
      const el: Record<string, unknown> = {
        id,
        style: {},
        value: id === 'draw-tool' ? 'rect' : id === 'draw-color' ? '#e03131' : id === 'reviewer-name' ? 'Alice' : '',
        textContent: id === 'gg-pack-data' ? dataMatch![1] : '',
        innerHTML: '',
        appendChild: () => {},
        removeAttribute: () => {},
        remove: () => {},
        click: () => {},
        setPointerCapture: () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
        getContext: () => ({
          clearRect: () => {},
          beginPath: () => {},
          moveTo: () => {},
          lineTo: () => {},
          stroke: () => {},
          strokeRect: () => {},
        }),
        addEventListener: (ev: string, fn: (e: unknown) => void) => {
          const arr = listeners.get(ev) ?? []
          arr.push(fn)
          listeners.set(ev, arr)
        },
        _emit: (ev: string, payloadEv: unknown) => {
          for (const fn of listeners.get(ev) ?? []) fn(payloadEv)
        },
      }
      elements.set(id, el)
      return el
    }

    let capturedReplyJson = ''
    const winListeners = new Map<string, Array<(e: unknown) => void>>()
    const documentStub = {
      getElementById: (id: string) => elements.get(id) ?? mkEl(id),
      createElement: (tag: string) => mkEl(`__created_${tag}`),
      body: { appendChild: () => {} },
    }
    const windowStub = {
      addEventListener: (ev: string, fn: (e: unknown) => void) => {
        const arr = winListeners.get(ev) ?? []
        arr.push(fn)
        winListeners.set(ev, arr)
      },
    }

    vm.runInNewContext(scriptMatch![1]!, {
      document: documentStub,
      window: windowStub,
      setTimeout: () => 0,
      Blob: class FakeBlob {
        constructor(parts: string[]) {
          capturedReplyJson = parts.join('')
        }
      },
      URL: { createObjectURL: () => 'blob:test', revokeObjectURL: () => {} },
    })

    const canvas = elements.get('draw-canvas') as { _emit: (ev: string, e: unknown) => void }
    for (let i = 0; i < 35; i++) {
      canvas._emit('pointerdown', { pointerId: 1, clientX: 10 + i, clientY: 10 + i })
      for (const fn of winListeners.get('pointerup') ?? []) fn({})
    }
    ;(elements.get('export-reply-btn') as { onclick: () => void }).onclick()

    const exported = JSON.parse(capturedReplyJson) as { decisions: Array<{ strokes?: unknown[] }> }
    expect(exported.decisions[0]!.strokes).toHaveLength(32)

    const longNote = 'x'.repeat(4000)
    const applied = await applyReviewReply(payload, {
      schema: 1,
      reviewer: 'Alice',
      decisions: [{ versionId: Number(version.id), status: 'needs-changes', note: longNote }],
    })
    expect(applied.appliedStatuses).toBe(1)
    expect(applied.notesCreated).toBe(1)
  })
})
