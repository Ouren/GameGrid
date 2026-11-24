/**
 * getPreviewSource and the glTF URI policy (docs/contracts/step-7-preview.md §3). Uses an in-memory
 * stand-in for the two collections it reads, so no database is needed.
 */
import type { Payload } from 'payload'
import { describe, expect, it } from 'vitest'

import { getPreviewSource, mapGltfUri } from '@/preview'

interface F {
  id: number
  name: string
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

function fake(files: F[], meta: M[]): Payload {
  return {
    async find(args: { collection: string; where: Record<string, { equals: unknown }> }) {
      if (args.collection === 'files') return { docs: files.filter((f) => f.id === args.where.id!.equals) }
      return { docs: meta.filter((m) => m.fileRecordId === args.where.fileRecordId!.equals) }
    },
  } as unknown as Payload
}
const f = (id: number, name: string, over: Partial<F> = {}): F => ({
  id,
  name,
  ext: name.split('.').pop()!,
  class: 'asset',
  status: 'present',
  ...over,
})

describe('getPreviewSource', () => {
  it('maps glb, gltf and images directly', async () => {
    const p = fake([f(1, 'a.glb'), f(2, 'b.gltf'), f(3, 'c.PNG', { ext: 'PNG' })], [])
    expect(await getPreviewSource(p, 1)).toEqual({ kind: 'mesh', glbUrl: '/files/1/raw', resolveBase: '', fileRecordId: 1 })
    expect(await getPreviewSource(p, 2)).toEqual({ kind: 'mesh', glbUrl: '/files/2/raw', resolveBase: '/files/2/sibling?ref=', fileRecordId: 2 })
    expect(await getPreviewSource(p, 3)).toEqual({ kind: 'image', url: '/files/3/raw' })
  })

  it('returns none for code, missing, absent and unknown files', async () => {
    const p = fake([f(1, 'x.gd', { class: 'code' }), f(2, 'a.glb', { status: 'missing' }), f(3, 'a.txt')], [])
    expect(await getPreviewSource(p, 1)).toEqual({ kind: 'none', reason: 'excluded (code)' })
    expect((await getPreviewSource(p, 2)).kind).toBe('none')
    expect((await getPreviewSource(p, 3)).kind).toBe('none')
    expect((await getPreviewSource(p, 99)).kind).toBe('none')
  })

  const gm = (data: Record<string, unknown>): M => ({ fileRecordId: '10', analyzer: 'gamemaker', data })
  const files = [f(10, 's.yy'), f(11, 'a.png'), f(12, 'b.png'), f(13, 'c.png')]

  it('builds a GameMaker sprite, skipping unresolved frames', async () => {
    const p = fake(files, [gm({ resourceType: 'sprite', playbackSpeed: 30, playbackSpeedType: 0, width: 16, height: 8, frameFiles: [{ fileRecordId: 11 }, { fileRecordId: null }, { fileRecordId: 12 }] })])
    expect(await getPreviewSource(p, 10)).toEqual({ kind: 'sprite', frames: ['/files/11/raw', '/files/12/raw'], fps: 30, width: 16, height: 8 })
  })

  it('uses 15 fps for per-game-frame speed and clamps per-second speed', async () => {
    const frameFiles = [{ fileRecordId: 11 }]
    expect(await getPreviewSource(fake(files, [gm({ resourceType: 'sprite', playbackSpeed: 1, playbackSpeedType: 1, frameFiles })]), 10)).toMatchObject({ fps: 15 })
    expect(await getPreviewSource(fake(files, [gm({ resourceType: 'sprite', playbackSpeed: 500, playbackSpeedType: 0, frameFiles })]), 10)).toMatchObject({ fps: 60 })
    expect(await getPreviewSource(fake(files, [gm({ resourceType: 'sprite', playbackSpeed: 0, playbackSpeedType: 0, frameFiles })]), 10)).toMatchObject({ fps: 1 })
  })

  it('gives none for sprites without frames, rooms, and unanalyzed files', async () => {
    expect((await getPreviewSource(fake(files, [gm({ resourceType: 'sprite', frameFiles: [{ fileRecordId: null }] })]), 10)).kind).toBe('none')
    expect(await getPreviewSource(fake(files, [gm({ resourceType: 'room' })]), 10)).toMatchObject({ kind: 'none', reason: expect.stringContaining('rooms') })
    expect((await getPreviewSource(fake(files, []), 10)).kind).toBe('none')
    expect((await getPreviewSource(fake(files, [{ ...gm({}), data: null, error: 'boom' }]), 10)).kind).toBe('none')
  })

  it('does not use frames that are code or not images', async () => {
    const p = fake([f(10, 's.yy'), f(11, 'a.gd', { class: 'code' }), f(12, 'a.txt')], [gm({ resourceType: 'sprite', frameFiles: [{ fileRecordId: 11 }, { fileRecordId: 12 }] })])
    expect((await getPreviewSource(p, 10)).kind).toBe('none')
  })

  const gd = (id: number, data: Record<string, unknown>): M => ({ fileRecordId: String(id), analyzer: 'godot', data })

  it('maps a Godot scene to its first resolved glb', async () => {
    const p = fake([f(20, 'm.tscn'), f(21, 'cube.glb')], [gd(20, { kind: 'scene', extResources: [{ type: 'PackedScene', path: 'res://x.glb', fileRecordId: null }, { type: 'PackedScene', path: 'res://cube.glb', fileRecordId: 21 }] })])
    expect(await getPreviewSource(p, 20)).toEqual({ kind: 'mesh', glbUrl: '/files/21/raw', resolveBase: '', fileRecordId: 21 })
  })

  it('maps Godot SpriteFrames and sprite scenes; others are none', async () => {
    const p = fake(
      [f(30, 'a.tres'), f(31, 'f1.png'), f(32, 'f2.png'), f(33, 's.tscn'), f(34, 'c.tscn')],
      [
        gd(30, { resourceType: 'SpriteFrames', extResources: [{ type: 'Texture2D', fileRecordId: 31 }, { type: 'Texture2D', fileRecordId: 32 }] }),
        gd(33, { nodeTypes: { Sprite2D: 1 }, extResources: [{ type: 'Texture2D', fileRecordId: 31 }] }),
        gd(34, { nodeTypes: { Node3D: 1, Camera3D: 1 }, extResources: [] }),
      ],
    )
    expect(await getPreviewSource(p, 30)).toEqual({ kind: 'sprite', frames: ['/files/31/raw', '/files/32/raw'], fps: 5 })
    expect(await getPreviewSource(p, 33)).toEqual({ kind: 'image', url: '/files/31/raw' })
    expect(await getPreviewSource(p, 34)).toMatchObject({ kind: 'none', reason: expect.stringContaining('composition') })
  })

  it('never throws on malformed metadata', async () => {
    const p = fake([f(10, 's.yy'), f(20, 'a.tscn')], [gm({ resourceType: 'sprite', frameFiles: 'nope' }), gd(20, { extResources: 5, nodeTypes: [] })])
    expect((await getPreviewSource(p, 10)).kind).toBe('none')
    expect((await getPreviewSource(p, 20)).kind).toBe('none')
  })
})

describe('mapGltfUri', () => {
  const base = '/files/2/sibling?ref='
  const main = '/files/2/raw'
  it('maps relative refs under the sibling route, encoded', () => {
    expect(mapGltfUri('tex/a b.png', base, main)).toBe(base + encodeURIComponent('tex/a b.png'))
    expect(mapGltfUri('a%20b.png', base, main)).toBe(base + encodeURIComponent('a b.png'))
  })
  it('allows the main url and inline data/blob uris', () => {
    expect(mapGltfUri(main, base, main)).toBe(main)
    expect(mapGltfUri('data:image/png;base64,AAAA', base, main)).toMatch(/^data:/)
    expect(mapGltfUri('blob:abc', '', main)).toBe('blob:abc')
  })
  it.each(['https://evil.test/x.png', 'http://a/b', 'file:///etc/passwd', '//evil/x', '/etc/passwd', 'C:\\x.png', 'c:/x.png', '..\\x', 'javascript:alert(1)', '%2Fetc%2Fpasswd', 'https%3A%2F%2Fa', '', '%E0%A4%A'])('blocks %s', (u) => {
    expect(mapGltfUri(u, base, main)).toBeNull()
  })
  it('blocks every external ref for a .glb (no resolve base)', () => {
    expect(mapGltfUri('tex.png', '', main)).toBeNull()
  })
})
