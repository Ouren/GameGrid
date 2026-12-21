import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { dropLinesAndPointsFromFacedObj } from '@/preview/objFaces'
/**
 * getPreviewSource and the glTF URI policy (docs/contracts/step-7-preview.md §3). Uses an in-memory
 * stand-in for the two collections it reads, so no database is needed.
 */
import type { Payload } from 'payload'
import * as THREE from 'three'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { loadObj, loadPly, loadStl, trackLoading } from '@/components/preview/loadSimpleModels'
import { getPreviewSource, mapGltfUri } from '@/preview'
import { hasGeometry, usableUnitScaleCm, wrapFbxForDisplay } from '@/preview/fbxDisplay'
import { captureObjectUrls, normalizeFbxPathStrings, revokeObjectUrls } from '@/preview/fbxPaths'
import { LIGHTING_PRESET_DATA } from '@/preview/lightingPresets'
import { isPosterable, posterCacheKey } from '@/preview/poster'
import { createSyncBus, fromRelativeCamera, IDENTITY_PAN_ZOOM, MAX_ZOOM, MIN_ZOOM, toRelativeCamera, zoomAt } from '@/preview/sync'
import { mapFbxUri } from '@/preview/uri'
import { formatTime, frameAt, stepTime, usableFps } from '@/preview/videoTime'
import { audioDifferences, audioFactRows } from '@/preview/audio'
import { clampVolume, keySeek, loopJump, spokenPosition } from '@/preview/audioPlayback'
import { contentTypeFor } from '@/runtime/fileResponse'

import { buildFbx } from '../helpers/fixturesFbx'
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
  thumbnailKey?: string | null
}

