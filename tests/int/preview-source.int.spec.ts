/**
 * getPreviewSource and the glTF URI policy (docs/contracts/step-7-preview.md §3). Uses an in-memory
 * stand-in for the two collections it reads, so no database is needed.
 */
import type { Payload } from 'payload'
import * as THREE from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { describe, expect, it } from 'vitest'

import { getPreviewSource, mapGltfUri } from '@/preview'
import { usableUnitScaleCm, wrapFbxForDisplay } from '@/preview/fbxDisplay'
import { LIGHTING_PRESET_DATA } from '@/preview/lightingPresets'
import { isPosterable, posterCacheKey } from '@/preview/poster'
import { mapFbxUri } from '@/preview/uri'
import { defaultViewport, LIGHTING_PRESETS, parseViewport, PRESET_LABELS, viewportSchema } from '@/preview/viewport'

interface F {
  id: number
  name: string
  ext: string
  class: 'asset' | 'code' | 'engine-binary'
  status: 'present' | 'missing'
  size?: number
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

  it('maps fbx files, with units and up axis from the analyzer when present', async () => {
    const p = fake([f(40, 'a.fbx', { size: 1000 }), f(41, 'b.fbx', { size: 1000 }), f(42, 'c.FBX', { ext: 'FBX', size: 1000 })], [
      { fileRecordId: '41', analyzer: 'fbx', data: { unitScaleCm: 0.01, upAxis: 2 } },
    ])
    const base = (id: number) => ({ kind: 'fbx', url: `/files/${id}/raw`, resolveBase: `/files/${id}/sibling?ref=`, fileRecordId: id })
    expect(await getPreviewSource(p, 40)).toEqual(base(40)) // no metadata row: no scaling
    expect(await getPreviewSource(p, 41)).toEqual({ ...base(41), unitScaleCm: 0.01, upAxis: 2 })
    expect((await getPreviewSource(p, 42)).kind).toBe('fbx')
  })

  it('ignores bad fbx metadata values and failed analysis rows', async () => {
    const p = fake([f(40, 'a.fbx', { size: 10 }), f(41, 'b.fbx', { size: 10 })], [
      { fileRecordId: '40', analyzer: 'fbx', data: { unitScaleCm: -1, upAxis: 7 } },
      { fileRecordId: '41', analyzer: 'fbx', data: null, error: 'unsupported ASCII FBX' },
    ])
    expect(await getPreviewSource(p, 40)).not.toHaveProperty('unitScaleCm')
    expect(await getPreviewSource(p, 40)).not.toHaveProperty('upAxis')
    expect((await getPreviewSource(p, 41)).kind).toBe('fbx')
  })

  it('refuses fbx files over 128 MiB and allows exactly 128 MiB', async () => {
    const lim = 128 * 1024 * 1024
    const p = fake([f(50, 'big.fbx', { size: lim + 1 }), f(51, 'edge.fbx', { size: lim }), f(52, 'x.fbx', { size: 1, class: 'code' })], [])
    expect(await getPreviewSource(p, 50)).toEqual({ kind: 'none', reason: 'too large to preview (over 128 MB)' })
    expect((await getPreviewSource(p, 51)).kind).toBe('fbx')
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

describe('mapFbxUri (texture refs)', () => {
  const base = '/files/7/sibling?ref='
  const main = '/files/7/raw'
  it('maps Windows and POSIX absolute paths to their base name beside the model', () => {
    const want = base + encodeURIComponent('tex.png')
    expect(mapFbxUri('tex.png', base, main)).toBe(want) // what FBXLoader gives for C:\Users\x\tex.png
    expect(mapFbxUri(String.raw`C:\Users\x\tex.png`, base, main)).toBe(want)
    expect(mapFbxUri('C:/Users/x/tex.png', base, main)).toBe(want)
    expect(mapFbxUri('/home/x/tex.png', base, main)).toBe(want)
  })
  it.each(['https://evil.test/t.png', 'file:///C:/t.png', 'javascript:alert(1)', '//evil/t.png', 'C:\\Users\\x\\', '/home/x/..', ''])('still blocks %s', (u) => {
    expect(mapFbxUri(u, base, main)).toBeNull()
  })
  it('blocks everything external when there is no resolve base', () => {
    expect(mapFbxUri(String.raw`C:\a\tex.png`, '', main)).toBeNull()
  })
})

describe('FBX display', () => {
  it('ignores unusable unit scales and clamps the rest', () => {
    for (const bad of [undefined, null, NaN, Infinity, -100, 0, '5']) expect(usableUnitScaleCm(bad)).toBeUndefined()
    expect(usableUnitScaleCm(2.54)).toBe(2.54)
    expect(usableUnitScaleCm(1e9)).toBe(1e4)
    expect(usableUnitScaleCm(1e-9)).toBe(1e-4)
    const w = wrapFbxForDisplay(new THREE.Group(), -100, 1)
    expect(w.scale.toArray()).toEqual([1, 1, 1]) // a negative scale must not flip the model
    expect(wrapFbxForDisplay(new THREE.Group(), 100, 1).scale.x).toBe(1)
    expect(wrapFbxForDisplay(new THREE.Group(), 1, 1).scale.x).toBeCloseTo(0.01)
  })

  // A document with only GlobalSettings: the real FBXLoader decides the Z-up rotation, we must not add a second.
  const ascii = (up: number) => `; FBX 7.3.0 project file
FBXHeaderExtension:  {
	FBXVersion: 7300
}
GlobalSettings:  {
	Version: 1000
	Properties70:  {
		P: "UpAxis", "int", "Integer", "",${up}
		P: "UnitScaleFactor", "double", "Number", "",1
	}
}
Objects:  {
	NodeAttribute: 1, "NodeAttribute::", "Null" {
		TypeFlags: "Null"
	}
}
Connections:  {
	C: "OO",1,0
}
`
  const heightOf = (up: number) => {
    const bytes = new TextEncoder().encode(ascii(up))
    const model = new FBXLoader().parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, '')
    model.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 10))) // tall along the file's Z
    const box = new THREE.Box3().setFromObject(wrapFbxForDisplay(model, 100, up))
    return box.getSize(new THREE.Vector3())
  }
  it('renders a Z-up tall box with its long axis on +Y (rotated once, not twice)', () => {
    const s = heightOf(2)
    expect(s.y).toBeCloseTo(10)
    expect(s.z).toBeCloseTo(1)
  })
  it('keeps a Y-up file as it is', () => {
    const s = heightOf(1)
    expect(s.z).toBeCloseTo(10)
  })
})

