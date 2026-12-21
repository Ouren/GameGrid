import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { noteDocToPlainText, plainTextToNoteDoc, validateNoteBody } from '@/model/noteBody'
import { loadVersionPreview } from '@/model/versionPreview'
import { currentOs } from '@/storage'
import { identityKey } from '@/storage/paths'

import { boot, mkFile, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-version-preview-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

describe('noteBody plain-text conversion', () => {
  it('round-trips multi-line reviewer notes into valid NoteDoc values', () => {
    const doc = plainTextToNoteDoc('First line\n\nThird line\x07')
    expect(() => validateNoteBody(doc)).not.toThrow()
    expect(noteDocToPlainText(doc)).toBe('First line\nThird line')
    expect(noteDocToPlainText(null)).toBe('')
  })
})

describe('loadVersionPreview', () => {
  it('matches v(n-1) counterparts, skips code files, computes spec deltas, and rolls up version budgets', async () => {
    const proj = await payload.create({
      collection: 'projects',
      data: { name: 'PreviewProj', settings: { budgets: { texture: { maxWidth: 1024, maxHeight: 1024 } } } } as never,
    })
    const src = await payload.create({
      collection: 'folder-sources',
      data: { name: 'Src', project: proj.id, mappings: { [currentOs()]: 'Z:/fake-vp' }, caseSensitive: 'auto' },
    })
    const f1 = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'art/hero_v1.png',
      name: 'hero_v1.png',
      ext: 'png',
      assetType: 'image',
      identityKey: identityKey('art/hero_v1.png', false),
      size: 1024,
    })
    const f2 = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'art/hero_v2.png',
      name: 'hero_v2.png',
      ext: 'png',
      assetType: 'image',
      identityKey: identityKey('art/hero_v2.png', false),
      size: 4096,
    })
    const code = await mkFile(payload, {
      sourceId: String(src.id),
      relPath: 'scripts/hero.gd',
      name: 'hero.gd',
      ext: 'gd',
      class: 'code',
      assetType: 'other',
      identityKey: identityKey('scripts/hero.gd', false),
      size: 200,
    })

    await payload.create({
      collection: 'file-metadata',
      data: { fileRecordId: String(f1.id), analyzer: 'image', analyzerVersion: 1, checksum: 'sha256:1', analyzedAt: new Date().toISOString(), data: { width: 512, height: 512 } } as never,
    })
    await payload.create({
      collection: 'file-metadata',
      data: { fileRecordId: String(f2.id), analyzer: 'image', analyzerVersion: 1, checksum: 'sha256:2', analyzedAt: new Date().toISOString(), data: { width: 2048, height: 2048 } } as never,
    })

    const asset = await payload.create({
      collection: 'assets',
      data: { name: 'HeroTex', project: proj.id, assetType: 'character' } as never,
    })
    await payload.create({
      collection: 'versions',
      data: { asset: asset.id, number: 1, files: [f1.id] } as never,
    })
    const v2 = await payload.create({
      collection: 'versions',
      data: { asset: asset.id, number: 2, files: [f2.id, code.id] } as never,
    })

    const loaded = await loadVersionPreview(payload, v2, { projectId: Number(proj.id) })
    expect(loaded.versionNumber).toBe(2)
    expect(loaded.truncatedCount).toBe(0)
    expect(loaded.siblingVersions).toHaveLength(1)

    const imgItem = loaded.previewItems.find((i) => i.id === Number(f2.id))!
    expect(imgItem.isCode).toBe(false)
    expect(imgItem.budget?.status).toBe('warn')
    expect(imgItem.deltas?.length).toBeGreaterThan(0)

    const codeItem = loaded.previewItems.find((i) => i.id === Number(code.id))!
    expect(codeItem.isCode).toBe(true)
    expect(codeItem.budget).toBeNull()
    expect(codeItem.source).toBeNull()

    expect(loaded.budgetEvaluation?.status).toBe('warn')
    expect(loaded.budgetEvaluation?.violations.some((v) => v.message.startsWith('hero_v2.png:'))).toBe(true)
  })
})