function fake(files: F[], meta: M[]): Payload {
  return {
    async find(args: {
      collection: string
      where: {
        id?: { equals?: unknown; in?: unknown[] }
        fileRecordId?: { equals?: unknown }
        analyzer?: { equals?: unknown }
        and?: { fileRecordId?: { equals?: unknown }; analyzer?: { equals?: unknown } }[]
      }
    }) {
      if (args.collection === 'files') {
        if (args.where.id?.in) {
          const wanted = new Set(args.where.id.in.map(String))
          return { docs: files.filter((f) => wanted.has(String(f.id))) }
        }
        return { docs: files.filter((f) => f.id === args.where.id?.equals) }
      }
      const clauses = args.where.and ?? [args.where]
      const fileRecordId = clauses.find((c) => c.fileRecordId)?.fileRecordId?.equals
      const analyzer = clauses.find((c) => c.analyzer)?.analyzer?.equals
      return {
        docs: meta.filter((m) => (fileRecordId === undefined || m.fileRecordId === fileRecordId) && (analyzer === undefined || m.analyzer === analyzer)),
      }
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

  it('routes previewable scripts to /text-preview and returns none for missing, absent and unknown files', async () => {
    const p = fake([f(1, 'x.gd', { class: 'code' }), f(2, 'a.glb', { status: 'missing' }), f(3, 'a.xyz')], [])
    expect(await getPreviewSource(p, 1)).toEqual({
      kind: 'text',
      url: '/files/1/text-preview',
      fileName: 'x.gd',
      ext: 'gd',
      language: 'gdscript',
    })
    expect((await getPreviewSource(p, 2)).kind).toBe('none')
    expect((await getPreviewSource(p, 3)).kind).toBe('none')
    expect((await getPreviewSource(p, 99)).kind).toBe('none')
  })

  it('maps structured text, config, markup, and document files to text preview sources', async () => {
    const p = fake(
      [
        f(201, 'data.json', { size: 512 }),
        f(202, 'manifest.xml', { size: 1024 }),
        f(203, 'scene.yml'),
        f(204, 'config.yaml'),
        f(205, 'cargo.toml'),
        f(206, 'engine.ini'),
        f(207, 'autoexec.cfg'),
        f(208, 'items.csv'),
        f(209, 'readme.md'),
        f(210, 'notes.txt'),
        f(211, 'Game.uproject'),
        f(212, 'code.json', { class: 'code' }),
      ],
      [],
    )
    expect(await getPreviewSource(p, 201)).toEqual({ kind: 'text', url: '/files/201/raw', fileName: 'data.json', ext: 'json', language: 'json', size: 512 })
    expect(await getPreviewSource(p, 202)).toEqual({ kind: 'text', url: '/files/202/raw', fileName: 'manifest.xml', ext: 'xml', language: 'xml', size: 1024 })
    expect(await getPreviewSource(p, 203)).toMatchObject({ kind: 'text', language: 'yaml' })
    expect(await getPreviewSource(p, 204)).toMatchObject({ kind: 'text', language: 'yaml' })
    expect(await getPreviewSource(p, 205)).toMatchObject({ kind: 'text', language: 'toml' })
    expect(await getPreviewSource(p, 206)).toMatchObject({ kind: 'text', language: 'ini' })
    expect(await getPreviewSource(p, 207)).toMatchObject({ kind: 'text', language: 'ini' })
    expect(await getPreviewSource(p, 208)).toMatchObject({ kind: 'text', language: 'csv' })
    expect(await getPreviewSource(p, 209)).toMatchObject({ kind: 'text', language: 'markdown' })
    expect(await getPreviewSource(p, 210)).toMatchObject({ kind: 'text', language: 'plain' })
    expect(await getPreviewSource(p, 211)).toMatchObject({ kind: 'text', language: 'json' })
    expect(await getPreviewSource(p, 212)).toEqual({ kind: 'none', reason: 'excluded (code)' })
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
    // A file the analyzer refused is not handed to FBXLoader: its message is shown.
    expect(await getPreviewSource(p, 41)).toEqual({ kind: 'none', reason: 'could not analyse this file: unsupported ASCII FBX' })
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

  it('maps Unreal .uasset and .umap files with cached thumbnails to /thumbnail (including Compare)', async () => {
    const p = fake(
      [
        f(60, 'SM_Crate.uasset', { class: 'engine-binary' }),
        f(61, 'Main.umap', { class: 'engine-binary' }),
        f(62, 'M_NoThumb.uasset', { class: 'engine-binary' }),
        f(63, 'Pending.uasset', { class: 'engine-binary' }),
        f(64, 'Unv.uasset', { class: 'engine-binary' }),
        f(65, 'Legacy.uasset', { class: 'engine-binary' }),
        f(66, 'Future.uasset', { class: 'engine-binary' }),
        f(67, 'Broken.uasset', { class: 'engine-binary' }),
      ],
      [
        { fileRecordId: '60', analyzer: 'unreal', data: { supported: true, assetClass: 'StaticMesh', hasThumbnail: true }, thumbnailKey: 'thumbnails/abc-256.webp' },
        { fileRecordId: '61', analyzer: 'unreal', data: { supported: true, assetClass: 'World', isMap: true, hasThumbnail: false }, thumbnailKey: 'thumbnails/map-256.webp' },
        { fileRecordId: '62', analyzer: 'unreal', data: { supported: true, assetClass: 'Material', hasThumbnail: false } },
        { fileRecordId: '64', analyzer: 'unreal', data: { supported: false, unsupportedReason: 'unversioned' } },
        { fileRecordId: '65', analyzer: 'unreal', data: { supported: false, unsupportedReason: 'legacy-ue4' } },
        { fileRecordId: '66', analyzer: 'unreal', data: { supported: false, unsupportedReason: 'unknown-version' } },
        { fileRecordId: '67', analyzer: 'unreal', data: null, error: 'bad magic' },
      ],
    )
    expect(await getPreviewSource(p, 60)).toEqual({ kind: 'image', url: '/files/60/thumbnail' })
    expect(await getPreviewSource(p, 60, { inCompare: true })).toEqual({ kind: 'image', url: '/files/60/thumbnail' })
    expect(await getPreviewSource(p, 61)).toEqual({ kind: 'image', url: '/files/61/thumbnail' })
    expect(await getPreviewSource(p, 62)).toEqual({ kind: 'none', reason: 'no embedded thumbnail in this Unreal package' })
    expect(await getPreviewSource(p, 63)).toEqual({ kind: 'none', reason: 'not analyzed yet' })
    expect(await getPreviewSource(p, 64)).toEqual({ kind: 'none', reason: 'unversioned cooked Unreal package has no preview' })
    expect(await getPreviewSource(p, 65)).toEqual({ kind: 'none', reason: 'Unreal Engine 4 packages are not previewed' })
    expect(await getPreviewSource(p, 66)).toEqual({ kind: 'none', reason: 'unsupported Unreal package version' })
    expect(await getPreviewSource(p, 67)).toEqual({ kind: 'none', reason: 'could not analyse this file: bad magic' })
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
    for (const mode of ['albedo', 'roughness', 'metalness', 'ao', 'texel-density'] as const) {
      expect(parseViewport({ viewMode: mode }).viewMode).toBe(mode)
    }
  })
  it('the fly camera: its own defaults, ranges and per-field fallback', () => {
    expect(defaultViewport().fly).toEqual({ speed: 1, sensitivity: 1, invertY: false, fov: 70 })
    // The model viewer's field of view is its own.
    expect(parseViewport({ fov: 30, fly: { fov: 90 } })).toMatchObject({ fov: 30, fly: { fov: 90 } })
    expect(parseViewport({ fly: { speed: 4, sensitivity: 'x', invertY: true, fov: 49 } }).fly).toEqual({ speed: 4, sensitivity: 1, invertY: true, fov: 70 })
    expect(parseViewport({ fly: { speed: 0.2, sensitivity: 6, invertY: 1, fov: 101 } }).fly).toEqual(defaultViewport().fly)
    for (const bad of [undefined, null, 5, [], 'fly']) expect(parseViewport({ fly: bad }).fly).toEqual(defaultViewport().fly)
    // A document stored before there was a fly camera keeps everything else.
    const { fly: _fly, ...before } = defaultViewport()
    expect(parseViewport({ ...before, orbitSpeed: 3 })).toEqual({ ...defaultViewport(), orbitSpeed: 3 })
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

describe('obj, stl and ply sources', () => {
  const lim = 128 * 1024 * 1024
  it('maps each format to its kind, at raw scale', async () => {
    const p = fake([f(60, 'a.obj', { size: 10 }), f(61, 'b.STL', { ext: 'STL', size: 10 }), f(62, 'c.ply', { size: 10 })], [])
    for (const [id, kind] of [[60, 'obj'], [61, 'stl'], [62, 'ply']] as const) {
      expect(await getPreviewSource(p, id)).toEqual({ kind, url: `/files/${id}/raw`, resolveBase: `/files/${id}/sibling?ref=`, fileRecordId: id })
    }
  })
  it('refuses files over 128 MiB and files that are code or missing', async () => {
    const p = fake([f(60, 'a.obj', { size: lim + 1 }), f(61, 'b.stl', { size: lim }), f(62, 'c.ply', { status: 'missing' }), f(63, 'd.obj', { class: 'code' })], [])
    expect(await getPreviewSource(p, 60)).toEqual({ kind: 'none', reason: 'too large to preview (over 128 MB)' })
    expect((await getPreviewSource(p, 61)).kind).toBe('stl')
    expect((await getPreviewSource(p, 62)).kind).toBe('none')
    expect((await getPreviewSource(p, 63)).kind).toBe('none')
  })
  it('all five model kinds are posterable, others are not', () => {
    for (const kind of ['obj', 'stl', 'ply'] as const) expect(isPosterable({ kind, url: '', resolveBase: '', fileRecordId: 1 })).toBe(true)
    expect(isPosterable({ kind: 'sprite', frames: [], fps: 1 })).toBe(false)
  })
})

describe('simple model loaders', () => {
  const asBuf = (s: string) => {
    const b = new TextEncoder().encode(s)
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
  }
  const box = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3())
  const meshesOf = (o: THREE.Object3D) => {
    const out: THREE.Mesh[] = []
    o.traverse((c) => (c as THREE.Mesh).isMesh && out.push(c as THREE.Mesh))
    return out
  }

  it('STL: an ASCII triangle becomes a neutral mesh at raw size', () => {
    const stl = 'solid t\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 4 0 0\nvertex 0 2 0\nendloop\nendfacet\nendsolid t\n'
    const o = loadStl(asBuf(stl))
    expect((o as THREE.Mesh).isMesh).toBe(true)
    expect(box(o).x).toBeCloseTo(4)
    expect(((o as THREE.Mesh).material as THREE.MeshStandardMaterial).vertexColors).toBe(false)
  })
  it('PLY: a face gives a mesh with normals, no faces gives points', () => {
    const header = (v: number, face: boolean) => `ply\nformat ascii 1.0\nelement vertex ${v}\nproperty float x\nproperty float y\nproperty float z\n${face ? 'element face 1\nproperty list uchar int vertex_indices\n' : ''}end_header\n`
    const mesh = loadPly(asBuf(header(3, true) + '0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n'))
    expect((mesh as THREE.Mesh).isMesh).toBe(true)
    expect((mesh as THREE.Mesh).geometry.getAttribute('normal')).toBeTruthy()
    const pts = loadPly(asBuf(header(2, false) + '0 0 0\n5 5 5\n'))
    expect((pts as THREE.Points).isPoints).toBe(true)
  })
  it('STL and PLY throw on garbage (the viewer catches it and shows "Could not preview this file")', () => {
    expect(() => loadStl(asBuf('not an stl'))).toThrow()
    expect(() => loadPly(asBuf('not a ply'))).toThrow()
  })

  const obj = (mtl?: string) => `${mtl ? `mtllib ${mtl}\n` : ''}o t\nv 0 0 0\nv 3 0 0\nv 0 3 0\n${mtl ? 'usemtl red\n' : ''}f 1 2 3\n`
  const mgr = () => new THREE.LoadingManager()
  const stubFetch = (reply: (url: string) => Response) => {
    const urls: string[] = []
    vi.stubGlobal('fetch', async (u: string) => (urls.push(u), reply(u)))
    return urls
  }
  afterEach(() => vi.unstubAllGlobals())

  it('OBJ without an MTL gets the neutral material and normals', async () => {
    const urls = stubFetch(() => new Response('', { status: 404 }))
    const o = await loadObj(asBuf(obj()), '/files/9/sibling?ref=', '/files/9/raw', mgr(), new AbortController().signal)
    const [m] = meshesOf(o)
    expect(urls).toEqual([])
    expect((m!.material as THREE.MeshStandardMaterial).isMeshStandardMaterial).toBe(true)
    expect(m!.geometry.getAttribute('normal')).toBeTruthy()
    expect(box(o).y).toBeCloseTo(3)
  })
  it('OBJ loads its MTL from the sibling route, and keeps the MTL materials', async () => {
    const urls = stubFetch(() => new Response('newmtl red\nKd 1 0 0\n', { status: 200 }))
    const o = await loadObj(asBuf(obj('my mat.mtl')), '/files/9/sibling?ref=', '/files/9/raw', mgr(), new AbortController().signal)
    expect(urls).toEqual(['/files/9/sibling?ref=' + encodeURIComponent('my mat.mtl')])
    const mat = meshesOf(o)[0]!.material as THREE.MeshPhongMaterial
    expect(mat.color.r).toBe(1)
    expect(mat.color.g).toBe(0)
  })
  it('OBJ maps an absolute mtllib to its base name and never fetches a URL or a scheme ref', async () => {
    const urls = stubFetch(() => new Response('newmtl red\nKd 1 0 0\n', { status: 200 }))
    await loadObj(asBuf(obj(String.raw`C:\Users\x\a.mtl`)), '/files/9/sibling?ref=', '/files/9/raw', mgr(), new AbortController().signal)
    expect(urls).toEqual(['/files/9/sibling?ref=a.mtl'])
    urls.length = 0
    for (const bad of ['https://evil.test/a.mtl', 'file:///etc/a.mtl', '//evil/a.mtl']) {
      const o = await loadObj(asBuf(obj(bad)), '/files/9/sibling?ref=', '/files/9/raw', mgr(), new AbortController().signal)
      expect((meshesOf(o)[0]!.material as THREE.MeshStandardMaterial).isMeshStandardMaterial).toBe(true)
    }
    expect(urls).toEqual([])
  })
  it('OBJ survives a failing MTL fetch', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('network')
    })
    const o = await loadObj(asBuf(obj('a.mtl')), '/files/9/sibling?ref=', '/files/9/raw', mgr(), new AbortController().signal)
    expect(meshesOf(o)).toHaveLength(1)
  })
})

describe('empty models are errors', () => {
  it('OBJ with no geometry throws', async () => {
    const b = new TextEncoder().encode('# nothing here\n')
    await expect(loadObj(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, '/s?ref=', '/r', new THREE.LoadingManager(), new AbortController().signal)).rejects.toThrow('empty model')
  })
})

describe('STL and PLY apply the analyzer checks before drawing', () => {
  const binStl = (declared: number, actual: number) => {
    const buf = new ArrayBuffer(84 + 50 * actual)
    const dv = new DataView(buf)
    dv.setUint32(80, declared, true)
    for (let t = 0; t < actual; t++) {
      const o = 84 + 50 * t
      dv.setFloat32(o + 12 + 4, 1, true) // vertex 1 x
      dv.setFloat32(o + 24 + 8, 1, true) // vertex 2 y
    }
    return buf
  }
  it('a binary STL whose triangle count does not match its size is refused', () => {
    expect(() => loadStl(binStl(1, 4))).toThrow()
    expect(() => loadStl(binStl(1000, 4))).toThrow()
    expect(() => loadStl(binStl(0xffffffff, 4))).toThrow()
  })
  it('a binary STL whose count matches its size loads', () => {
    expect((loadStl(binStl(4, 4)) as THREE.Mesh).isMesh).toBe(true)
  })
  it('a PLY that declares more vertices than the file holds is refused', () => {
    const body = '0 0 0\n1 0 0\n0 1 0\n1 1 0\n1 1 1\n'
    const hdr = (n: number) => `ply\nformat ascii 1.0\nelement vertex ${n}\nproperty float x\nproperty float y\nproperty float z\nend_header\n`
    const asBuf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer
    expect(() => loadPly(asBuf(hdr(4294967295) + body))).toThrow()
    expect((loadPly(asBuf(hdr(5) + body)) as THREE.Points).isPoints).toBe(true)
  })
})

describe('OBJ hostile lines and texture waiting', () => {
  const asBuf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer
  const tri = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n'
  const run = (text: string, mgr = new THREE.LoadingManager(), signal = new AbortController().signal) => loadObj(asBuf(text), '/s?ref=', '/r', mgr, signal)
  afterEach(() => vi.unstubAllGlobals())

  it('a pathological mtllib line finishes in under 100 ms', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }))
    const text = 'mtllib a' + ' '.repeat(200_000) + 'b\n' + tri
    const t = performance.now()
    await run(text)
    expect(performance.now() - t).toBeLessThan(100)
  })

  it('trackLoading resolves only when the manager is idle, including after a failed item', async () => {
    const m = new THREE.LoadingManager()
    const wait = trackLoading(m)
    const signal = new AbortController().signal
    await wait(signal) // nothing started
    m.itemStart('a')
    m.itemStart('b')
    let done = false
    const p = wait(signal).then(() => (done = true))
    m.itemEnd('a')
    await Promise.resolve()
    expect(done).toBe(false)
    m.itemError('b')
    m.itemEnd('b')
    await p
    expect(done).toBe(true)
  })

  it('trackLoading rejects on abort and gives up after its limit', async () => {
    const m = new THREE.LoadingManager()
    const wait = trackLoading(m, 20)
    m.itemStart('stuck')
    const abort = new AbortController()
    const p = wait(abort.signal)
    abort.abort()
    await expect(p).rejects.toThrow('aborted')
    await expect(wait(new AbortController().signal)).resolves.toBeUndefined()
  })

  it('trackLoading reports loads that finish after it gave up, and only those', async () => {
    let calls = 0
    const onTime = new THREE.LoadingManager()
    const wait = trackLoading(onTime, 1000, () => calls++)
    onTime.itemStart('a')
    const p = wait(new AbortController().signal)
    onTime.itemEnd('a')
    await p
    expect(calls).toBe(0)

    const slow = new THREE.LoadingManager()
    const waitSlow = trackLoading(slow, 5, () => calls++)
    slow.itemStart('texture')
    await waitSlow(new AbortController().signal)
    expect(calls).toBe(0)
    slow.itemEnd('texture')
    expect(calls).toBe(1)
  })

  it('loadObj waits for the MTL textures before it returns', async () => {
    vi.stubGlobal('fetch', async () => new Response('newmtl red\nmap_Kd tex.png\n', { status: 200 }))
    const mgr = new THREE.LoadingManager()
    let finishTexture = () => {}
    // MaterialCreator asks the manager for a handler by URL; this one stands in for the image loader.
    mgr.addHandler(/\.png$/i, {
      load(url: string) {
        mgr.itemStart(url)
        finishTexture = () => mgr.itemEnd(url)
        return new THREE.Texture()
      },
    } as unknown as THREE.Loader)
    let returned = false
    const p = run('mtllib a.mtl\nusemtl red\n' + tri, mgr).then(() => (returned = true))
    await new Promise((r) => setTimeout(r, 30))
    expect(returned).toBe(false)
    finishTexture()
    await p
    expect(returned).toBe(true)
  })
})

