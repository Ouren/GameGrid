/**
 * Preview source resolution tests for all enhanced GameMaker resource types: sprites (with overlays
 * and layers), objects (with parent-sprite inheritance and cycle guard), sounds, tilesets, fonts,
 * paths, animation curves, and 2D rooms.
 */
import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { getPreviewSource } from '@/preview'

interface F {
  id: number
  name: string
  relPath?: string
  ext: string
  class: 'asset' | 'code' | 'engine-binary'
  status: 'present' | 'missing'
}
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
  targetPath: string
  targetFileId?: string | null
}

function fake(files: F[], meta: M[], refs: R[] = []): Payload {
  const matchClause = (row: Record<string, unknown>, c: Record<string, Record<string, unknown>>): boolean => {
    for (const [field, cond] of Object.entries(c)) {
      const val = row[field]
      if ('equals' in cond && String(val) !== String(cond.equals)) return false
      if ('in' in cond && !(cond.in as unknown[]).map(String).includes(String(val))) return false
      if ('exists' in cond && cond.exists === true && (val === null || val === undefined || val === '')) return false
    }
    return true
  }
  return {
    async find(args: { collection: string; where: Record<string, unknown> }) {
      const clauses = (args.where.and as Record<string, Record<string, unknown>>[] | undefined) ?? [args.where as Record<string, Record<string, unknown>>]
      const list =
        args.collection === 'files'
          ? (files as unknown as Record<string, unknown>[])
          : args.collection === 'file-metadata'
            ? (meta as unknown as Record<string, unknown>[])
            : (refs as unknown as Record<string, unknown>[])
      return { docs: list.filter((row) => clauses.every((c) => matchClause(row, c))) }
    },
  } as unknown as Payload
}

const f = (id: number, relPath: string, over: Partial<F> = {}): F => {
  const name = relPath.split('/').pop()!
  return { id, name, relPath, ext: name.split('.').pop()!, class: 'asset', status: 'present', ...over }
}

