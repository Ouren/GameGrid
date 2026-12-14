import { Document, NodeIO, WebIO } from '@gltf-transform/core'
import { describe, expect, it } from 'vitest'

import { companionDependentAnalyzers } from '@/analysis'
import { gltfAnalyzer, MAX_DATA_URI_BYTES, type GltfFileAccess, type GltfFileDoc } from '@/analysis/gltf'

// Fixtures are built in code with glTF-Transform's Document API; no real assets.

/** In-memory FileAccess: files by id, siblings by name. */
function fake(files: Record<string, Uint8Array>) {
  const access: GltfFileAccess = {
    async readBytes(id) {
      const b = files[String(id)]
      if (!b) throw new Error(`no such file ${id}`)
      return b
    },
    async resolveSibling(_id, ref) {
      // mimic the real contract: decode, refuse escapes, only indexed names resolve
      const name = decodeURIComponent(ref)
      return Object.hasOwn(files, name) ? { id: name } : null
    },
  }
  return access
}

const run = (file: GltfFileDoc, files: Record<string, Uint8Array>) => gltfAnalyzer.analyze({ file, access: fake(files) })
const glbFile = (bytes: Uint8Array) => run({ id: 'a.glb', ext: 'glb' }, { 'a.glb': bytes })

function cube(doc: Document) {
  const buf = doc.createBuffer()
  const pos = doc
    .createAccessor()
    .setType('VEC3')
    .setBuffer(buf)
    .setArray(new Float32Array([-1, -2, -3, 1, -2, -3, 1, 2, -3, -1, 2, -3, -1, -2, 3, 1, -2, 3, 1, 2, 3, -1, 2, 3]))
  const idx = doc
    .createAccessor()
    .setType('SCALAR')
    .setBuffer(buf)
    .setArray(new Uint16Array([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4]))
  const prim = doc.createPrimitive().setAttribute('POSITION', pos).setIndices(idx)
  const mesh = doc.createMesh('m').addPrimitive(prim)
  const node = doc.createNode('n').setMesh(mesh)
  doc.createScene().addChild(node)
  return { buf, prim, mesh, node, pos, idx }
}

const io = new NodeIO()
const glb = (doc: Document) => io.writeBinary(doc)

describe('gltfAnalyzer.accepts', () => {
  it('re-analyzes a model when the Godot .import file beside it changes', () => {
    expect(gltfAnalyzer.companionExts).toEqual(['import'])
    expect(companionDependentAnalyzers('import').map((t) => t.analyzer)).toContain('gltf')
    expect(companionDependentAnalyzers('.IMPORT')).toContainEqual({ analyzer: 'gltf', exts: ['glb', 'gltf'] })
    // Only the file that holds the clip names counts: a glTF does not depend on its .bin or texture.
    expect(companionDependentAnalyzers('bin').map((t) => t.analyzer)).not.toContain('gltf')
  })

  it('takes glb and gltf only, in any case', () => {
    expect(gltfAnalyzer.accepts({ id: 1, ext: 'glb' })).toBe(true)
    expect(gltfAnalyzer.accepts({ id: 1, ext: 'GLTF' })).toBe(true)
    expect(gltfAnalyzer.accepts({ id: 1, ext: 'fbx' })).toBe(false)
    expect(gltfAnalyzer.accepts({ id: 1, ext: '' })).toBe(false)
    expect(gltfAnalyzer.accepts({ id: 1 })).toBe(false)
  })
})