describe('FBX viewer review fixes', () => {
  const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
  const text = (b: ArrayBuffer) => new TextDecoder('latin1').decode(b)

  it.each([7400, 7500])('turns backslashes into slashes only in file-name strings (FBX %i)', (version) => {
    const bytes = buildFbx(
      [
        {
          name: 'Objects',
          children: [
            { name: 'Video', children: [{ name: 'RelativeFilename', props: [{ t: 'S', v: String.raw`textures\wood\a.png` }] }, { name: 'Filename', props: [{ t: 'S', v: String.raw`C:\Users\x\a.png` }] }] },
            { name: 'Model', props: [{ t: 'S', v: String.raw`keep\this` }, { t: 'i', v: [1, 2, 3], zlib: true }] },
          ],
        },
      ],
      { version },
    )
    const buf = ab(bytes)
    expect(normalizeFbxPathStrings(buf)).toBe(2)
    expect(buf.byteLength).toBe(bytes.byteLength)
    expect(text(buf)).toContain('textures/wood/a.png')
    expect(text(buf)).toContain('C:/Users/x/a.png')
    expect(text(buf)).toContain(String.raw`keep\this`)
  })

  it('leaves non-binary, truncated and lying files alone without throwing', () => {
    expect(normalizeFbxPathStrings(new ArrayBuffer(3))).toBe(0)
    expect(normalizeFbxPathStrings(ab(new TextEncoder().encode('; FBX 7.3.0\nFileName: "a\b"\n')))).toBe(0)
    const good = buildFbx([{ name: 'FileName', props: [{ t: 'S', v: String.raw`a\b` }] }], { version: 7400 })
    for (let cut = 0; cut < good.byteLength; cut += 3) expect(() => normalizeFbxPathStrings(ab(good.subarray(0, cut)))).not.toThrow()
    const lying = good.slice()
    new DataView(lying.buffer).setUint32(27, 0xffffffff, true)
    expect(normalizeFbxPathStrings(ab(lying))).toBe(0)
  })

  it('maps a relative backslash path to its subfolder, an absolute one to its base name', () => {
    const base = '/files/7/sibling?ref='
    expect(mapFbxUri(String.raw`textures\wood\a.png`, base, '/r')).toBe(base + encodeURIComponent('textures/wood/a.png'))
    expect(mapFbxUri(String.raw`C:\t\wood\a.png`, base, '/r')).toBe(base + 'a.png')
    expect(mapFbxUri(String.raw`\server\share\a.png`, base, '/r')).toBe(base + 'a.png')
    expect(mapFbxUri(String.raw`https:\evil\a.png`, base, '/r')).toBeNull()
  })

  it('records object URLs made during a call, revokes them, and restores URL.createObjectURL', () => {
    const original = URL.createObjectURL
    const revoked: string[] = []
    const spy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => void revoked.push(u))
    const { urls } = captureObjectUrls(() => [URL.createObjectURL(new Blob(['a'])), URL.createObjectURL(new Blob(['b']))])
    expect(urls).toHaveLength(2)
    expect(URL.createObjectURL).toBe(original)
    const copy = [...urls]
    revokeObjectUrls(urls)
    expect(revoked).toEqual(copy)
    expect(urls).toEqual([])
    revoked.length = 0
    expect(() =>
      captureObjectUrls(() => {
        URL.createObjectURL(new Blob(['c']))
        throw new Error('parse failed')
      }),
    ).toThrow('parse failed')
    expect(revoked).toHaveLength(1)
    expect(URL.createObjectURL).toBe(original)
    spy.mockRestore()
  })

  it('a skeleton-only FBX has no geometry to preview', () => {
    const skeleton = `; FBX 7.3.0 project file
FBXHeaderExtension:  {
	FBXVersion: 7300
}
GlobalSettings:  {
	Version: 1000
}
Objects:  {
	Model: 100, "Model::Hips", "LimbNode" {
		Version: 232
	}
}
Connections:  {
	C: "OO",100,0
}
`
    const model = new FBXLoader().parse(ab(new TextEncoder().encode(skeleton)), '')
    expect(hasGeometry(model)).toBe(false)
    model.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)))
    expect(hasGeometry(model)).toBe(true)
    expect(hasGeometry(new THREE.Group().add(new THREE.Mesh(new THREE.BufferGeometry())))).toBe(false)
  })
})