describe('viewport preferences', () => {
  it('defaults when stored values are missing, wrong or hostile', () => {
    const d = defaultViewport()
    expect(parseViewport(undefined)).toEqual(d)
    expect(parseViewport(null)).toEqual(d)
    expect(parseViewport([1, 2])).toEqual(d)
    expect(parseViewport('x')).toEqual(d)
    expect(parseViewport({ orbitSpeed: 'fast', fov: 500, exposure: -1, toneMapping: 'bogus', viewMode: 7, background: 5, lighting: { preset: 'nope', rotationDeg: 999 } })).toEqual(d)
    expect(() => parseViewport({ __proto__: { x: 1 }, lighting: { constructor: 1 } })).not.toThrow()
  })
  it('keeps valid fields and fills the rest', () => {
    const p = parseViewport({ orbitSpeed: 2.5, grid: false, invertZoom: true, background: { mode: 'solid', color: '#112233' }, lighting: { preset: 'rim', shadows: 'soft', rotationDeg: 90 } })
    expect(p).toMatchObject({ orbitSpeed: 2.5, grid: false, invertZoom: true, panSpeed: 1, fov: 45 })
    expect(p.background).toEqual({ mode: 'solid', color: '#112233', color2: '#14161a' })
    expect(p.lighting).toMatchObject({ preset: 'rim', shadows: 'soft', rotationDeg: 90, ground: true })
  })
  it('the schema accepts every default and every preset', () => {
    expect(viewportSchema.safeParse(defaultViewport()).success).toBe(true)
    for (const id of LIGHTING_PRESETS) {
      expect(LIGHTING_PRESET_DATA[id].id).toBe(id)
      expect(PRESET_LABELS[id]).toBeTruthy()
      expect(parseViewport({ lighting: { preset: id } }).lighting.preset).toBe(id)
    }
  })
  it('presets use only local, procedural lights', () => {
    for (const p of Object.values(LIGHTING_PRESET_DATA)) {
      expect(p.room || p.forms.length > 0).toBe(true)
      for (const f of p.forms) {
        expect(f.color).toMatch(/^#[0-9a-f]{6}$/i)
        expect(f.intensity).toBeGreaterThan(0)
      }
      expect(p.key.intensity).toBeGreaterThan(0)
    }
  })
})

describe('poster cache key', () => {
  const sum = 'a'.repeat(64)
  it('uses thumbnails/<checksum>-poster-512.webp', () => {
    expect(posterCacheKey(sum)).toBe(`thumbnails/${sum}-poster-512.webp`)
    expect(posterCacheKey(sum.toUpperCase())).toBe(`thumbnails/${sum}-poster-512.webp`)
    expect(posterCacheKey(sum, 256)).toBe(`thumbnails/${sum}-poster-256.webp`)
  })
  it.each(['', '../x', 'a/b', 'zz'.repeat(20), 'abc', 'a'.repeat(200)])('refuses checksum %s', (c) => {
    expect(posterCacheKey(c)).toBeNull()
  })
  it('refuses silly sizes and knows which sources can have a poster', () => {
    expect(posterCacheKey(sum, 0)).toBeNull()
    expect(posterCacheKey(sum, 99999)).toBeNull()
    expect(posterCacheKey(sum, 12.5)).toBeNull()
    expect(isPosterable({ kind: 'fbx', url: '', resolveBase: '', fileRecordId: 1 })).toBe(true)
    expect(isPosterable({ kind: 'mesh', glbUrl: '', resolveBase: '', fileRecordId: 1 })).toBe(true)
    expect(isPosterable({ kind: 'image', url: '' })).toBe(false)
    expect(isPosterable({ kind: 'none', reason: 'x' })).toBe(false)
  })
})
