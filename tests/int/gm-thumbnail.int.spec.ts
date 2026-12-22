/**
 * Tests for GameMaker thumbnail resolution and room overview poster rendering:
 * - Delegated thumbnails: sprite -> first frame, font -> atlas, tileset/object -> referenced sprite
 *   first frame (cycle-safe parent walking), room -> representative layer sprite fallback.
 * - Room overview posters: server-side sharp compositing of sanitized background colour + background,
 *   tile, asset, and instance sprites, cached in CacheStore under a versioned key, bounded and safe
 *   against missing/code sprites, invalid dimensions, and path traversal.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Payload } from 'payload'
import sharp from 'sharp'
import { afterAll, describe, expect, it, vi } from 'vitest'

import {
  computeRoomThumbDimensions,
  enqueueGameMakerRoomThumbnails,
  isSafeRoomRefPath,
  renderGameMakerRoomThumbnail,
  resolveGameMakerThumbnail,
  resolveGameMakerThumbnailTarget,
  roomThumbnailHashFor,
  roomThumbnailKeyFor,
  sanitizeRoomBgColor,
} from '@/runtime/gmThumbnail'
import { JobQueue } from '@/jobs'
import { CodeFileExcludedError, createCacheStore, type FileAccess, type FileDoc } from '@/storage'

interface M {
  fileRecordId: string
  analyzer: string
  data: Record<string, unknown> | null
  error?: string | null
}
interface R {
  sourceFileId: string
  analyzer: string
  kind: string
  targetPath?: string
  targetFileId?: string | null
}

function fakePayload(meta: M[], refs: R[] = []): Payload {
  const matchClause = (row: Record<string, unknown>, c: Record<string, Record<string, unknown>>): boolean => {
    for (const [field, cond] of Object.entries(c)) {
      const val = row[field]
      if ('equals' in cond && String(val) !== String(cond.equals)) return false
      if ('in' in cond && Array.isArray(cond.in) && !cond.in.map(String).includes(String(val))) return false
      if ('exists' in cond && cond.exists === true && (val === null || val === undefined || val === '')) return false
    }
    return true
  }
  return {
    async find(args: { collection: string; where: Record<string, unknown>; limit?: number }) {
      const clauses = (args.where.and as Record<string, Record<string, unknown>>[] | undefined) ?? [args.where as Record<string, Record<string, unknown>>]
      const list = args.collection === 'file-metadata' ? (meta as unknown as Record<string, unknown>[]) : (refs as unknown as Record<string, unknown>[])
      const matched = list.filter((row) => clauses.every((c) => matchClause(row, c)))
      return { docs: typeof args.limit === 'number' && args.limit > 0 ? matched.slice(0, args.limit) : matched }
    },
  } as unknown as Payload
}

function fakeAccess(docs: Record<string, FileDoc>, contents: Record<string, Uint8Array>): { access: FileAccess; readBytesSpy: ReturnType<typeof vi.fn> } {
  const readBytesSpy = vi.fn(async (id: string | number) => {
    const doc = docs[String(id)]
    if (!doc) throw new Error('not found')
    if (doc.class === 'code') throw new CodeFileExcludedError(doc.relPath)
    const bytes = contents[String(id)]
    if (!bytes) throw new Error('missing bytes')
    return bytes
  })
  const access = {
    async get(id: string | number) {
      const doc = docs[String(id)]
      if (!doc) return null
      if (doc.class === 'code') throw new CodeFileExcludedError(doc.relPath)
      if (doc.status !== 'present') return null
      return doc
    },
    readBytes: readBytesSpy,
  } as unknown as FileAccess
  return { access, readBytesSpy }
}

const checksumOf = (ch: string) => `sha256:${ch.repeat(64)}`
const makeDoc = (overrides: Partial<FileDoc> & { id: number; name: string; relPath: string }): FileDoc => ({
  sourceId: '1',
  identityKey: overrides.relPath,
  ext: overrides.name.split('.').pop() ?? '',
  kind: 'file',
  class: 'asset',
  assetType: 'other',
  status: 'present',
  size: 128,
  mtimeMs: 1,
  checksum: checksumOf('a'),
  firstSeenAt: '2026-01-01T00:00:00Z',
  lastSeenAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  createdAt: '2026-01-01T00:00:00Z',
  ...overrides,
})

const solidPng = async (w: number, h: number, rgb: { r: number; g: number; b: number; alpha?: number }) => {
  const buf = await sharp({
    create: { width: w, height: h, channels: 4, background: { r: rgb.r, g: rgb.g, b: rgb.b, alpha: rgb.alpha ?? 1 } },
  })
    .png()
    .toBuffer()
  return new Uint8Array(buf)
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-gm-room-thumb-'))
afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('room thumbnail helpers', () => {
  it('sanitizes ABGR integers and strict #rrggbb strings while rejecting untrusted inputs', () => {
    // 0xff336699 in ABGR -> R=0x99 (153), G=0x66 (102), B=0x33 (51), A=255
    expect(sanitizeRoomBgColor(0xff336699)).toEqual({ r: 0x99, g: 0x66, b: 0x33, alpha: 1 })
    expect(sanitizeRoomBgColor(0x00112233)).toEqual({ r: 0x33, g: 0x22, b: 0x11, alpha: 0 })
    expect(sanitizeRoomBgColor('#2244aa')).toEqual({ r: 0x22, g: 0x44, b: 0xaa, alpha: 1 })
    for (const bad of ['#fff', 'rgb(1,2,3)', 'url(javascript:alert(1))', 'red', Number.NaN, Number.POSITIVE_INFINITY, null, undefined, {}]) {
      expect(sanitizeRoomBgColor(bad), String(bad)).toBeNull()
    }
  })

  it('rejects path-traversal and unsafe room reference paths', () => {
    expect(isSafeRoomRefPath('sprites/s_hero/s_hero.yy')).toBe(true)
    expect(isSafeRoomRefPath('objects/o_player/o_player.yy')).toBe(true)
    for (const bad of [
      '',
      '../etc/passwd',
      'sprites/../../secret.png',
      '/etc/passwd',
      'C:/Windows/win.ini',
      'sprites\\s_hero\\s_hero.yy',
      'sprites/s_hero/./s_hero.yy',
      'sprites/bad\u0000name.yy',
      'a'.repeat(513),
      null,
    ]) {
      expect(isSafeRoomRefPath(bad), String(bad)).toBe(false)
    }
  })

  it('computes aspect-preserving dimensions <= 256px and rejects invalid dimensions', () => {
    expect(computeRoomThumbDimensions(1024, 768)).toEqual({ outW: 256, outH: 192, scaleX: 0.25, scaleY: 0.25 })
    expect(computeRoomThumbDimensions(320, 640)).toEqual({ outW: 128, outH: 256, scaleX: 0.4, scaleY: 0.4 })
    expect(computeRoomThumbDimensions(0, 640)).toBeNull()
    expect(computeRoomThumbDimensions(640, 0)).toBeNull()
    expect(computeRoomThumbDimensions(-100, 100)).toBeNull()
    expect(computeRoomThumbDimensions(Number.NaN, 100)).toBeNull()
  })

  it('builds a versioned room thumbnail cache key only for valid sha256 checksums', () => {
    expect(roomThumbnailKeyFor(checksumOf('f'))).toBe(`thumbnails/gm-room-v1-${'f'.repeat(64)}-256.webp`)
    expect(roomThumbnailKeyFor('sha256:short')).toBeNull()
    expect(roomThumbnailKeyFor('../escape')).toBeNull()
    expect(roomThumbnailKeyFor(null)).toBeNull()
  })
})

describe('resolveGameMakerThumbnailTarget', () => {
  it('resolves sprite, font, tileset, inherited object, and room representative sprite targets safely', async () => {
    const p = fakePayload(
      [
        { fileRecordId: '1', analyzer: 'gamemaker', data: { resourceType: 'sprite', frameFiles: [{ fileRecordId: null }, { fileRecordId: 101 }] } },
        { fileRecordId: '2', analyzer: 'gamemaker', data: { resourceType: 'font', atlasFileRecordId: 102 } },
        { fileRecordId: '3', analyzer: 'gamemaker', data: { resourceType: 'tileset' } },
        { fileRecordId: '4', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '5', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '6', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '7', analyzer: 'gamemaker', data: { resourceType: 'sound' } },
        { fileRecordId: '8', analyzer: 'gamemaker', data: { resourceType: 'room', width: 640, height: 360 } },
        { fileRecordId: '9', analyzer: 'gamemaker', data: { resourceType: 'room', width: 640, height: 360 } },
        { fileRecordId: '10', analyzer: 'gamemaker', data: { resourceType: 'room', width: 0, height: 360 } },
        { fileRecordId: '11', analyzer: 'gamemaker', data: { resourceType: 'room', width: 640, height: 360 } },
      ],
      [
        { sourceFileId: '3', analyzer: 'gamemaker', kind: 'tileset-sprite', targetFileId: '1' },
        { sourceFileId: '4', analyzer: 'gamemaker', kind: 'parent-object', targetFileId: '5' },
        { sourceFileId: '5', analyzer: 'gamemaker', kind: 'sprite', targetFileId: '1' },
        { sourceFileId: '6', analyzer: 'gamemaker', kind: 'parent-object', targetFileId: '6' }, // self-cycle
        { sourceFileId: '8', analyzer: 'gamemaker', kind: 'background', targetFileId: '1' },
        { sourceFileId: '9', analyzer: 'gamemaker', kind: 'instance', targetFileId: '4' }, // resolves via inherited parent object
        { sourceFileId: '10', analyzer: 'gamemaker', kind: 'background', targetFileId: '1' }, // invalid room width -> null
      ],
    )
    expect(await resolveGameMakerThumbnailTarget(p, 1)).toBe(101)
    expect(await resolveGameMakerThumbnailTarget(p, 2)).toBe(102)
    expect(await resolveGameMakerThumbnailTarget(p, 3)).toBe(101)
    expect(await resolveGameMakerThumbnailTarget(p, 4)).toBe(101)
    expect(await resolveGameMakerThumbnailTarget(p, 6)).toBeNull()
    expect(await resolveGameMakerThumbnailTarget(p, 7)).toBeNull()
    expect(await resolveGameMakerThumbnailTarget(p, 8)).toBe(101)
    expect(await resolveGameMakerThumbnailTarget(p, 9)).toBe(101)
    expect(await resolveGameMakerThumbnailTarget(p, 10)).toBeNull()
    expect(await resolveGameMakerThumbnailTarget(p, 11)).toBeNull()
    expect(await resolveGameMakerThumbnailTarget(p, 999)).toBeNull()
  })
})

describe('renderGameMakerRoomThumbnail & resolveGameMakerThumbnail', () => {
  it('renders a composited <=256px WebP from background colour, tile layer, asset sprite, and instance sprites and caches it', async () => {
    const cache = createCacheStore({ dir: path.join(tmpDir, 'cache-composite') })
    const heroPng = await solidPng(64, 64, { r: 240, g: 30, b: 30 }) // bright red square
    const propPng = await solidPng(64, 64, { r: 30, g: 220, b: 60 }) // bright green square
    // 2-tile sheet (tile 0 empty, tile 1 bright yellow 32x32)
    const tileSheetBuf = await sharp({
      create: { width: 64, height: 32, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .composite([{ input: Buffer.from(await solidPng(32, 32, { r: 245, g: 220, b: 20 })), left: 32, top: 0 }])
      .png()
      .toBuffer()

    // Background colour 0xffcc6622 -> R=0x22 (34), G=0x66 (102), B=0xcc (204) (sky blue)
    const roomJson = JSON.stringify({
      $GMRoom: 'v1',
      name: 'rm_level1',
      roomSettings: { Width: 512, Height: 256 },
      layers: [
        {
          $GMRBackgroundLayer: 'v1',
          name: 'Background',
          depth: 300,
          visible: true,
          colour: 0xffcc6622,
          spriteId: null,
        },
        {
          $GMRTileLayer: 'v1',
          name: 'Tiles',
          depth: 200,
          visible: true,
          tilesetId: { name: 'ts_ground', path: 'tilesets/ts_ground/ts_ground.yy' },
          tiles: {
            SerialiseWidth: 16,
            SerialiseHeight: 8,
            // Place tile #1 across the bottom row (row 7)
            TileSerialiseData: [...new Array(16 * 7).fill(0), ...new Array(16).fill(1)],
          },
        },
        {
          $GMRAssetLayer: 'v1',
          name: 'Props',
          depth: 150,
          visible: true,
          assets: [
            {
              $GMRSpriteGraphic: 'v1',
              name: 'prop_1',
              spriteId: { name: 's_prop', path: 'sprites/s_prop/s_prop.yy' },
              x: 384,
              y: 64,
              scaleX: 1,
              scaleY: 1,
            },
          ],
        },
        {
          $GMRInstanceLayer: 'v1',
          name: 'Instances',
          depth: 100,
          visible: true,
          instances: [
            {
              name: 'inst_hero',
              objectId: { name: 'o_hero', path: 'objects/o_hero/o_hero.yy' },
              x: 64,
              y: 64,
              scaleX: 1,
              scaleY: 1,
            },
          ],
        },
      ],
    })

    const roomDoc = makeDoc({ id: 10, name: 'rm_level1.yy', relPath: 'rooms/rm_level1/rm_level1.yy', checksum: checksumOf('1') })
    const docs: Record<string, FileDoc> = {
      '10': roomDoc,
      '101': makeDoc({ id: 101, name: 'hero.png', relPath: 'sprites/s_hero/hero.png', checksum: checksumOf('2') }),
      '102': makeDoc({ id: 102, name: 'prop.png', relPath: 'sprites/s_prop/prop.png', checksum: checksumOf('3') }),
      '103': makeDoc({ id: 103, name: 'tiles.png', relPath: 'sprites/s_tiles/tiles.png', checksum: checksumOf('4') }),
    }
    const { access, readBytesSpy } = fakeAccess(docs, {
      '10': new TextEncoder().encode(roomJson),
      '101': heroPng,
      '102': propPng,
      '103': new Uint8Array(tileSheetBuf),
    })

    const payload = fakePayload(
      [
        { fileRecordId: '10', analyzer: 'gamemaker', data: { resourceType: 'room', width: 512, height: 256 } },
        { fileRecordId: '20', analyzer: 'gamemaker', data: { resourceType: 'object', name: 'o_hero' } },
        { fileRecordId: '21', analyzer: 'gamemaker', data: { resourceType: 'object', name: 'o_hero_parent' } },
        { fileRecordId: '30', analyzer: 'gamemaker', data: { resourceType: 'sprite', width: 64, height: 64, xorigin: 0, yorigin: 0, frameFiles: [{ fileRecordId: 101 }] } },
        { fileRecordId: '31', analyzer: 'gamemaker', data: { resourceType: 'sprite', width: 64, height: 64, xorigin: 0, yorigin: 0, frameFiles: [{ fileRecordId: 102 }] } },
        { fileRecordId: '32', analyzer: 'gamemaker', data: { resourceType: 'sprite', width: 64, height: 32, frameFiles: [{ fileRecordId: 103 }] } },
        { fileRecordId: '40', analyzer: 'gamemaker', data: { resourceType: 'tileset', tileWidth: 32, tileHeight: 32 } },
      ],
      [
        { sourceFileId: '10', analyzer: 'gamemaker', kind: 'instance', targetPath: 'objects/o_hero/o_hero.yy', targetFileId: '20' },
        { sourceFileId: '10', analyzer: 'gamemaker', kind: 'asset-sprite', targetPath: 'sprites/s_prop/s_prop.yy', targetFileId: '31' },
        { sourceFileId: '10', analyzer: 'gamemaker', kind: 'tileset', targetPath: 'tilesets/ts_ground/ts_ground.yy', targetFileId: '40' },
        { sourceFileId: '20', analyzer: 'gamemaker', kind: 'parent-object', targetPath: 'objects/o_hero_parent/o_hero_parent.yy', targetFileId: '21' },
        { sourceFileId: '21', analyzer: 'gamemaker', kind: 'sprite', targetPath: 'sprites/s_hero/s_hero.yy', targetFileId: '30' },
        { sourceFileId: '40', analyzer: 'gamemaker', kind: 'tileset-sprite', targetPath: 'sprites/s_tiles/s_tiles.yy', targetFileId: '32' },
      ],
    )

    const expectedHash = roomThumbnailHashFor(roomDoc.checksum, [checksumOf('2'), checksumOf('3'), checksumOf('4')])
    const first = await renderGameMakerRoomThumbnail({ payload, access, cache, doc: roomDoc })
    expect(first).not.toBeNull()
    expect(first!.etag).toBe(`"sha256:${expectedHash}-gm-room-v1-256"`)

    const imgMeta = await sharp(first!.bytes).metadata()
    expect(imgMeta.format).toBe('webp')
    expect(imgMeta.width).toBe(256)
    expect(imgMeta.height).toBe(128)

    // Sample pixels from the rendered WebP to verify background + instance + asset + tiles composited at expected positions.
    const { data, info } = await sharp(first!.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    const pixelAt = (x: number, y: number) => {
      const i = (y * info.width + x) * 4
      return [data[i]!, data[i + 1]!, data[i + 2]!]
    }
    // Top-left (8, 8): sky blue background (R~34, G~102, B~204)
    const bgPx = pixelAt(8, 8)
    expect(bgPx[2]).toBeGreaterThan(bgPx[0] + 100)
    // Hero instance at room (64..128, 64..128) -> thumb (32..64, 32..64): bright red
    const heroPx = pixelAt(48, 48)
    expect(heroPx[0]).toBeGreaterThan(180)
    expect(heroPx[1]).toBeLessThan(80)
    // Prop asset at room (384..448, 64..128) -> thumb (192..224, 32..64): bright green
    const propPx = pixelAt(208, 48)
    expect(propPx[1]).toBeGreaterThan(170)
    expect(propPx[0]).toBeLessThan(80)
    // Bottom tile row at thumb y~120: bright yellow
    const tilePx = pixelAt(128, 120)
    expect(tilePx[0]).toBeGreaterThan(180)
    expect(tilePx[1]).toBeGreaterThan(160)
    expect(tilePx[2]).toBeLessThan(80)

    // Verify cache hit on second call does NOT re-read files via FileAccess.
    const callsAfterFirst = readBytesSpy.mock.calls.length
    expect(await cache.has(roomThumbnailKeyFor(roomDoc.checksum, [checksumOf('2'), checksumOf('3'), checksumOf('4')])!)).toBe(true)
    const second = await renderGameMakerRoomThumbnail({ payload, access, cache, doc: roomDoc })
    expect(second).not.toBeNull()
    expect(readBytesSpy.mock.calls.length).toBe(callsAfterFirst)
    expect([...second!.bytes]).toEqual([...first!.bytes])
  })

  it('degrades cleanly when sprites are missing or code files, still rendering the sanitized background colour', async () => {
    const cache = createCacheStore({ dir: path.join(tmpDir, 'cache-missing') })
    const roomJson = JSON.stringify({
      $GMRoom: 'v1',
      name: 'rm_missing_sprites',
      roomSettings: { Width: 320, Height: 180 },
      layers: [
        { $GMRBackgroundLayer: 'v1', name: 'Background', depth: 200, visible: true, colour: 0xff22aa44, spriteId: { name: 's_missing', path: 'sprites/s_missing/s_missing.yy' } },
        {
          $GMRInstanceLayer: 'v1',
          name: 'Instances',
          depth: 100,
          visible: true,
          instances: [{ name: 'inst_code', objectId: { name: 'o_code', path: 'objects/o_code/o_code.yy' }, x: 50, y: 50, scaleX: 1, scaleY: 1 }],
        },
      ],
    })
    const roomDoc = makeDoc({ id: 20, name: 'rm_missing.yy', relPath: 'rooms/rm_missing/rm_missing.yy', checksum: checksumOf('5') })
    const docs: Record<string, FileDoc> = {
      '20': roomDoc,
      '201': makeDoc({ id: 201, name: 'script_ref.txt', relPath: 'scripts/s_code/script_ref.txt', class: 'code', checksum: checksumOf('6') }),
    }
    const { access } = fakeAccess(docs, { '20': new TextEncoder().encode(roomJson) })
    const payload = fakePayload(
      [
        { fileRecordId: '20', analyzer: 'gamemaker', data: { resourceType: 'room', width: 320, height: 180 } },
        { fileRecordId: '210', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '211', analyzer: 'gamemaker', data: { resourceType: 'sprite', frameFiles: [{ fileRecordId: 201 }] } },
        { fileRecordId: '212', analyzer: 'gamemaker', data: { resourceType: 'sprite', frameFiles: [{ fileRecordId: 9999 }] } },
      ],
      [
        { sourceFileId: '20', analyzer: 'gamemaker', kind: 'background', targetPath: 'sprites/s_missing/s_missing.yy', targetFileId: '212' },
        { sourceFileId: '20', analyzer: 'gamemaker', kind: 'instance', targetPath: 'objects/o_code/o_code.yy', targetFileId: '210' },
        { sourceFileId: '210', analyzer: 'gamemaker', kind: 'sprite', targetPath: 'sprites/s_code/s_code.yy', targetFileId: '211' },
      ],
    )

    const res = await renderGameMakerRoomThumbnail({ payload, access, cache, doc: roomDoc })
    expect(res).not.toBeNull()
    const meta = await sharp(res!.bytes).metadata()
    expect(meta.format).toBe('webp')
    expect(meta.width).toBe(256)
    expect(meta.height).toBe(144)
  })

  it('returns null without caching when room dimensions are 0 or invalid', async () => {
    const cacheDir = path.join(tmpDir, 'cache-invalid')
    const cache = createCacheStore({ dir: cacheDir })
    const badRoomJson = JSON.stringify({
      $GMRoom: 'v1',
      name: 'rm_zero',
      roomSettings: { Width: 0, Height: 0 },
      layers: [{ $GMRBackgroundLayer: 'v1', name: 'Background', depth: 100, visible: true, colour: 0xff000000 }],
    })
    const roomDoc = makeDoc({ id: 30, name: 'rm_zero.yy', relPath: 'rooms/rm_zero/rm_zero.yy', checksum: checksumOf('7') })
    const { access } = fakeAccess({ '30': roomDoc }, { '30': new TextEncoder().encode(badRoomJson) })
    const payload = fakePayload([{ fileRecordId: '30', analyzer: 'gamemaker', data: { resourceType: 'room', width: 0, height: 0 } }])

    expect(await resolveGameMakerThumbnail(payload, access, cache, roomDoc)).toBeNull()
    expect(fs.existsSync(cacheDir)).toBe(false)
  })

  it('ignores path-traversal layer references and bounds excessive instance counts safely', async () => {
    const cache = createCacheStore({ dir: path.join(tmpDir, 'cache-safety') })
    const safePng = await solidPng(16, 16, { r: 255, g: 255, b: 255 })
    const manyInstances = Array.from({ length: 120 }, (_, i) => ({
      name: `inst_${i}`,
      objectId: { name: 'o_dot', path: i % 2 === 0 ? '../../../etc/passwd' : 'objects/o_dot/o_dot.yy' },
      x: (i * 17) % 300,
      y: (i * 23) % 300,
      scaleX: 1,
      scaleY: 1,
    }))
    const roomJson = JSON.stringify({
      $GMRoom: 'v1',
      name: 'rm_unsafe',
      roomSettings: { Width: 300, Height: 300 },
      layers: [
        { $GMRBackgroundLayer: 'v1', name: 'Bg', depth: 200, visible: true, colour: 0xff112233, spriteId: { name: 'evil', path: 'C:/Windows/win.ini' } },
        { $GMRInstanceLayer: 'v1', name: 'Inst', depth: 100, visible: true, instances: manyInstances },
      ],
    })
    const roomDoc = makeDoc({ id: 40, name: 'rm_unsafe.yy', relPath: 'rooms/rm_unsafe/rm_unsafe.yy', checksum: checksumOf('8') })
    const docs: Record<string, FileDoc> = {
      '40': roomDoc,
      '401': makeDoc({ id: 401, name: 'dot.png', relPath: 'sprites/s_dot/dot.png', checksum: checksumOf('9') }),
    }
    const { access, readBytesSpy } = fakeAccess(docs, { '40': new TextEncoder().encode(roomJson), '401': safePng })
    const payload = fakePayload(
      [
        { fileRecordId: '40', analyzer: 'gamemaker', data: { resourceType: 'room', width: 300, height: 300 } },
        { fileRecordId: '410', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '411', analyzer: 'gamemaker', data: { resourceType: 'sprite', width: 16, height: 16, frameFiles: [{ fileRecordId: 401 }] } },
      ],
      [
        { sourceFileId: '40', analyzer: 'gamemaker', kind: 'instance', targetPath: 'objects/o_dot/o_dot.yy', targetFileId: '410' },
        { sourceFileId: '40', analyzer: 'gamemaker', kind: 'background', targetPath: '../../../etc/passwd', targetFileId: '411' },
        { sourceFileId: '410', analyzer: 'gamemaker', kind: 'sprite', targetPath: 'sprites/s_dot/s_dot.yy', targetFileId: '411' },
      ],
    )

    const res = await renderGameMakerRoomThumbnail({ payload, access, cache, doc: roomDoc })
    expect(res).not.toBeNull()
    const meta = await sharp(res!.bytes).metadata()
    expect(meta.width).toBe(256)
    expect(meta.height).toBe(256)
    // Only the room .yy and the single deduplicated sprite PNG should ever be read.
    expect(readBytesSpy.mock.calls.map((c) => c[0])).toEqual([40, 401])
  })

  it('falls back to a representative layer sprite thumbnail when a room has no visible layers to render', async () => {
    const cache = createCacheStore({ dir: path.join(tmpDir, 'cache-fallback') })
    const spriteThumbBytes = new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: '#933' } }).webp().toBuffer())
    const frameDoc = makeDoc({ id: 501, name: 'bg.png', relPath: 'sprites/s_bg/bg.png', checksum: checksumOf('b') })
    await cache.put(`thumbnails/${'b'.repeat(64)}-256.webp`, spriteThumbBytes)

    const roomJson = JSON.stringify({
      $GMRoom: 'v1',
      name: 'rm_hidden_layers',
      roomSettings: { Width: 640, Height: 480 },
      layers: [{ $GMRBackgroundLayer: 'v1', name: 'Hidden', depth: 100, visible: false, colour: 0xff000000, spriteId: { name: 's_bg', path: 'sprites/s_bg/s_bg.yy' } }],
    })
    const roomDoc = makeDoc({ id: 50, name: 'rm_hidden.yy', relPath: 'rooms/rm_hidden/rm_hidden.yy', checksum: checksumOf('c') })
    const { access } = fakeAccess({ '50': roomDoc, '501': frameDoc }, { '50': new TextEncoder().encode(roomJson) })
    const payload = fakePayload(
      [
        { fileRecordId: '50', analyzer: 'gamemaker', data: { resourceType: 'room', width: 640, height: 480 } },
        { fileRecordId: '510', analyzer: 'gamemaker', data: { resourceType: 'sprite', frameFiles: [{ fileRecordId: 501 }] } },
      ],
      [{ sourceFileId: '50', analyzer: 'gamemaker', kind: 'background', targetPath: 'sprites/s_bg/s_bg.yy', targetFileId: '510' }],
    )

    const res = await resolveGameMakerThumbnail(payload, access, cache, roomDoc)
    expect(res).not.toBeNull()
    expect(res!.etag).toBe(`"${frameDoc.checksum}-256"`)
    expect([...res!.bytes]).toEqual([...spriteThumbBytes])
  })

  it('deduplicates concurrent room overview renders and pre-warms rooms via enqueueGameMakerRoomThumbnails', async () => {
    const cache = createCacheStore({ dir: path.join(tmpDir, 'cache-dedup') })
    const roomJson = JSON.stringify({
      $GMRoom: 'v1',
      name: 'rm_dedup',
      roomSettings: { Width: 320, Height: 240 },
      layers: [{ $GMRBackgroundLayer: 'v1', name: 'Bg', depth: 100, visible: true, colour: 0xff443322 }],
    })
    const roomDoc = makeDoc({ id: 60, name: 'rm_dedup.yy', relPath: 'rooms/rm_dedup/rm_dedup.yy', checksum: checksumOf('d') })
    const { access, readBytesSpy } = fakeAccess({ '60': roomDoc }, { '60': new TextEncoder().encode(roomJson) })
    const payload = {
      async find(args: { collection: string; where: Record<string, unknown> }) {
        if (args.collection === 'files') return { docs: [roomDoc] }
        if (args.collection === 'file-metadata') return { docs: [{ fileRecordId: '60', analyzer: 'gamemaker', data: { resourceType: 'room', width: 320, height: 240 } }] }
        return { docs: [] }
      },
    } as unknown as Payload

    const [a, b] = await Promise.all([
      renderGameMakerRoomThumbnail({ payload, access, cache, doc: roomDoc }),
      renderGameMakerRoomThumbnail({ payload, access, cache, doc: roomDoc }),
    ])
    expect(a).not.toBeNull()
    expect(b).not.toBeNull()
    expect(a!.etag).toBe(b!.etag)
    expect(readBytesSpy).toHaveBeenCalledTimes(1)

    const queue = new JobQueue({ cpuLimit: 1 })
    const events: { name: string; data: { sourceId: string; fileId?: string | number } }[] = []
    // Room 60 is already cached from the concurrent render above: must not emit spurious analysisDone.
    const cachedHandles = await enqueueGameMakerRoomThumbnails(
      { payload, access, cache },
      { sourceId: '1', queue, publish: (e) => events.push(e) },
    )
    expect(cachedHandles).toHaveLength(1)
    expect(await Promise.all(cachedHandles.map((h) => h.promise))).toEqual([true])
    expect(events).toEqual([])

    // Fresh uncached room emits analysisDone on first render.
    const freshRoom = makeDoc({ id: 61, name: 'rm_fresh.yy', relPath: 'rooms/rm_fresh/rm_fresh.yy', checksum: checksumOf('f') })
    const { access: freshAccess } = fakeAccess({ '61': freshRoom }, { '61': new TextEncoder().encode(roomJson) })
    const freshPayload = {
      async find(args: { collection: string; where: Record<string, unknown> }) {
        if (args.collection === 'files') return { docs: [freshRoom] }
        if (args.collection === 'file-metadata') return { docs: [{ fileRecordId: '61', analyzer: 'gamemaker', data: { resourceType: 'room', width: 320, height: 240 } }] }
        return { docs: [] }
      },
    } as unknown as Payload
    const freshHandles = await enqueueGameMakerRoomThumbnails(
      { payload: freshPayload, access: freshAccess, cache },
      { sourceId: '1', queue, publish: (e) => events.push(e) },
    )
    expect(await Promise.all(freshHandles.map((h) => h.promise))).toEqual([true])
    expect(events).toEqual([{ name: 'analysisDone', data: { sourceId: '1', fileId: 61 } }])
    queue.dispose()
  })
})