describe('OBJ with line and point statements', () => {
  const verts = ['v 0 0 0', 'v 1 0 0', 'v 0 1 0']

  it('keeps the faces as a mesh', () => {
    const obj = [...verts, 'p 1', 'l 1 2', 'f 1 2 3', ''].join(String.fromCharCode(13, 10))
    const group = new OBJLoader().parse(dropLinesAndPointsFromFacedObj(obj))
    expect(group.children.map((c) => c.type)).toEqual(['Mesh'])
    expect(hasGeometry(group)).toBe(true)
  })

  it('removes a continued line statement whole', () => {
    const bs = String.fromCharCode(92)
    const out = dropLinesAndPointsFromFacedObj([...verts, 'l 1 ' + bs, '2', 'f 1 2 3'].join(String.fromCharCode(10)))
    expect(out.split(String.fromCharCode(10)).filter(Boolean)).toEqual([...verts, 'f 1 2 3'])
  })

  it('leaves a file without faces unchanged', () => {
    const obj = [...verts, 'p 1 2 3'].join(String.fromCharCode(10))
    expect(dropLinesAndPointsFromFacedObj(obj)).toBe(obj)
  })
})

describe('video sources', () => {
  it('maps the four video types to the raw route, with the analyzer hints', async () => {
    const p = fake([f(1, 'a.mp4'), f(2, 'b.m4v'), f(3, 'c.webm'), f(4, 'd.MOV', { ext: 'MOV', size: 4_000_000_000 })], [
      { fileRecordId: '1', analyzer: 'video', data: { durationS: 2.5, width: 320, height: 240, fps: 29.97, codec: 'avc1', hasAudio: false } },
    ])
    expect(await getPreviewSource(p, 1)).toEqual({ kind: 'video', url: '/files/1/raw', durationS: 2.5, width: 320, height: 240, fps: 29.97 })
    for (const id of [2, 3, 4]) expect(await getPreviewSource(p, id)).toEqual({ kind: 'video', url: `/files/${id}/raw` })
  })

  it('drops unusable hints and still offers a file the analyzer refused', async () => {
    const p = fake([f(1, 'a.mp4'), f(2, 'b.mp4')], [
      { fileRecordId: '1', analyzer: 'video', data: { durationS: -1, width: '320', height: Infinity, fps: 100000 } },
      { fileRecordId: '2', analyzer: 'video', data: null, error: 'Video header could not be read: truncated' },
    ])
    expect(await getPreviewSource(p, 1)).toEqual({ kind: 'video', url: '/files/1/raw' })
    expect(await getPreviewSource(p, 2)).toEqual({ kind: 'video', url: '/files/2/raw' })
  })

  it('has no video poster', () => {
    expect(isPosterable({ kind: 'video', url: '/files/1/raw' })).toBe(false)
  })
})

