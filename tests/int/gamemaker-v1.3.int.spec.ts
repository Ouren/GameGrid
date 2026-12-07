import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import type { Payload } from 'payload'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { gamemakerAnalyzer } from '@/analysis/gamemaker'
import type { FileDoc } from '@/analysis/types'
import { getPreviewSource } from '@/preview'
import { renderGameMakerRoomThumbnail, roomThumbnailKeyFor } from '@/runtime/gmThumbnail'
import { createCacheStore, type FileAccess } from '@/storage'

function fakePreviewPayload(
  files: Record<number, { id: number; name: string; relPath: string; class?: string; status?: string; checksum?: string }>,
  meta: { fileRecordId: string; analyzer: string; data: Record<string, unknown> }[],
  refs: { sourceFileId: string; analyzer: string; kind: string; targetPath: string; targetFileId: string | null }[],
): Payload {
  const match = (row: Record<string, unknown>, clause: Record<string, Record<string, unknown>>) => {
    for (const [k, cond] of Object.entries(clause)) {
      const val = row[k]
      if ('equals' in cond && String(val) !== String(cond.equals)) return false
      if ('in' in cond && Array.isArray(cond.in) && !cond.in.map(String).includes(String(val))) return false
    }
    return true
  }
  return {
    async find(args: { collection: string; where: Record<string, unknown>; limit?: number }) {
      const clauses = (args.where.and as Record<string, Record<string, unknown>>[] | undefined) ?? [args.where as Record<string, Record<string, unknown>>]
      const list =
        args.collection === 'files'
          ? (Object.values(files) as unknown as Record<string, unknown>[])
          : args.collection === 'file-metadata'
            ? (meta as unknown as Record<string, unknown>[])
            : (refs as unknown as Record<string, unknown>[])
      const matched = list.filter((row) => clauses.every((c) => match(row, c)))
      return { docs: typeof args.limit === 'number' && args.limit > 0 ? matched.slice(0, args.limit) : matched }
    },
  } as unknown as Payload
}