describe('gltfAnalyzer.analyze: GLB fixtures', () => {
  it('static indexed mesh: exact counts, bounds, minimal tags', async () => {
    const doc = new Document()
    cube(doc)
    const r = await glbFile(await glb(doc))
    expect(r.tags).toEqual(['gltf'])
    expect(r.metadata).toEqual({
      animations: 0,
      animationNames: [],
      skins: 0,
      joints: 0,
      morphTargets: 0,
      materials: 0,
      textures: 0,
      meshes: 1,
      primitives: 1,
      vertices: 8,
      triangles: 6,
      bounds: { min: [-1, -2, -3], max: [1, 2, 3] },
    })
  })

  it('non-indexed triangles: vertices / 3', async () => {
    const doc = new Document()
    const buf = doc.createBuffer()
    const pos = doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array(new Array(18).fill(0).map((_, i) => i)))
    doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos))
    const r = await glbFile(await glb(doc))
    expect(r.metadata.vertices).toBe(6)
    expect(r.metadata.triangles).toBe(2)
  })

  it('strips and fans give n-2; points and lines give 0', async () => {
    const doc = new Document()
    const buf = doc.createBuffer()
    const mk = (n: number) => doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array(n * 3))
    const mesh = doc.createMesh()
    mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', mk(6)).setMode(5)) // strip: 4
    mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', mk(5)).setMode(6)) // fan: 3
    mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', mk(9)).setMode(0)) // points
    mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', mk(4)).setMode(1)) // lines
    mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', mk(2)).setMode(5)) // degenerate strip: 0
    const r = await glbFile(await glb(doc))
    expect(r.metadata.primitives).toBe(5)
    expect(r.metadata.triangles).toBe(4 + 3)
  })

  it('animation, skin, morph targets, material and texture produce their tags and counts', async () => {
    const doc = new Document()
    const { prim, mesh, node, buf } = cube(doc)
    const target = doc
      .createPrimitiveTarget()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array(24)))
    const target2 = doc
      .createPrimitiveTarget()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array(24)))
    prim.addTarget(target).addTarget(target2)
    const j1 = doc.createNode('j1')
    const j2 = doc.createNode('j2')
    node.addChild(j1).addChild(j2)
    // two skins sharing j1: unique joints = 3
    const j3 = doc.createNode('j3')
    node.addChild(j3)
    node.setSkin(doc.createSkin('s1').addJoint(j1).addJoint(j2))
    const node2 = doc.createNode('n2').setMesh(mesh).setSkin(doc.createSkin('s2').addJoint(j1).addJoint(j3))
    doc.getRoot().listScenes()[0].addChild(node2)
    const tex = doc.createTexture('t').setImage(new Uint8Array([1, 2, 3])).setMimeType('image/png')
    doc.createMaterial('mat').setBaseColorTexture(tex)
    const times = doc.createAccessor().setType('SCALAR').setBuffer(buf).setArray(new Float32Array([0, 1]))
    const vals = doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array([0, 0, 0, 1, 1, 1]))
    const sampler = doc.createAnimationSampler().setInput(times).setOutput(vals)
    const channel = doc.createAnimationChannel().setTargetNode(j1).setTargetPath('translation').setSampler(sampler)
    doc.createAnimation('walk').addSampler(sampler).addChannel(channel)

    const r = await glbFile(await glb(doc))
    expect(r.tags).toEqual(['gltf', 'animated', 'skinned', 'morph-targets', 'textured'])
    expect(r.metadata).toMatchObject({
      animations: 1,
      animationNames: ['walk'],
      skins: 2,
      joints: 3,
      morphTargets: 2,
      materials: 1,
      textures: 1,
      meshes: 1,
      primitives: 1,
      triangles: 6,
    })
  })

  it('morphTargets is the max over primitives, not the sum', async () => {
    const doc = new Document()
    const buf = doc.createBuffer()
    const acc = () => doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array(9))
    const tgt = () => doc.createPrimitiveTarget().setAttribute('POSITION', acc())
    const mesh = doc.createMesh()
    mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', acc()).addTarget(tgt()))
    mesh.addPrimitive(doc.createPrimitive().setAttribute('POSITION', acc()).addTarget(tgt()).addTarget(tgt()).addTarget(tgt()))
    expect((await glbFile(await glb(doc))).metadata.morphTargets).toBe(3)
  })

  it('high-poly above 100,000 triangles, not at exactly 100,000', async () => {
    const make = async (tris: number) => {
      const doc = new Document()
      const buf = doc.createBuffer()
      const pos = doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array(tris * 9))
      doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos))
      return glbFile(await glb(doc))
    }
    expect((await make(100_000)).tags).not.toContain('high-poly')
    const over = await make(100_001)
    expect(over.tags).toContain('high-poly')
    expect(over.metadata.triangles).toBe(100_001)
  })

  it('bounds are the union across meshes and ignore node transforms', async () => {
    const doc = new Document()
    const buf = doc.createBuffer()
    const mkMesh = (arr: number[]) =>
      doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array(arr))))
    const scene = doc.createScene()
    scene.addChild(doc.createNode().setMesh(mkMesh([0, 0, 0, 1, 1, 1, 2, 0, 0])).setTranslation([100, 100, 100]).setScale([9, 9, 9]))
    scene.addChild(doc.createNode().setMesh(mkMesh([-5, 0, 0, 0, 3, 0, 0, 0, -7])))
    const r = await glbFile(await glb(doc))
    expect(r.metadata.bounds).toEqual({ min: [-5, 0, -7], max: [2, 3, 1] })
  })

  it('recomputes bounds from the data when accessor min/max were stripped, skipping NaN', async () => {
    const doc = new Document()
    const buf = doc.createBuffer()
    const pos = doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array([1, 2, 3, NaN, 0, 0, -1, -2, -3]))
    doc.createMesh().addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos))
    const bytes = await glb(doc)
    // strip min/max from the JSON chunk and re-wrap, keeping the chunk padded
    const { json, bin } = splitGlb(bytes)
    for (const a of json.accessors as Record<string, unknown>[]) {
      delete a.min
      delete a.max
    }
    const r = await glbFile(joinGlb(json, bin))
    expect(r.metadata.bounds).toEqual({ min: [-1, -2, -3], max: [1, 2, 3] })
  })

  it('no meshes: bounds null, zero counts', async () => {
    const doc = new Document()
    doc.createScene()
    const r = await glbFile(await glb(doc))
    expect(r.metadata).toMatchObject({ meshes: 0, primitives: 0, vertices: 0, triangles: 0, bounds: null })
    expect(r.tags).toEqual(['gltf'])
  })
})