describe('audio sources', () => {
  const peaks = Array.from({ length: 256 }, (_, i) => i % 256)
  it('maps the audio types to the raw route, with the analyzer hints', async () => {
    const files = ['a.wav', 'b.ogg', 'c.mp3', 'd.flac', 'e.opus', 'f.m4a', 'g.WAVE'].map((n, i) => f(i + 1, n))
    const p = fake(files, [
      {
        fileRecordId: '1',
        analyzer: 'audio',
        data: { container: 'wav', codec: 'pcm', durationS: 3.5, sampleRate: 48000, channels: 2, bitDepth: 24, lossless: true, loop: { startSample: 0, endSample: 48000, startS: 0, endS: 1, source: 'smpl' }, cueCount: 2, peaks },
      },
    ])
    expect(await getPreviewSource(p, 1)).toEqual({
      kind: 'audio',
      url: '/files/1/raw',
      durationS: 3.5,
      loop: { startS: 0, endS: 1 },
      peaks,
      facts: { container: 'wav', codec: 'pcm', durationS: 3.5, sampleRate: 48000, channels: 2, bitDepth: 24, lossless: true, loopStartSample: 0, loopEndSample: 48000, cueCount: 2 },
    })
    for (const id of [2, 3, 4, 5, 6, 7]) expect(await getPreviewSource(p, id)).toEqual({ kind: 'audio', url: `/files/${id}/raw` })
  })

  it('drops unusable hints and still offers a file the analyzer refused', async () => {
    const p = fake([f(1, 'a.wav'), f(2, 'b.wav')], [
      { fileRecordId: '1', analyzer: 'audio', data: { durationS: -1, loop: { startS: 5, endS: 2 }, peaks: [1, 2, 999], channels: '2', codec: '<b>x</b>'.repeat(20), cueCount: 1e12 } },
      { fileRecordId: '2', analyzer: 'audio', data: null, error: 'Audio header could not be read: truncated' },
    ])
    expect(await getPreviewSource(p, 1)).toEqual({ kind: 'audio', url: '/files/1/raw', facts: { codec: '<b>x</b><b>x</b><b>x</b><b>x</b>' } })
    expect(await getPreviewSource(p, 2)).toEqual({ kind: 'audio', url: '/files/2/raw' })
  })

  it('marks what Chromium cannot play: AIFF, ADPCM and ALAC', async () => {
    const p = fake([f(1, 'a.aiff'), f(2, 'b.wav'), f(3, 'c.m4a'), f(4, 'd.aif')], [
      { fileRecordId: '2', analyzer: 'audio', data: { container: 'wav', codec: 'adpcm-ima' } },
      { fileRecordId: '3', analyzer: 'audio', data: { container: 'm4a', codec: 'alac' } },
    ])
    for (const id of [1, 2, 3, 4]) expect(await getPreviewSource(p, id)).toMatchObject({ kind: 'audio', playable: false })
  })

  it('serves audio with its media type, so the player can use it', () => {
    expect(['wav', 'wave', 'ogg', 'opus', 'mp3', 'flac', 'm4a', 'aiff', 'AIF', 'aifc'].map(contentTypeFor)).toEqual([
      'audio/wav', 'audio/wav', 'audio/ogg', 'audio/ogg', 'audio/mpeg', 'audio/flac', 'audio/mp4', 'audio/aiff', 'audio/aiff', 'audio/aiff',
    ])
  })

  it('has no audio poster', () => {
    expect(isPosterable({ kind: 'audio', url: '/files/1/raw' })).toBe(false)
  })

  it('lists the facts in reading order, and marks what differs between two versions', () => {
    const a = { container: 'wav', codec: 'pcm', durationS: 61.25, sampleRate: 44100, channels: 2, bitDepth: 16, lossless: true, loopStartSample: 0, loopEndSample: 44100, cueCount: 1 }
    const b = { ...a, sampleRate: 48000, loopEndSample: 48000 }
    expect(audioFactRows(a)).toEqual([
      { key: 'durationS', label: 'Duration', value: '1:01.250' },
      { key: 'codec', label: 'Format', value: 'WAV, PCM' },
      { key: 'sampleRate', label: 'Sample rate', value: '44.1 kHz' },
      { key: 'channels', label: 'Channels', value: 'Stereo' },
      { key: 'bitDepth', label: 'Bit depth', value: '16-bit' },
      { key: 'loop', label: 'Loop', value: 'samples 0 to 44100' },
      { key: 'cueCount', label: 'Cue points', value: '1' },
    ])
    expect(audioDifferences(a, b)).toEqual(new Set(['sampleRate', 'loop']))
    expect(audioFactRows({ codec: 'mp3', durationS: 2, durationEstimated: true, bitrateKbps: 128, vbr: true, encoderDelay: 576, encoderPadding: 1200, channels: 1 })).toEqual([
      { key: 'durationS', label: 'Duration', value: 'about 0:02.000' },
      { key: 'codec', label: 'Format', value: 'MP3' },
      { key: 'channels', label: 'Channels', value: 'Mono' },
      { key: 'bitrateKbps', label: 'Bitrate', value: '128 kbps (variable)' },
      { key: 'encoderGap', label: 'Encoder gap', value: '576 samples at the start, 1200 at the end' },
    ])
  })
})

