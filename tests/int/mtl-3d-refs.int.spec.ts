/**
 * Tests Track 2B: `.mtl` analyzer, OBJ/DAE/glTF/FBX 3D reference emission, and GameMaker v7
 * terminal media references (`sprite-frame`, `sprite-layer-frame`, `font-atlas`, `sound-file`).
 */
import { describe, expect, it } from 'vitest'

import { daeAnalyzer } from '@/analysis/dae'
import { fbxAnalyzer } from '@/analysis/fbx'
import { gamemakerAnalyzer } from '@/analysis/gamemaker'
import { gltfAnalyzer } from '@/analysis/gltf'
import { mtlAnalyzer } from '@/analysis/mtl'
import { objAnalyzer } from '@/analysis/obj'
import { scanMtl } from '@/engine/mesh'
import { mtlMaterialSource } from '@/preview/extraMaterials'

function fakeAccess(files: Record<string, { id: number; bytes: Uint8Array }>) {
  const byRel = new Map(Object.entries(files).map(([rel, v]) => [rel, { id: v.id, relPath: rel, name: rel.split('/').pop()! }]))
  const byId = new Map(Object.values(files).map((v) => [String(v.id), v.bytes]))
  return {
    async readBytes(id: string | number) {
      const b = byId.get(String(id))
      if (!b) throw new Error('missing file')
      return b
    },
    async openRead() {
      throw new Error('unexpected openRead')
    },
    async resolveSibling(fileId: string | number, ref: string) {
      const owner = [...byRel.values()].find((v) => String(v.id) === String(fileId))
      const dir = owner && owner.relPath.includes('/') ? owner.relPath.slice(0, owner.relPath.lastIndexOf('/')) : ''
      const norm = (dir ? `${dir}/${ref}` : ref).replace(/\\/g, '/').replace(/\/\.\//g, '/')
      const stack: string[] = []
      for (const s of norm.split('/')) {
        if (!s || s === '.') continue
        if (s === '..') stack.pop()
        else stack.push(s)
      }
      return byRel.get(stack.join('/')) ?? null
    },
    async resolveSiblings(fileId: string | number, refs: readonly string[]) {
      return Promise.all(refs.map((r) => this.resolveSibling(fileId, r)))
    },
  }
}

function buildMinimalFbxWithTexture(texPath: string): Uint8Array {
  const enc = new TextEncoder()
  const parts: number[] = []
  const pushU32 = (v: number) => {
    const b = new ArrayBuffer(4)
    new DataView(b).setUint32(0, v, true)
    parts.push(...new Uint8Array(b))
  }
  const pushI64 = (v: number) => {
    const b = new ArrayBuffer(8)
    new DataView(b).setBigInt64(0, BigInt(v), true)
    parts.push(...new Uint8Array(b))
  }
  const writeNode = (name: string, props: { type: 'L' | 'S'; val: bigint | string }[], children: Uint8Array[] = []): Uint8Array => {
    const buf: number[] = []
    const wU32 = (v: number) => {
      const b = new ArrayBuffer(4)
      new DataView(b).setUint32(0, v, true)
      buf.push(...new Uint8Array(b))
    }
    const propBytes: number[] = []
    for (const p of props) {
      propBytes.push(p.type.charCodeAt(0))
      if (p.type === 'L') {
        const b = new ArrayBuffer(8)
        new DataView(b).setBigInt64(0, p.val as bigint, true)
        propBytes.push(...new Uint8Array(b))
      } else {
        const sb = enc.encode(p.val as string)
        const lb = new ArrayBuffer(4)
        new DataView(lb).setUint32(0, sb.length, true)
        propBytes.push(...new Uint8Array(lb), ...sb)
      }
    }
    const nameB = enc.encode(name)
    const childrenBytes = children.flatMap((c) => [...c])
    const hasChild = children.length > 0
    const endOffsetOffset = parts.length
    const bodyLen = 13 + nameB.length + propBytes.length + childrenBytes.length + (hasChild ? 13 : 0)
    wU32(endOffsetOffset) // placeholder, patched relative to stream
    void endOffsetOffset
    void bodyLen
    const out: number[] = []
    out.push(...buf)
    return Uint8Array.from([])
  }
  void pushI64
  void pushU32
  void writeNode

  // Build using an absolute-offset emitter for FBX v7400 (13-byte node headers)
  const raw: number[] = []
  raw.push(...enc.encode('Kaydara FBX Binary  \0'), 0x1a, 0x00)
  const vb = new ArrayBuffer(4)
  new DataView(vb).setUint32(0, 7400, true)
  raw.push(...new Uint8Array(vb))

  const patchU32 = (at: number, v: number) => {
    const b = new ArrayBuffer(4)
    new DataView(b).setUint32(0, v, true)
    raw.splice(at, 4, ...new Uint8Array(b))
  }
  const emitU32 = (v: number) => {
    const b = new ArrayBuffer(4)
    new DataView(b).setUint32(0, v, true)
    raw.push(...new Uint8Array(b))
  }
  const emitNode = (name: string, props: { type: 'L' | 'S'; val: bigint | string }[], childrenFn?: () => void) => {
    const endAt = raw.length
    emitU32(0)
    emitU32(props.length)
    const propLenAt = raw.length
    emitU32(0)
    const nb = enc.encode(name)
    raw.push(nb.length)
    raw.push(...nb)
    const propStart = raw.length
    for (const p of props) {
      raw.push(p.type.charCodeAt(0))
      if (p.type === 'L') {
        const b = new ArrayBuffer(8)
        new DataView(b).setBigInt64(0, p.val as bigint, true)
        raw.push(...new Uint8Array(b))
      } else {
        const sb = enc.encode(p.val as string)
        emitU32(sb.length)
        raw.push(...sb)
      }
    }
    patchU32(propLenAt, raw.length - propStart)
    if (childrenFn) {
      childrenFn()
      raw.push(...new Array(13).fill(0))
    }
    patchU32(endAt, raw.length)
  }

  emitNode('Objects', [], () => {
    emitNode(
      'Texture',
      [
        { type: 'L', val: BigInt(1) },
        { type: 'S', val: 'Tex\x00\x01Texture' },
        { type: 'S', val: '' },
      ],
      () => {
        emitNode('RelativeFilename', [{ type: 'S', val: texPath }])
      },
    )
  })
  raw.push(...new Array(13).fill(0))
  return new Uint8Array(raw)
}

describe('Track 2B: .mtl, 3D references, and GameMaker media refs', () => {
  it('analyzes .mtl and emits texture references', async () => {
    const enc = new TextEncoder()
    const access = fakeAccess({
      'props/Crate.mtl': { id: 1, bytes: enc.encode('newmtl wood\nmap_Kd textures/wood.png\n') },
      'props/textures/wood.png': { id: 2, bytes: new Uint8Array([1]) },
    })
    const res = await mtlAnalyzer.analyze({
      file: { id: 1, name: 'Crate.mtl', ext: 'mtl', relPath: 'props/Crate.mtl', sourceId: '1', class: 'asset' } as never,
      access: access as never,
    })
    expect(res.tags).toEqual(expect.arrayContaining(['mtl', 'material', 'textured']))
    expect(res.references).toEqual([{ kind: 'texture', targetPath: 'props/textures/wood.png' }])
  })

  it('emits references for OBJ (material-lib + texture), DAE (texture), glTF (buffer + texture), and FBX (texture)', async () => {
    const enc = new TextEncoder()
    const access = fakeAccess({
      'models/Crate.obj': { id: 10, bytes: enc.encode('mtllib Crate.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl wood\nf 1 2 3\n') },
      'models/Crate.mtl': { id: 11, bytes: enc.encode('newmtl wood\nmap_Kd albedo.png\n') },
      'models/albedo.png': { id: 12, bytes: new Uint8Array([1]) },
      'models/Crate.dae': {
        id: 13,
        bytes: enc.encode(
          '<COLLADA version="1.4.1"><library_images><image id="tex"><init_from>albedo.png</init_from></image></library_images></COLLADA>',
        ),
      },
      'models/Crate.gltf': {
        id: 14,
        bytes: enc.encode(
          JSON.stringify({
            asset: { version: '2.0' },
            buffers: [{ uri: 'Crate.bin', byteLength: 4 }],
            images: [{ uri: 'albedo.png' }],
            meshes: [{ primitives: [] }],
          }),
        ),
      },
      'models/Crate.bin': { id: 15, bytes: new Uint8Array([1, 2, 3, 4]) },
      'models/Crate.fbx': { id: 16, bytes: buildMinimalFbxWithTexture('albedo.png') },
    })

    const objRes = await objAnalyzer.analyze({
      file: { id: 10, name: 'Crate.obj', ext: 'obj', relPath: 'models/Crate.obj', sourceId: '1', class: 'asset' } as never,
      access: access as never,
    })
    expect(objRes.references).toEqual(
      expect.arrayContaining([
        { kind: 'material-lib', targetPath: 'models/Crate.mtl' },
        { kind: 'texture', targetPath: 'models/albedo.png' },
      ]),
    )

    const daeRes = await daeAnalyzer.analyze({
      file: { id: 13, name: 'Crate.dae', ext: 'dae', relPath: 'models/Crate.dae', sourceId: '1', class: 'asset' } as never,
      access: access as never,
    })
    expect(daeRes.references).toEqual([{ kind: 'texture', targetPath: 'models/albedo.png' }])

    const gltfRes = await gltfAnalyzer.analyze({
      file: { id: 14, name: 'Crate.gltf', ext: 'gltf', relPath: 'models/Crate.gltf' },
      access: access as never,
    })
    expect(gltfRes.references).toEqual(
      expect.arrayContaining([
        { kind: 'buffer', targetPath: 'models/Crate.bin' },
        { kind: 'texture', targetPath: 'models/albedo.png' },
      ]),
    )

    const fbxRes = await fbxAnalyzer.analyze({
      file: { id: 16, name: 'Crate.fbx', ext: 'fbx', relPath: 'models/Crate.fbx', sourceId: '1', class: 'asset' } as never,
      access: access as never,
    })
    expect(fbxRes.references).toEqual([{ kind: 'texture', targetPath: 'models/albedo.png' }])
  })

  it('emits GameMaker v7 terminal media references (sprite-frame, sprite-layer-frame, font-atlas, sound-file)', async () => {
    const enc = new TextEncoder()
    const spriteYy = JSON.stringify({
      $GMSprite: '',
      name: 'spr_hero',
      frames: [{ $GMSpriteFrame: '', name: 'frame0' }],
      layers: [
        { $GMImageLayer: '', name: 'layer0', visible: true, opacity: 100 },
        { $GMImageLayer: '', name: 'layer1', visible: true, opacity: 100 },
      ],
      parent: { path: 'folders/Sprites.yy' },
    })
    const fontYy = JSON.stringify({ $GMFont: '', name: 'fnt_ui', fontName: 'Arial', parent: { path: 'folders/Fonts.yy' } })
    const soundYy = JSON.stringify({ $GMSound: '', name: 'snd_hit', soundFile: 'snd_hit.wav', parent: { path: 'folders/Audio.yy' } })

    const access = fakeAccess({
      'sprites/spr_hero/spr_hero.yy': { id: 1, bytes: enc.encode(spriteYy) },
      'sprites/spr_hero/frame0.png': { id: 2, bytes: new Uint8Array([1]) },
      'sprites/spr_hero/layers/frame0/layer0.png': { id: 3, bytes: new Uint8Array([1]) },
      'sprites/spr_hero/layers/frame0/layer1.png': { id: 8, bytes: new Uint8Array([1]) },
      'fonts/fnt_ui/fnt_ui.yy': { id: 4, bytes: enc.encode(fontYy) },
      'fonts/fnt_ui/fnt_ui.png': { id: 5, bytes: new Uint8Array([1]) },
      'sounds/snd_hit/snd_hit.yy': { id: 6, bytes: enc.encode(soundYy) },
      'sounds/snd_hit/snd_hit.wav': { id: 7, bytes: new Uint8Array([1]) },
    })

    const spRes = await gamemakerAnalyzer.analyze({
      file: { id: 1, name: 'spr_hero.yy', ext: 'yy', relPath: 'sprites/spr_hero/spr_hero.yy', sourceId: '1', class: 'asset' } as never,
      access: {
        ...access,
        openRead: async () => new ReadableStream({ start: (c) => { c.enqueue(enc.encode(spriteYy.slice(0, 16))); c.close() } }),
      } as never,
    })
    expect(spRes.references).toEqual(
      expect.arrayContaining([
        { kind: 'sprite-frame', targetPath: 'sprites/spr_hero/frame0.png' },
        { kind: 'sprite-layer-frame', targetPath: 'sprites/spr_hero/layers/frame0/layer0.png' },
      ]),
    )

    const fntRes = await gamemakerAnalyzer.analyze({
      file: { id: 4, name: 'fnt_ui.yy', ext: 'yy', relPath: 'fonts/fnt_ui/fnt_ui.yy', sourceId: '1', class: 'asset' } as never,
      access: {
        ...access,
        openRead: async () => new ReadableStream({ start: (c) => { c.enqueue(enc.encode(fontYy.slice(0, 16))); c.close() } }),
      } as never,
    })
    expect(fntRes.references).toEqual(expect.arrayContaining([{ kind: 'font-atlas', targetPath: 'fonts/fnt_ui/fnt_ui.png' }]))

    const sndRes = await gamemakerAnalyzer.analyze({
      file: { id: 6, name: 'snd_hit.yy', ext: 'yy', relPath: 'sounds/snd_hit/snd_hit.yy', sourceId: '1', class: 'asset' } as never,
      access: {
        ...access,
        openRead: async () => new ReadableStream({ start: (c) => { c.enqueue(enc.encode(soundYy.slice(0, 16))); c.close() } }),
      } as never,
    })
    expect(sndRes.references).toEqual(expect.arrayContaining([{ kind: 'sound-file', targetPath: 'sounds/snd_hit/snd_hit.wav' }]))
  })

  it('extracts MTL PBR materialDefs and builds a MaterialSource preview', async () => {
    const mtlText = [
      'newmtl PaintedMetal',
      'Kd 0.6 0.2 0.1',
      'Ke 0.1 0.05 0.0',
      'Ns 100',
      'Pm 0.8',
      'Ni 1.5',
      'Pc 0.4',
      'Pcr 0.2',
      'Ps 0.3',
      'aniso 0.5',
      'd 0.7',
      'map_Kd albedo.png',
      'map_Bump normal_dx.png',
      'map_Pr rough.png',
      'map_Pm metal.png',
      'disp height.png',
    ].join('\n')
    const scan = scanMtl(new TextEncoder().encode(mtlText))
    expect(scan.materials).toBe(1)
    expect(scan.materialDefs).toHaveLength(1)
    const def = scan.materialDefs[0]!
    expect(def.name).toBe('PaintedMetal')
    expect(def.diffuseColor).toEqual([0.6, 0.2, 0.1])
    expect(def.emissiveColor).toEqual([0.1, 0.05, 0])
    expect(def.metallic).toBe(0.8)
    expect(def.roughness).toBeCloseTo(Math.sqrt(2 / 102), 4)
    expect(def.ior).toBe(1.5)
    expect(def.clearcoat).toBe(0.4)
    expect(def.clearcoatRoughness).toBe(0.2)
    expect(def.sheen).toBe(0.3)
    expect(def.anisotropy).toBe(0.5)
    expect(def.opacity).toBe(0.7)
    expect(def.transmission).toBeCloseTo(0.3, 4)
    expect(def.maps).toEqual({
      albedo: 'albedo.png',
      normal: 'normal_dx.png',
      roughness: 'rough.png',
      metallic: 'metal.png',
      height: 'height.png',
    })

    const fakePayload = {
      async find({ collection }: { collection: string }) {
        if (collection === 'file-references') {
          return {
            docs: [
              { id: 1, kind: 'texture', targetKey: null, targetPath: 'albedo.png', targetFileId: '10' },
              { id: 2, kind: 'texture', targetKey: null, targetPath: 'normal_dx.png', targetFileId: '11' },
            ],
            totalDocs: 2,
          }
        }
        return {
          docs: [
            { id: 10, name: 'albedo.png', relPath: 'albedo.png', ext: 'png', class: 'asset', status: 'present' },
            { id: 11, name: 'normal_dx.png', relPath: 'normal_dx.png', ext: 'png', class: 'asset', status: 'present' },
          ],
          totalDocs: 2,
        }
      },
      async findByID({ id }: { id: number }) {
        if (id === 10) return { id: 10, name: 'albedo.png', relPath: 'albedo.png', ext: 'png', class: 'asset', status: 'present' }
        if (id === 11) return { id: 11, name: 'normal_dx.png', relPath: 'normal_dx.png', ext: 'png', class: 'asset', status: 'present' }
        return null
      },
    }
    const src = await mtlMaterialSource(
      fakePayload as never,
      { id: 5, name: 'metal.mtl', relPath: 'metal.mtl', ext: 'mtl', class: 'asset', status: 'present' },
      {
        materials: 1,
        textures: [
          { ref: 'albedo.png', fileRecordId: 10 },
          { ref: 'normal_dx.png', fileRecordId: 11 },
        ],
        materialDefs: scan.materialDefs,
      },
    )
    expect(src?.kind).toBe('material')
    if (src?.kind !== 'material') return
    expect(src.engine).toBe('mtl')
    expect(src.textures.albedo?.url).toBe('/files/10/raw')
    expect(src.textures.normal?.url).toBe('/files/11/raw')
    expect(src.material).toMatchObject({
      normalEnabled: true,
      normalFormat: 'dx',
      clearcoatEnabled: true,
      sheenEnabled: true,
      anisotropyEnabled: true,
      transmissionEnabled: true,
    })
  })

  it('regression: parses variable-arity MTL options, fixes Tf polarity, prioritizes PBR directives, avoids cross-material texture bleed, and matches path suffixes', async () => {
    const mtlText = [
      'newmtl Chrome',
      'Kd 0.9 0.9 0.9',
      'Pm 1',
      'Tf 0 0 0',
      'illum 2',
      'map_Kd diffuse.png',
      'map_Ka diffuse.png',
      'map_Ns spec.png',
      'map_Pr rough.png',
      'bump bump.png',
      'norm normal.png',
      'newmtl Brick',
      'map_Kd -s 2 2 brick.png',
      'map_Bump -s 2 2 -o 0.5 0.5 brick_n.png',
      'newmtl TintedGlass',
      'Tf 0.7 0.8 0.9',
      'newmtl ClearGlass',
      'illum 7',
      'Tf 1 1 1',
    ].join('\n')
    const scan = scanMtl(new TextEncoder().encode(mtlText))
    const chrome = scan.materialDefs[0]!
    expect(chrome.transmission).toBeUndefined()
    expect(chrome.maps?.ao).toBeUndefined()
    expect(chrome.maps?.roughness).toBe('rough.png')
    expect(chrome.maps?.normal).toBe('normal.png')

    const brick = scan.materialDefs[1]!
    expect(brick.maps?.albedo).toBe('brick.png')
    expect(brick.maps?.normal).toBe('brick_n.png')

    const tintedGlass = scan.materialDefs[2]!
    expect(tintedGlass.transmission).toBeCloseTo(0.8, 4)

    const clearGlass = scan.materialDefs[3]!
    expect(clearGlass.transmission).toBe(1)

    // Textureless defs[0] must NOT steal textures from defs[1]
    const bleedScan = scanMtl(new TextEncoder().encode('newmtl SolidChrome\nKd 0.9 0.9 0.9\nPm 1\nnewmtl Brick\nmap_Kd brick_albedo.png\n'))
    const bleedPayload = {
      async find({ collection }: { collection: string }) {
        if (collection === 'file-references') {
          return {
            docs: [
              { id: 1, kind: 'texture', targetKey: null, targetPath: 'brick_albedo.png', targetFileId: '10' },
              { id: 2, kind: 'mesh', targetKey: null, targetPath: 'scene.obj', targetFileId: '11' },
            ],
            totalDocs: 2,
          }
        }
        return {
          docs: [
            { id: 10, name: 'brick_albedo.png', relPath: 'tex/brick_albedo.png', ext: 'png', class: 'asset', status: 'present' },
            { id: 11, name: 'scene.obj', relPath: 'scene.obj', ext: 'obj', class: 'asset', status: 'present' },
          ],
          totalDocs: 2,
        }
      },
    }
    const bleedSrc = await mtlMaterialSource(
      bleedPayload as never,
      { id: 5, name: 'multi.mtl', relPath: 'multi.mtl', ext: 'mtl', class: 'asset', status: 'present' },
      {
        materials: 2,
        textures: [{ ref: 'brick_albedo.png', fileRecordId: 10 }],
        materialDefs: bleedScan.materialDefs,
      },
    )
    if (bleedSrc?.kind === 'material') {
      expect(bleedSrc.textures.albedo).toBeUndefined()
      expect(bleedSrc.missingSlots).toEqual([])
    }

    // Path suffix match avoids colliding basenames across folders
    const dupScan = scanMtl(new TextEncoder().encode('newmtl Wood\nmap_Kd wood/albedo.png\nnewmtl Metal\nmap_Kd metal/albedo.png\n'))
    const dupPayload = {
      async find({ collection }: { collection: string }) {
        if (collection === 'file-references') {
          return {
            docs: [
              { id: 1, kind: 'texture', targetKey: null, targetPath: 'wood/albedo.png', targetFileId: '20' },
              { id: 2, kind: 'texture', targetKey: null, targetPath: 'metal/albedo.png', targetFileId: '21' },
            ],
            totalDocs: 2,
          }
        }
        return {
          docs: [
            { id: 20, name: 'albedo.png', relPath: 'wood/albedo.png', ext: 'png', class: 'asset', status: 'present' },
            { id: 21, name: 'albedo.png', relPath: 'metal/albedo.png', ext: 'png', class: 'asset', status: 'present' },
          ],
          totalDocs: 2,
        }
      },
    }
    const dupSrc = await mtlMaterialSource(
      dupPayload as never,
      { id: 6, name: 'dup.mtl', relPath: 'dup.mtl', ext: 'mtl', class: 'asset', status: 'present' },
      {
        materials: 2,
        textures: [
          { ref: 'wood/albedo.png', fileRecordId: 20 },
          { ref: 'metal/albedo.png', fileRecordId: 21 },
        ],
        materialDefs: dupScan.materialDefs,
      },
    )
    expect(dupSrc?.kind).toBe('material')
    if (dupSrc?.kind === 'material') {
      expect(dupSrc.textures.albedo?.url).toBe('/files/20/raw')
    }
  })
})