describe('gltfAnalyzer.analyze: .gltf with sibling files', () => {
  async function gltfFixture() {
    const doc = new Document()
    const { buf } = cube(doc)
    buf.setURI('geo.bin')
    doc.createTexture('t').setImage(new Uint8Array([1, 2, 3])).setMimeType('image/png').setURI('tex.png')
    doc.createMaterial().setBaseColorTexture(doc.getRoot().listTextures()[0])
    const { json, resources } = await new WebIO().writeJSON(doc)
    return { json, resources }
  }
  const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o))

  it('loads buffers through resolveSibling and gives the same counts as the GLB', async () => {
    const { json, resources } = await gltfFixture()
    const r = await run({ id: 'm.gltf', ext: 'gltf' }, { 'm.gltf': enc(json), 'geo.bin': resources['geo.bin'], 'tex.png': resources['tex.png'] })
    expect(r.tags).toEqual(['gltf', 'textured'])
    expect(r.metadata).toMatchObject({ triangles: 6, vertices: 8, textures: 1, materials: 1, bounds: { min: [-1, -2, -3], max: [1, 2, 3] } })
    expect(r.metadata.missingImages).toBeUndefined()
  })

  it('a missing texture is reported, not fatal; a missing buffer is fatal', async () => {
    const { json, resources } = await gltfFixture()
    const r = await run({ id: 'm.gltf', ext: 'gltf' }, { 'm.gltf': enc(json), 'geo.bin': resources['geo.bin'] })
    expect(r.metadata.missingImages).toEqual(['tex.png'])
    await expect(run({ id: 'm.gltf', ext: 'gltf' }, { 'm.gltf': enc(json) })).rejects.toThrow(/not in the index/)
  })

  it('accepts data: URI buffers', async () => {
    const { json, resources } = await gltfFixture()
    const b64 = Buffer.from(resources['geo.bin']).toString('base64')
    const j = structuredClone(json) as { buffers: { uri: string }[] }
    j.buffers[0].uri = `data:application/octet-stream;base64,${b64}`
    const r = await run({ id: 'm.gltf', ext: 'gltf' }, { 'm.gltf': enc(j) })
    expect(r.metadata.triangles).toBe(6)
  })

  it.each([
    '../secret.bin',
    'sub/../../secret.bin',
    '..\\secret.bin',
    '%2e%2e/secret.bin',
    '/etc/passwd',
    '\\\\host\\share\\x.bin',
    'http://example.com/x.bin',
    'https://example.com/x.bin',
    'file:///C:/x.bin',
    'C:/x.bin',
    'ftp://x/y.bin',
  ])('refuses buffer uri %s without asking the file system', async (uri) => {
    const { json } = await gltfFixture()
    const j = structuredClone(json) as { buffers: { uri: string }[] }
    j.buffers[0].uri = uri
    let resolved = 0
    const access: GltfFileAccess = {
      async readBytes() {
        return enc(j)
      },
      async resolveSibling() {
        resolved++
        return { id: 'x' }
      },
    }
    await expect(gltfAnalyzer.analyze({ file: { id: 'm.gltf', ext: 'gltf' }, access })).rejects.toThrow(Error)
    expect(resolved).toBe(0)
  })

  it('refuses a hostile image uri too', async () => {
    const { json, resources } = await gltfFixture()
    const j = structuredClone(json) as { images: { uri: string }[] }
    j.images[0].uri = '../../outside.png'
    await expect(run({ id: 'm.gltf', ext: 'gltf' }, { 'm.gltf': enc(j), 'geo.bin': resources['geo.bin'] })).rejects.toThrow(/leaves the asset folder/)
  })

  it('a truncated .bin is an error', async () => {
    const { json, resources } = await gltfFixture()
    await expect(run({ id: 'm.gltf', ext: 'gltf' }, { 'm.gltf': enc(json), 'geo.bin': resources['geo.bin'].subarray(0, 10) })).rejects.toThrow(/truncated/)
  })
})