describe('audio player helpers', () => {
  it('moves the scrubber by key: arrows 1 s, Page keys 10 s, Home and End, inside the clip', () => {
    expect(keySeek('ArrowRight', 5, 90)).toBe(6)
    expect(keySeek('ArrowUp', 5, 90)).toBe(6)
    expect(keySeek('ArrowLeft', 0.4, 90)).toBe(0)
    expect(keySeek('PageUp', 85, 90)).toBe(90)
    expect(keySeek('PageDown', 15, 90)).toBe(5)
    expect(keySeek('Home', 42, 90)).toBe(0)
    expect(keySeek('End', 42, 90)).toBe(90)
    expect(keySeek('a', 42, 90)).toBeUndefined()
    expect(keySeek('End', 42, Number.NaN)).toBeUndefined()
  })

  it('reads the position as words a screen reader can say', () => {
    expect(spokenPosition(12.4, 90)).toBe('0:12 of 1:30')
    expect(spokenPosition(3725, 7200)).toBe('1:02:05 of 2:00:00')
    expect(spokenPosition(3, Number.NaN)).toBe('0:03')
  })

  it('jumps back to the loop start at the loop end, only when the loop region is on', () => {
    const loop = { startS: 1, endS: 3 }
    expect(loopJump(2.9, loop, true)).toBeUndefined()
    expect(loopJump(3, loop, true)).toBe(1)
    expect(loopJump(3.4, loop, true)).toBe(1)
    expect(loopJump(3.4, loop, false)).toBeUndefined()
    expect(loopJump(3.4, undefined, true)).toBeUndefined()
  })

  it('keeps the volume between 0 and 1, and anything unusable is the quiet default', () => {
    expect(clampVolume(0.5)).toBe(0.5)
    expect(clampVolume(0)).toBe(0)
    for (const bad of [-1, 2, Number.NaN, '1', undefined]) expect(clampVolume(bad)).toBe(0.25)
  })
})