describe('GameMaker enhanced preview sources', () => {
  it('returns enriched sprite metadata (origin, bbox, nineSlice, playback, durations, layers) and refuses SWF/Spine', async () => {
    const p = fake(
      [f(1, 'g/sprites/s/s.yy'), f(2, 'g/sprites/s/f1.png'), f(3, 'g/sprites/s/f2.png'), f(4, 'g/sprites/s/l1.png'), f(5, 'g/sprites/s/l2.png'), f(6, 'g/sprites/v/v.yy')],
      [
        {
          fileRecordId: '1',
          analyzer: 'gamemaker',
          data: {
            resourceType: 'sprite',
            width: 32,
            height: 32,
            xorigin: 16,
            yorigin: 32,
            playback: 2,
            playbackSpeed: 10,
            playbackSpeedType: 0,
            bbox: { left: 2, top: 4, right: 29, bottom: 31 },
            nineSlice: { enabled: true, left: 4, top: 4, right: 4, bottom: 4 },
            frameDurations: [1, 2.5],
            frameFiles: [{ fileRecordId: 2, fromLayer: true }, { fileRecordId: 3 }],
            layerFiles: [
              { name: 'base', displayName: 'Base', visible: true, opacity: 100, frames: [4, null] },
              { name: 'fx', displayName: 'FX', visible: false, opacity: 50, frames: [5, null] },
            ],
          },
        },
        { fileRecordId: '6', analyzer: 'gamemaker', data: { resourceType: 'sprite', spriteType: 2, frameFiles: [] } },
      ],
    )
    expect(await getPreviewSource(p, 1)).toEqual({
      kind: 'sprite',
      frames: ['/files/2/raw', '/files/3/raw'],
      fps: 10,
      width: 32,
      height: 32,
      origin: { x: 16, y: 32 },
      bbox: { left: 2, top: 4, right: 29, bottom: 31 },
      nineSlice: { left: 4, top: 4, right: 4, bottom: 4 },
      playback: 'pingpong',
      frameDurations: [1, 2.5],
      compositeMissingFrames: [0],
      layers: [
        { name: 'base', displayName: 'Base', visible: true, opacity: 100, frames: ['/files/4/raw', null] },
        { name: 'fx', displayName: 'FX', visible: false, opacity: 50, frames: ['/files/5/raw', null] },
      ],
    })
    expect(await getPreviewSource(p, 6)).toMatchObject({ kind: 'none', reason: expect.stringContaining('Spine') })
  })

  it('previews an object via inherited parent sprite, attaches distinct mask bbox, and survives parent cycles', async () => {
    const p = fake(
      [
        f(10, 'g/objects/child/child.yy'),
        f(11, 'g/objects/parent/parent.yy'),
        f(12, 'g/sprites/s_p/s_p.yy'),
        f(13, 'g/sprites/s_p/f1.png'),
        f(14, 'g/sprites/s_m/s_m.yy'),
        f(15, 'g/objects/cyc_a/cyc_a.yy'),
        f(16, 'g/objects/cyc_b/cyc_b.yy'),
      ],
      [
        { fileRecordId: '10', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '11', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '12', analyzer: 'gamemaker', data: { resourceType: 'sprite', width: 16, height: 16, frameFiles: [{ fileRecordId: 13 }] } },
        { fileRecordId: '14', analyzer: 'gamemaker', data: { resourceType: 'sprite', bbox: { left: 1, top: 1, right: 14, bottom: 14 } } },
        { fileRecordId: '15', analyzer: 'gamemaker', data: { resourceType: 'object' } },
        { fileRecordId: '16', analyzer: 'gamemaker', data: { resourceType: 'object' } },
      ],
      [
        { sourceFileId: '10', analyzer: 'gamemaker', kind: 'parent-object', targetPath: 'g/objects/parent/parent.yy', targetFileId: '11' },
        { sourceFileId: '10', analyzer: 'gamemaker', kind: 'mask', targetPath: 'g/sprites/s_m/s_m.yy', targetFileId: '14' },
        { sourceFileId: '11', analyzer: 'gamemaker', kind: 'sprite', targetPath: 'g/sprites/s_p/s_p.yy', targetFileId: '12' },
        { sourceFileId: '15', analyzer: 'gamemaker', kind: 'parent-object', targetPath: 'g/objects/cyc_b/cyc_b.yy', targetFileId: '16' },
        { sourceFileId: '16', analyzer: 'gamemaker', kind: 'parent-object', targetPath: 'g/objects/cyc_a/cyc_a.yy', targetFileId: '15' },
      ],
    )
    expect(await getPreviewSource(p, 10)).toEqual({
      kind: 'sprite',
      frames: ['/files/13/raw'],
      fps: 15,
      width: 16,
      height: 16,
      maskBbox: { left: 1, top: 1, right: 14, bottom: 14 },
    })
    expect((await getPreviewSource(p, 15)).kind).toBe('none')
  })

  it('previews sounds via AudioPlayer, tilesets, fonts, paths, and animation curves', async () => {
    const p = fake(
      [
        f(20, 'g/sounds/snd_a/snd_a.yy'),
        f(21, 'g/sounds/snd_a/snd_a.wav'),
        f(22, 'g/tilesets/ts_a/ts_a.yy'),
        f(23, 'g/sprites/s_ts/s_ts.yy'),
        f(24, 'g/sprites/s_ts/f1.png'),
        f(25, 'g/fonts/fnt_ui/fnt_ui.yy'),
        f(26, 'g/fonts/fnt_ui/fnt_ui.png'),
        f(27, 'g/paths/pth_a/pth_a.yy'),
        f(28, 'g/animcurves/ac_a/ac_a.yy'),
      ],
      [
        { fileRecordId: '20', analyzer: 'gamemaker', data: { resourceType: 'sound', soundFileRecordId: 21 } },
        { fileRecordId: '21', analyzer: 'audio', data: { container: 'wav', codec: 'pcm', durationS: 1.5, sampleRate: 44100, channels: 1 } },
        { fileRecordId: '22', analyzer: 'gamemaker', data: { resourceType: 'tileset', name: 'ts_a', tileWidth: 16, tileHeight: 16, tilexoff: 2, tileyoff: 2, tilehsep: 1, tilevsep: 1 } },
        { fileRecordId: '23', analyzer: 'gamemaker', data: { resourceType: 'sprite', width: 128, height: 128, frameFiles: [{ fileRecordId: 24 }] } },
        { fileRecordId: '25', analyzer: 'gamemaker', data: { resourceType: 'font', name: 'fnt_ui', fontName: 'Arial', size: 14, atlasFileRecordId: 26, glyphs: [{ ch: 65, x: 0, y: 0, w: 8, h: 12, shift: 9, offset: 0 }] } },
        { fileRecordId: '27', analyzer: 'gamemaker', data: { resourceType: 'path', name: 'pth_a', closed: true, kind: 1, precision: 4, points: [{ x: 0, y: 0, speed: 100 }, { x: 10, y: 20, speed: 100 }] } },
        { fileRecordId: '28', analyzer: 'gamemaker', data: { resourceType: 'animcurve', name: 'ac_a', curveFunction: 1, channels: [{ name: 'x', colour: 0xff00ff00, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }] } },
      ],
      [{ sourceFileId: '22', analyzer: 'gamemaker', kind: 'tileset-sprite', targetPath: 'g/sprites/s_ts/s_ts.yy', targetFileId: '23' }],
    )
    expect(await getPreviewSource(p, 20)).toMatchObject({ kind: 'audio', url: '/files/21/raw', durationS: 1.5 })
    expect(await getPreviewSource(p, 22)).toMatchObject({ kind: 'gm-tileset', imageUrl: '/files/24/raw', tileWidth: 16, tileHeight: 16, xoff: 2, hsep: 1 })
    expect(await getPreviewSource(p, 25)).toMatchObject({ kind: 'gm-font', atlasUrl: '/files/26/raw', fontName: 'Arial', glyphs: [{ ch: 65, x: 0, y: 0, w: 8, h: 12, shift: 9, offset: 0 }] })
    expect(await getPreviewSource(p, 27)).toMatchObject({ kind: 'gm-path', closed: true, pathKind: 1 })
    expect(await getPreviewSource(p, 28)).toMatchObject({ kind: 'gm-curve', curveFunction: 1 })
  })

  it('builds a gm-room preview source with sprites, tilesets, objects, and paths; disables in compare', async () => {
    const p = fake(
      [
        f(30, 'g/rooms/rm_1/rm_1.yy'),
        f(31, 'g/objects/o_hero/o_hero.yy'),
        f(32, 'g/sprites/s_hero/s_hero.yy'),
        f(33, 'g/sprites/s_hero/f1.png'),
        f(34, 'g/tilesets/ts_1/ts_1.yy'),
        f(35, 'g/sprites/s_ts/s_ts.yy'),
        f(36, 'g/sprites/s_ts/t1.png'),
      ],
      [
        { fileRecordId: '30', analyzer: 'gamemaker', data: { resourceType: 'room', name: 'rm_1', width: 640, height: 360 } },
        { fileRecordId: '31', analyzer: 'gamemaker', data: { resourceType: 'object', name: 'o_hero', visible: true } },
        { fileRecordId: '32', analyzer: 'gamemaker', data: { resourceType: 'sprite', name: 's_hero', width: 32, height: 32, xorigin: 16, yorigin: 16, frameFiles: [{ fileRecordId: 33 }] } },
        { fileRecordId: '34', analyzer: 'gamemaker', data: { resourceType: 'tileset', name: 'ts_1', tileWidth: 16, tileHeight: 16 } },
        { fileRecordId: '35', analyzer: 'gamemaker', data: { resourceType: 'sprite', name: 's_ts', width: 64, height: 64, frameFiles: [{ fileRecordId: 36 }] } },
      ],
      [
        { sourceFileId: '30', analyzer: 'gamemaker', kind: 'instance', targetPath: 'g/objects/o_hero/o_hero.yy', targetFileId: '31' },
        { sourceFileId: '30', analyzer: 'gamemaker', kind: 'tileset', targetPath: 'g/tilesets/ts_1/ts_1.yy', targetFileId: '34' },
        { sourceFileId: '30', analyzer: 'gamemaker', kind: 'background', targetPath: 'g/sprites/s_missing/s_missing.yy', targetFileId: null },
        { sourceFileId: '31', analyzer: 'gamemaker', kind: 'sprite', targetPath: 'g/sprites/s_hero/s_hero.yy', targetFileId: '32' },
        { sourceFileId: '34', analyzer: 'gamemaker', kind: 'tileset-sprite', targetPath: 'g/sprites/s_ts/s_ts.yy', targetFileId: '35' },
      ],
    )
    const src = await getPreviewSource(p, 30)
    expect(src).toEqual({
      kind: 'gm-room',
      name: 'rm_1',
      url: '/files/30/raw',
      fileRecordId: 30,
      width: 640,
      height: 360,
      sprites: {
        'sprites/s_hero/s_hero.yy': { url: '/files/33/raw', width: 32, height: 32, xorigin: 16, yorigin: 16 },
        'sprites/s_ts/s_ts.yy': { url: '/files/36/raw', width: 64, height: 64 },
      },
      tilesets: {
        'tilesets/ts_1/ts_1.yy': { spritePath: 'sprites/s_ts/s_ts.yy', tileWidth: 16, tileHeight: 16, xoff: 0, yoff: 0, hsep: 0, vsep: 0 },
      },
      objects: {
        'objects/o_hero/o_hero.yy': { name: 'o_hero', spritePath: 'sprites/s_hero/s_hero.yy', visible: true, fileId: '31' },
      },
      paths: {},
      missingSprites: ['sprites/s_missing/s_missing.yy'],
    })
    expect(await getPreviewSource(p, 30, { inCompare: true })).toMatchObject({ kind: 'none', reason: expect.stringContaining('compare') })
  })
})