describe('gltfAnalyzer.analyze: malformed input throws a normal Error', () => {
  async function good() {
    const doc = new Document()
    cube(doc)
    return glb(doc)
  }
  const bad = (bytes: Uint8Array, ext: 'glb' | 'gltf' = 'glb') => run({ id: 'f', ext }, { f: bytes })

  it('empty, tiny, wrong magic', async () => {
    await expect(bad(new Uint8Array(0))).rejects.toThrow(Error)
    await expect(bad(new Uint8Array(8))).rejects.toThrow(/truncated/)
    const g = await good()
    const wrong = g.slice()
    wrong[0] = 0x00
    await expect(bad(wrong)).rejects.toThrow(/magic/)
  })

  it('every truncation point of a GLB throws, never hangs', async () => {
    const g = await good()
    for (let n = 0; n < g.byteLength; n += 7) {
      await expect(bad(g.subarray(0, n))).rejects.toThrow(Error)
    }
  })

  it('bad chunk length and bad JSON', async () => {
    const g = await good()
    const evil = new Uint8Array(g.slice())
    new DataView(evil.buffer).setUint32(12, 0xffffffff, true) // JSON chunk length
    await expect(bad(evil)).rejects.toThrow(/chunk length/)
    const { bin } = splitGlb(g)
    const notJson = joinRaw(new TextEncoder().encode('{"asset": '), bin)
    await expect(bad(notJson)).rejects.toThrow(/not valid JSON/)
    await expect(bad(joinRaw(new TextEncoder().encode('[1,2]'), bin))).rejects.toThrow(/not an object/)
  })

  it('a GLB without a JSON chunk', async () => {
    const header = new Uint8Array(12)
    const dv = new DataView(header.buffer)
    dv.setUint32(0, 0x46546c67, true)
    dv.setUint32(4, 2, true)
    dv.setUint32(8, 12, true)
    await expect(bad(header)).rejects.toThrow(Error)
  })

  it('a buffer larger than the BIN chunk (truncated BIN) is an error', async () => {
    const g = await good()
    const { json, bin } = splitGlb(g)
    await expect(bad(joinGlb(json, bin.subarray(0, 8)))).rejects.toThrow(/truncated/)
  })

  it('rejects non-2.x and missing asset, bad .gltf JSON, wrong types inside the JSON', async () => {
    const enc = (o: unknown) => new TextEncoder().encode(JSON.stringify(o))
    await expect(bad(enc({}), 'gltf')).rejects.toThrow(/asset.version/)
    await expect(bad(enc({ asset: { version: '1.0' } }), 'gltf')).rejects.toThrow(/asset.version/)
    await expect(bad(new TextEncoder().encode('not json'), 'gltf')).rejects.toThrow(/not valid JSON/)
    await expect(bad(new Uint8Array([0xff, 0xfe, 0x00]), 'gltf')).rejects.toThrow(Error)
    // garbage field types must not throw TypeErrors out of the analyzer or produce NaN
    const r = await bad(
      enc({
        asset: { version: '2.0' },
        meshes: [null, 5, { primitives: [null, { attributes: 7, mode: 'x', indices: -1 }] }],
        accessors: [null, { count: -3 }, { count: 1.5 }],
        skins: [{ joints: ['a', -1, 2, 2] }],
        animations: [{ name: 42 }, { name: 'ok' }],
      }),
      'gltf',
    )
    expect(r.metadata).toMatchObject({ meshes: 3, primitives: 1, vertices: 0, triangles: 0, joints: 1, skins: 1, animations: 2, animationNames: ['ok'], bounds: null })
  })

  it('rejects a .gltf whose JSON is over the size cap', async () => {
    await expect(bad(new Uint8Array(65 * 1024 * 1024), 'gltf')).rejects.toThrow(/too large/)
  })

  it('caps base64 data: URI size below MAX_JSON_BYTES to prevent unbounded allocation', async () => {
    const overB64Len = Math.ceil(((MAX_DATA_URI_BYTES + 4) * 4) / 3)
    const doc = {
      asset: { version: '2.0' },
      buffers: [{ byteLength: MAX_DATA_URI_BYTES + 1, uri: `data:application/octet-stream;base64,${'A'.repeat(overB64Len)}` }],
    }
    const bytes = new TextEncoder().encode(JSON.stringify(doc))
    expect(bytes.byteLength).toBeLessThan(64 * 1024 * 1024)
    await expect(bad(bytes, 'gltf')).rejects.toThrow(/data: URI is too large/)
  })

  it('honours an abort signal', async () => {
    const g = await good()
    const ac = new AbortController()
    ac.abort()
    await expect(gltfAnalyzer.analyze({ file: { id: 'f', ext: 'glb' }, access: fake({ f: g }), signal: ac.signal })).rejects.toThrow(/aborted/)
  })

  it('survives random byte flips: always a result or an Error, quickly', async () => {
    const g = await good()
    let seed = 12345
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    for (let i = 0; i < 300; i++) {
      const m = g.slice()
      for (let k = 0; k < 3; k++) m[Math.floor(rnd() * m.byteLength)] = Math.floor(rnd() * 256)
      try {
        const r = await bad(m)
        expect(r.tags[0]).toBe('gltf')
      } catch (e) {
        expect(e).toBeInstanceOf(Error)
      }
    }
  })

  it('analyzes EXT_meshopt_compression GLBs with fallback buffers and blocks oversized decoded buffers', async () => {
    const base = await good()
    const { json, bin } = splitGlb(base)
    const bvs = json.bufferViews as Record<string, unknown>[]
    const buffers = json.buffers as Record<string, unknown>[]
    buffers.push({ byteLength: 256, extensions: { EXT_meshopt_compression: { fallback: true } } })
    bvs[0] = {
      ...bvs[0],
      buffer: 1,
      extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: 0, byteLength: bvs[0]!.byteLength, byteStride: 12, count: 8, mode: 'ATTRIBUTES' } },
    }
    json.extensionsUsed = ['EXT_meshopt_compression']
    const okResult = await glbFile(joinGlb(json, bin))
    expect(okResult.metadata.meshopt).toBe(true)
    expect(okResult.metadata.vertices).toBe(8)
    expect(okResult.metadata.triangles).toBe(6)

    // Oversized decoded size (> 256 MiB) must fail cleanly.
    bvs[0] = {
      ...bvs[0],
      extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: 0, byteLength: 16, byteStride: 16, count: 20_000_000, mode: 'ATTRIBUTES' } },
    }
    await expect(glbFile(joinGlb(json, bin))).rejects.toThrow(/256 MiB cap/)
  })

  it('flags KHR_draco_mesh_compression in metadata.draco and adds the draco tag', async () => {
    const doc = new Document()
    cube(doc)
    const { json, bin } = splitGlb(await glb(doc))
    json.extensionsUsed = ['KHR_draco_mesh_compression']
    const result = await glbFile(joinGlb(json, bin))
    expect(result.metadata.draco).toBe(true)
    expect(result.tags).toContain('draco')
  })
})