describe('video time arithmetic', () => {
  it('falls back to 30 fps', () => {
    for (const bad of [undefined, 0, -5, Number.NaN, Infinity, 5000, '24']) expect(usableFps(bad)).toBe(30)
    expect(usableFps(23.976)).toBe(23.976)
  })

  it('steps exactly one frame, forward and back, at awkward rates', () => {
    for (const fps of [24, 23.976, 29.97, 30, 60]) {
      let t = 0
      for (let i = 1; i <= 40; i++) {
        t = stepTime(t, fps, 1, 10)
        expect(frameAt(t, fps)).toBe(i)
      }
      for (let i = 39; i >= 0; i--) {
        t = stepTime(t, fps, -1, 10)
        expect(frameAt(t, fps)).toBe(i)
      }
    }
  })

  it('stays inside the clip', () => {
    expect(frameAt(stepTime(0, 30, -1, 2), 30)).toBe(0)
    const end = stepTime(2, 30, 1, 2)
    expect(end).toBeLessThanOrEqual(2)
    expect(frameAt(end, 30)).toBe(59)
    expect(frameAt(stepTime(1, 30, 1, Number.NaN), 30)).toBe(31)
  })

  it('formats times', () => {
    expect(formatTime(0)).toBe('0:00.000')
    expect(formatTime(61.5)).toBe('1:01.500')
    expect(formatTime(3600.25)).toBe('1:00:00.250')
    expect(formatTime(Number.NaN)).toBe('0:00.000')
  })
})

