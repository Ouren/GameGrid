/**
 * Wave 5 tests:
 *  - `audioHygieneAudit` & `evaluateAudioHygiene`
 *  - `buildFileManifestRows`, `manifestToCsv` (CSV formula neutralization), and `manifestToJson`
 *  - `extractDominantColors` texture palette extraction
 */
import os from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('next/cache', () => ({ revalidatePath: () => {} }))

import { audioHygieneAudit, evaluateAudioHygiene } from '@/audits/audioHygiene'
import { runPage, startAudit } from '@/audits/run'
import { extractDominantColors } from '@/components/preview/textureInspectorMath'
import { buildFileManifestRows, manifestToCsv, manifestToJson } from '@/model/fileManifest'
import { setReviewStatus } from '@/model/review'
import { setTagOverride } from '@/model/tags'
import { currentOs } from '@/storage'

import { boot, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-wave5-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

async function makeProject(name: string) {
  const project = await payload.create({ collection: 'projects', data: { name } })
  const source = await payload.create({
    collection: 'folder-sources',
    data: {
      project: project.id,
      name: `${name}-src`,
      mappings: { [currentOs()]: path.join(os.tmpdir(), `gg-wave5-${name}`) },
      caseSensitive: 'auto',
    } as never,
  })
  return { projectId: Number(project.id), sourceId: String(source.id) }
}

describe('audio hygiene audit', () => {
  it('flags uncompressed long audio, oversampled rates, >16-bit PCM, clipping peaks, and stereo short SFX', () => {
    const bad = evaluateAudioHygiene(
      { id: 1, sourceId: '1', relPath: 'audio/sfx/explosion.wav', assetType: 'audio', size: 12_000_000 },
      [
        {
          analyzer: 'audio',
          data: {
            lossless: true,
            durationS: 42.5,
            sampleRate: 96_000,
            bitDepth: 24,
            channels: 2,
            peaks: [120, 255, 255, 255, 200],
          },
        },
      ],
    )
    expect(bad.map((f) => f.code)).toEqual([
      'uncompressed-long-audio',
      'oversampled-audio',
      'high-bit-depth',
      'clipping-audio',
    ])

    const stereoShort = evaluateAudioHygiene(
      { id: 2, sourceId: '1', relPath: 'audio/sfx/footstep.ogg', assetType: 'audio' },
      [{ analyzer: 'audio', data: { lossless: false, durationS: 0.4, sampleRate: 48_000, channels: 2, peaks: [80, 120] } }],
    )
    expect(stereoShort.map((f) => f.code)).toEqual(['stereo-short-sfx'])

    // Music/UI folders should be exempt from stereo-short-sfx.
    const musicStinger = evaluateAudioHygiene(
      { id: 3, sourceId: '1', relPath: 'audio/music/stinger_win.ogg', assetType: 'audio' },
      [{ analyzer: 'audio', data: { lossless: false, durationS: 3.0, sampleRate: 48_000, channels: 2, peaks: [90, 140] } }],
    )
    expect(musicStinger).toEqual([])

    const cleanSfx = evaluateAudioHygiene(
      { id: 4, sourceId: '1', relPath: 'audio/sfx/click_mono.wav', assetType: 'audio' },
      [{ analyzer: 'audio', data: { lossless: true, durationS: 0.25, sampleRate: 48_000, bitDepth: 16, channels: 1, peaks: [60, 180] } }],
    )
    expect(cleanSfx).toEqual([])
  })

  it('runs end-to-end through the audit runner against Payload', async () => {
    const { projectId, sourceId } = await makeProject('AudioAuditProj')
    const f = await mkFile(payload, { sourceId, name: 'theme.wav', relPath: 'audio/theme.wav', ext: 'wav', assetType: 'audio', size: 9_000_000 })
    await payload.create({
      collection: 'file-metadata',
      data: {
        fileRecordId: String(f.id),
        analyzer: 'audio',
        analyzerVersion: 1,
        checksum: 'aud1',
        analyzedAt: new Date().toISOString(),
        data: { lossless: true, durationS: 65, sampleRate: 48_000, bitDepth: 16, channels: 2 },
      },
    })

    const { runId, done } = await startAudit(payload, audioHygieneAudit.id, projectId)
    await done
    const page = await runPage(payload, runId, {})
    expect(page.findings.map((x) => [x.code, x.path])).toEqual([['uncompressed-long-audio', 'audio/theme.wav']])
  })
})

describe('file manifest export (CSV + JSON)', () => {
  it('collects DB specs, review status, and tags while neutralizing CSV formula prefixes', async () => {
    const { projectId, sourceId } = await makeProject('ManifestProj')
    const asset = await payload.create({
      collection: 'assets',
      data: { project: projectId, name: '=HERO_SWORD', assetType: 'prop', status: 'approved' },
    })
    const tex = await mkFile(payload, { sourceId, name: '+sword_albedo.png', relPath: 'art/+sword_albedo.png', ext: 'png', assetType: 'image', size: 4096 })
    await payload.create({
      collection: 'file-metadata',
      data: {
        fileRecordId: String(tex.id),
        analyzer: 'image',
        analyzerVersion: 1,
        checksum: 'tex1',
        analyzedAt: new Date().toISOString(),
        data: { width: 1024, height: 1024 },
      },
    })
    const v1 = await mkVersion(payload, Number(asset.id), [Number(tex.id)], { number: 1 })
    await setReviewStatus(payload, Number(v1.id), 'approved', { note: 'Ship' })
    await setTagOverride(payload, { relationTo: 'files', value: Number(tex.id) }, 'pbr-ready', 'add')

    const rows = await buildFileManifestRows(payload, [Number(tex.id), Number(tex.id)])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: Number(tex.id),
      name: '+sword_albedo.png',
      asset: '=HERO_SWORD',
      version: 1,
      reviewStatus: 'approved',
      category: 'texture',
      dimensions: '1024x1024',
      tags: ['pbr-ready'],
    })

    const csv = manifestToCsv(rows)
    expect(csv).toContain('"\'+sword_albedo.png"')
    expect(csv).toContain('"\'=HERO_SWORD"')
    expect(csv).toContain('"1024x1024"')

    const parsedJson = JSON.parse(manifestToJson(rows)) as { count: number; files: typeof rows }
    expect(parsedJson.count).toBe(1)
    expect(parsedJson.files[0]?.name).toBe('+sword_albedo.png')
  })
})