// --- tiny GLB helpers for crafting malformed files ---

function splitGlb(bytes: Uint8Array) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const jl = dv.getUint32(12, true)
  const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jl))) as Record<string, unknown>
  const binStart = 20 + jl + 8
  const bin = bytes.subarray(binStart, binStart + dv.getUint32(20 + jl, true))
  return { json, bin }
}

function joinGlb(json: Record<string, unknown>, bin: Uint8Array) {
  return joinRaw(new TextEncoder().encode(JSON.stringify(json)), bin)
}

function joinRaw(jsonBytes: Uint8Array, bin: Uint8Array) {
  const pad = (n: number) => (4 - (n % 4)) % 4
  const jl = jsonBytes.byteLength + pad(jsonBytes.byteLength)
  const bl = bin.byteLength + pad(bin.byteLength)
  const out = new Uint8Array(12 + 8 + jl + 8 + bl)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, 0x46546c67, true)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, out.byteLength, true)
  dv.setUint32(12, jl, true)
  dv.setUint32(16, 0x4e4f534a, true)
  out.fill(0x20, 20, 20 + jl)
  out.set(jsonBytes, 20)
  dv.setUint32(20 + jl, bl, true)
  dv.setUint32(24 + jl, 0x004e4942, true)
  out.set(bin, 28 + jl)
  return out
}