describe('compare view sync', () => {
  it('delivers to the other viewer only, and replays the last value to a late one', () => {
    const bus = createSyncBus<number>()
    const a = Symbol('a')
    const b = Symbol('b')
    const gotA: number[] = []
    const gotB: number[] = []
    bus.subscribe(a, (v) => gotA.push(v))
    bus.publish(a, 1)
    const off = bus.subscribe(b, (v) => gotB.push(v))
    bus.publish(b, 2)
    bus.publish(a, 3)
    off()
    bus.publish(a, 4)
    expect(gotA).toEqual([2])
    expect(gotB).toEqual([1, 3])
    expect(bus.last()).toBe(4)
  })

  it('keeps framing across models of different size', () => {
    const shared = toRelativeCamera([2, 4, 6], [0, 1, 0], 2)
    expect(fromRelativeCamera(shared, 10)).toEqual({ position: [10, 20, 30], target: [0, 5, 0] })
    expect(fromRelativeCamera(toRelativeCamera([1, 1, 1], [0, 0, 0], 0), 0)).toEqual({ position: [1, 1, 1], target: [0, 0, 0] })
  })

  it('zooms about the pointer and clamps', () => {
    const z = zoomAt(IDENTITY_PAN_ZOOM, 2, 10, -20)
    expect(z).toEqual({ scale: 2, x: -10, y: 20 })
    expect(zoomAt(z, 1e9, 0, 0).scale).toBe(MAX_ZOOM)
    expect(zoomAt(z, 0, 0, 0).scale).toBe(MIN_ZOOM)
  })
})