describe('dominant texture palette extractor', () => {
  it('extracts merged dominant colors, skips transparent pixels, and handles blank images', () => {
    // 100 pixels: 50 opaque red (220,30,30), 30 opaque blue (30,80,220), 20 fully transparent pixels
    const buf = new Uint8ClampedArray(100 * 4)
    for (let p = 0; p < 100; p++) {
      const i = p * 4
      if (p < 50) {
        buf[i] = 220
        buf[i + 1] = 30
        buf[i + 2] = 30
        buf[i + 3] = 255
      } else if (p < 80) {
        buf[i] = 30
        buf[i + 1] = 80
        buf[i + 2] = 220
        buf[i + 3] = 255
      } else {
        buf[i] = 0
        buf[i + 1] = 255
        buf[i + 2] = 0
        buf[i + 3] = 0
      }
    }
    const swatches = extractDominantColors(buf, 10, 10, 4)
    expect(swatches).toHaveLength(2)
    expect(swatches[0]?.hex).toBe('#dc1e1e')
    expect(swatches[0]?.share).toBeCloseTo(50 / 80, 2)
    expect(swatches[1]?.hex).toBe('#1e50dc')
    expect(swatches[1]?.share).toBeCloseTo(30 / 80, 2)

    const empty = new Uint8ClampedArray(16 * 4)
    expect(extractDominantColors(empty, 4, 4, 6)).toEqual([])
  })
})