describe('GameMaker v1.3 depth: parentRoom, Room Compare, Sequence viewer, and live room poster refresh', () => {
  it('resolves parentRoom inheritance chain (cycle-guarded) and allows room compare', async () => {
    const files = {
      10: { id: 10, name: 'rm_child.yy', relPath: 'g/rooms/rm_child/rm_child.yy', class: 'asset', status: 'present' },
      11: { id: 11, name: 'rm_parent.yy', relPath: 'g/rooms/rm_parent/rm_parent.yy', class: 'asset', status: 'present' },
      12: { id: 12, name: 's_bg.yy', relPath: 'g/sprites/s_bg/s_bg.yy', class: 'asset', status: 'present' },
      13: { id: 13, name: 'bg.png', relPath: 'g/sprites/s_bg/bg.png', class: 'asset', status: 'present' },
    }
    const meta = [
      { fileRecordId: '10', analyzer: 'gamemaker', data: { resourceType: 'room', name: 'rm_child', parentRoomPath: 'rooms/rm_parent/rm_parent.yy' } },
      { fileRecordId: '11', analyzer: 'gamemaker', data: { resourceType: 'room', name: 'rm_parent', width: 1280, height: 720 } },
      { fileRecordId: '12', analyzer: 'gamemaker', data: { resourceType: 'sprite', name: 's_bg', frameFiles: [{ fileRecordId: 13 }] } },
    ]
    const refs = [
      { sourceFileId: '10', analyzer: 'gamemaker', kind: 'parent-room', targetPath: 'g/rooms/rm_parent/rm_parent.yy', targetFileId: '11' },
      // Deliberate cycle back to child to prove loop termination
      { sourceFileId: '11', analyzer: 'gamemaker', kind: 'parent-room', targetPath: 'g/rooms/rm_child/rm_child.yy', targetFileId: '10' },
      { sourceFileId: '11', analyzer: 'gamemaker', kind: 'background', targetPath: 'g/sprites/s_bg/s_bg.yy', targetFileId: '12' },
    ]
    const payload = fakePreviewPayload(files, meta, refs)
    const src = await getPreviewSource(payload, 10, { inCompare: true })
    expect(src).toMatchObject({
      kind: 'gm-room',
      width: 1280,
      height: 720,
      parentUrls: ['/files/11/raw'],
    })
    if (src.kind === 'gm-room') {
      expect(src.sprites['sprites/s_bg/s_bg.yy']?.url).toBe('/files/13/raw')
    }
  })

  it('analyzes GMSequence track list and exposes gm-sequence preview source', async () => {
    const seqJson = JSON.stringify({
      $GMSequence: 'v1',
      name: 'seq_intro',
      length: 45,
      playback: 1,
      playbackSpeed: 30,
      playbackSpeedType: 0,
      tracks: [
        {
          $GMGraphicTrack: '',
          name: 'HeroSprite',
          keyframes: { Keyframes: [{ id: '1' }, { id: '2' }] },
        },
      ],
    })
    const doc = { id: 50, relPath: 'sequences/seq_intro/seq_intro.yy', name: 'seq_intro.yy', ext: 'yy', class: 'asset', status: 'present' } as unknown as FileDoc
    const access = {
      openRead: async () =>
        new ReadableStream({
          start(c) {
            c.enqueue(Buffer.from(seqJson, 'utf8'))
            c.close()
          },
        }),
      readBytes: async () => Buffer.from(seqJson, 'utf8'),
      resolveSibling: async () => null,
    } as unknown as FileAccess
    const analyzed = await gamemakerAnalyzer.analyze({ file: doc, access })
    expect(analyzed.metadata?.tracks).toEqual([{ name: 'HeroSprite', trackType: 'Graphic', keyframes: 2 }])

    const payload = fakePreviewPayload(
      { 50: { id: 50, name: 'seq_intro.yy', relPath: 'sequences/seq_intro/seq_intro.yy', class: 'asset', status: 'present' } },
      [{ fileRecordId: '50', analyzer: 'gamemaker', data: analyzed.metadata! }],
      [],
    )
    const src = await getPreviewSource(payload, 50)
    expect(src).toMatchObject({
      kind: 'gm-sequence',
      name: 'seq_intro',
      length: 45,
      trackCount: 1,
      tracks: [{ name: 'HeroSprite', trackType: 'Graphic', keyframes: 2 }],
    })
  })

  it('invalidates cached GameMaker room overview key when a referenced sprite PNG checksum changes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-gm-refresh-'))
    try {
      const cache = createCacheStore({ dir })
      const roomChecksum = `sha256:${'1'.repeat(64)}`
      let spriteChecksum = `sha256:${'2'.repeat(64)}`
      const roomYy = Buffer.from(
        JSON.stringify({
          $GMRoom: 'v1',
          name: 'rm_live',
          roomSettings: { Width: 128, Height: 128 },
          layers: [
            {
              $GMRBackgroundLayer: '',
              name: 'Background',
              visible: true,
              spriteId: { name: 's_bg', path: 'sprites/s_bg/s_bg.yy' },
              colour: 0xffffffff,
              stretch: true,
            },
          ],
        }),
      )
      let pngBytes = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()

      const payload = fakePreviewPayload(
        {},
        [
          { fileRecordId: '1', analyzer: 'gamemaker', data: { resourceType: 'room', width: 128, height: 128 } },
          { fileRecordId: '2', analyzer: 'gamemaker', data: { resourceType: 'sprite', frameFiles: [{ fileRecordId: 3 }] } },
        ],
        [{ sourceFileId: '1', analyzer: 'gamemaker', kind: 'background', targetPath: 'sprites/s_bg/s_bg.yy', targetFileId: '2' }],
      )
      const access = {
        get: async (id: number | string) => {
          if (Number(id) === 3) {
            return { id: 3, name: 'f0.png', ext: 'png', status: 'present', class: 'asset', checksum: spriteChecksum } as never
          }
          return null
        },
        readBytes: async (id: number | string) => (Number(id) === 1 ? roomYy : pngBytes),
      } as unknown as FileAccess
      const doc = { id: 1, name: 'rm_live.yy', relPath: 'rooms/rm_live/rm_live.yy', ext: 'yy', status: 'present', class: 'asset', checksum: roomChecksum } as unknown as FileDoc

      const r1 = await renderGameMakerRoomThumbnail({ payload, access, cache, doc })
      expect(r1).not.toBeNull()

      // Edit sprite PNG (new checksum + blue image) while room.yy stays unchanged:
      spriteChecksum = `sha256:${'3'.repeat(64)}`
      pngBytes = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } } }).png().toBuffer()
      const r2 = await renderGameMakerRoomThumbnail({ payload, access, cache, doc })
      expect(r2).not.toBeNull()
      expect(r2!.etag).not.toBe(r1!.etag)
      expect(roomThumbnailKeyFor(roomChecksum, [spriteChecksum])).not.toBe(roomThumbnailKeyFor(roomChecksum, [`sha256:${'2'.repeat(64)}`]))
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
