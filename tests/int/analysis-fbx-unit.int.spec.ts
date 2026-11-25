import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'

import { build } from 'esbuild'

import { afterAll, describe, expect, it } from 'vitest'

import type { FileDoc } from '@/analysis'
import { fbxAnalyzer } from '@/analysis/fbx'
import { EngineParseError } from '@/engine/errors'
import { FBX_LIMITS, scanFbx } from '@/engine/fbx'
import { closeWorkers } from '@/jobs/offload'

// A tiny byte builder, local to this spec, for exact-count tests. No real assets.

type P =
  | { t: 'L'; v: bigint }
  | { t: 'S'; v: string }
  | { t: 'I'; v: number }
  | { t: 'D'; v: number }
  | { t: 'd'; v: number[]; z?: boolean }
  | { t: 'i'; v: number[]; z?: boolean }
  | { t: 'l'; v: bigint[] }
interface N {
  name: string
  props?: P[]
  kids?: N[]
}
const L = (v: number | bigint): P => ({ t: 'L', v: BigInt(v) })
const S = (v: string): P => ({ t: 'S', v })
const n = (name: string, props: P[] = [], kids?: N[]): N => ({ name, props, kids })

function propBytes(p: P): number[] {
  const out: number[] = []
  const dv = new DataView(new ArrayBuffer(8))
  const u32 = (v: number) => {
    dv.setUint32(0, v, true)
    out.push(...new Uint8Array(dv.buffer, 0, 4))
  }
  out.push(p.t.charCodeAt(0))
  if (p.t === 'L') {
    dv.setBigInt64(0, p.v, true)
    out.push(...new Uint8Array(dv.buffer, 0, 8))
  } else if (p.t === 'I') {
    dv.setInt32(0, p.v, true)
    out.push(...new Uint8Array(dv.buffer, 0, 4))
  } else if (p.t === 'D') {
    dv.setFloat64(0, p.v, true)
    out.push(...new Uint8Array(dv.buffer, 0, 8))
  } else if (p.t === 'S') {
    const b = new TextEncoder().encode(p.v)
    u32(b.length)
    out.push(...b)
  } else {
    const raw = p.t === 'd' ? new Uint8Array(new Float64Array(p.v).buffer) : p.t === 'l' ? new Uint8Array(new BigInt64Array(p.v).buffer) : new Uint8Array(new Int32Array(p.v).buffer)
    const data = p.t !== 'l' && p.z ? new Uint8Array(deflateSync(raw)) : raw
    u32(p.v.length)
    u32(p.t !== 'l' && p.z ? 1 : 0)
    u32(data.length)
    out.push(...data)
  }
  return out
}

function nodeBytes(node: N, at: number, wide: boolean): number[] {
  const hdr = wide ? 25 : 13
  const props = (node.props ?? []).flatMap(propBytes)
  const name = [...new TextEncoder().encode(node.name)]
  let body: number[] = []
  if (node.kids?.length) {
    let cur = at + hdr + name.length + props.length
    for (const k of node.kids) {
      const b = nodeBytes(k, cur, wide)
      body = body.concat(b)
      cur += b.length
    }
    body = body.concat(new Array(hdr).fill(0)) // null record
  }
  const end = at + hdr + name.length + props.length + body.length
  const h: number[] = []
  const dv = new DataView(new ArrayBuffer(8))
  const num = (v: number) => {
    if (wide) {
      dv.setBigUint64(0, BigInt(v), true)
      h.push(...new Uint8Array(dv.buffer))
    } else {
      dv.setUint32(0, v, true)
      h.push(...new Uint8Array(dv.buffer, 0, 4))
    }
  }
  num(end)
  num(node.props?.length ?? 0)
  num(props.length)
  h.push(name.length)
  return [...h, ...name, ...props, ...body]
}

function fbx(nodes: N[], version = 7500): Uint8Array {
  const wide = version >= 7500
  const head = [...new TextEncoder().encode('Kaydara FBX Binary  \0'), 0x1a, 0x00]
  const v = new Uint8Array(4)
  new DataView(v.buffer).setUint32(0, version, true)
  let bytes = [...head, ...v]
  for (const node of nodes) bytes = bytes.concat(nodeBytes(node, bytes.length, wide))
  bytes = bytes.concat(new Array(wide ? 25 : 13).fill(0))
  return new Uint8Array(bytes.concat(new Array(16).fill(0xf0))) // footer junk after the top-level null record is ignored
}

const mesh = (id: number, positions: number[], polys: number[], z = false, sub = 'Mesh'): N =>
  n('Geometry', [L(id), S('g\0\x01Geometry'), S(sub)], [n('Vertices', [{ t: 'd', v: positions, z }]), n('PolygonVertexIndex', [{ t: 'i', v: polys, z }])])
const objects = (...kids: N[]) => n('Objects', [], kids)
const conn = (child: number, parent: number) => n('C', [S('OO'), L(child), L(parent)])
const connections = (...kids: N[]) => n('Connections', [], kids)
const stack = (id: number, name: string) => n('AnimationStack', [L(id), S(`${name}\0\x01AnimStack`), S('')])
const layer = (id: number) => n('AnimationLayer', [L(id), S('l\0\x01AnimLayer'), S('')])
const curveNode = (id: number) => n('AnimationCurveNode', [L(id), S('T\0\x01AnimCurveNode'), S('')])
const curve = (id: number, keys: number) =>
  n('AnimationCurve', [L(id), S('c\0\x01AnimCurve'), S('')], [n('KeyTime', [{ t: 'l', v: new Array(keys).fill(0n).map((_, i) => BigInt(i) * 46186158000n) }])])
const curveConn = (c: number, node: number) => n('C', [S('OP'), L(c), L(node), S('d|X')])

const TRI = mesh(1, [0, 0, 0, 1, 0, 0, 0, 2, 0], [0, 1, -3])

/** Offset of the u32 length field of the first compressed (encoding 1) array of the given type. */
function arrayLengthOffset(b: Uint8Array, type: string): number {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  for (let i = 27; i < b.length - 13; i++) {
    if (b[i] === type.charCodeAt(0) && dv.getUint32(i + 5, true) === 1) return i + 1
  }
  throw new Error('array header not found')
}

describe('scanFbx: counts', () => {
  it.each([7400, 7500, 7700])('a triangle (header version %i)', (v) => {
    const s = scanFbx(fbx([objects(TRI)], v))
    expect(s).toMatchObject({ version: v, geometries: 1, vertices: 3, triangles: 1, bounds: { min: [0, 0, 0], max: [1, 2, 0] }, bones: 0, boneMethod: 'none' })
  })

  it('quad = 2, pentagon = 3, a mix = 6; compressed gives the same as raw', () => {
    const pos = new Array(15).fill(0).map((_, i) => i)
    for (const z of [false, true]) {
      expect(scanFbx(fbx([objects(mesh(1, pos.slice(0, 12), [0, 1, 2, -4], z))])).triangles).toBe(2)
      expect(scanFbx(fbx([objects(mesh(1, pos, [0, 1, 2, 3, -5], z))])).triangles).toBe(3)
      expect(scanFbx(fbx([objects(mesh(1, pos, [0, 1, -3, 0, 1, 2, -4, 0, 1, 2, 3, -5], z))])).triangles).toBe(6)
    }
  })

  it('degenerate polygons (1 or 2 vertices) and an unterminated tail add nothing', () => {
    expect(scanFbx(fbx([objects(mesh(1, [0, 0, 0, 1, 1, 1, 2, 2, 2], [-1, 0, -2, 0, 1, 2]))])).triangles).toBe(0)
  })

  it('triangles are topological: a polygon of k vertices gives k-2, even with a repeated index or a twisted quad', () => {
    const pos = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 2, 2, 2]
    expect(scanFbx(fbx([objects(mesh(1, pos, [0, 1, 0, -3]))])).triangles).toBe(2) // repeated index 0
    expect(scanFbx(fbx([objects(mesh(1, pos, [0, 1, 3, 2, -1]))])).triangles).toBe(3)
    const bowTie = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0] // 0,1,3,2 in order self-intersects when projected
    expect(scanFbx(fbx([objects(mesh(1, bowTie, [0, 1, 3, -3]))])).triangles).toBe(2)
  })

  it('two meshes: counts add, bounds union', () => {
    const s = scanFbx(fbx([objects(mesh(1, [0, 0, 0, 1, 1, 1, 2, 0, 0], [0, 1, -3]), mesh(2, [-5, 0, 0, 0, 3, 0, 0, 0, -7], [0, 1, -3]))]))
    expect(s).toMatchObject({ geometries: 2, vertices: 6, triangles: 2, bounds: { min: [-5, 0, -7], max: [2, 3, 1] } })
  })

  it('blend-shape "Shape" geometries do not count as meshes, vertices or bounds', () => {
    const s = scanFbx(fbx([objects(TRI, mesh(9, [100, 100, 100, 200, 200, 200, 300, 300, 300], [0, 1, -3], false, 'Shape'))]))
    expect(s).toMatchObject({ geometries: 1, vertices: 3, triangles: 1, bounds: { max: [1, 2, 0] } })
  })

  it('NaN and Infinity vertices never reach the bounds', () => {
    const s = scanFbx(fbx([objects(mesh(1, [NaN, 0, 0, Infinity, 5, 5, -1, -2, -3], [0, 1, -3]))]))
    expect(s.bounds).toEqual({ min: [-1, -2, -3], max: [-1, 5, 5] })
  })

  it('materials, textures, videos, animation stacks with names, blend shape channels, skins', () => {
    const s = scanFbx(
      fbx([
        objects(
          TRI,
          n('Material', [L(10), S('m\0\x01Material'), S('')]),
          n('Material', [L(11), S('m2\0\x01Material'), S('')]),
          n('Texture', [L(12), S('t\0\x01Texture'), S('')]),
          n('Video', [L(13), S('v\0\x01Video'), S('Clip')]),
          stack(14, 'Walk'),
          stack(15, 'Run'),
          n('Deformer', [L(16), S('d\0\x01Deformer'), S('BlendShape')]),
          n('Deformer', [L(17), S('c1\0\x01SubDeformer'), S('BlendShapeChannel')]),
          n('Deformer', [L(18), S('c2\0\x01SubDeformer'), S('BlendShapeChannel')]),
          n('Deformer', [L(19), S('skin\0\x01Deformer'), S('Skin')]),
        ),
      ]),
    )
    expect(s).toMatchObject({ materials: 2, textures: 1, videos: 1, animationStacks: 2, animations: 0, animationNames: [], blendShapeChannels: 2, skins: 1 })
  })

  it('skinned mesh: 3 clusters link 3 distinct bones; a shared bone counts once', () => {
    const limb = (id: number) => n('Model', [L(id), S('b\0\x01Model'), S('LimbNode')])
    const cluster = (id: number) => n('Deformer', [L(id), S('c\0\x01SubDeformer'), S('Cluster')])
    const s = scanFbx(
      fbx([
        objects(TRI, limb(20), limb(21), limb(22), limb(23), n('Deformer', [L(30), S('s\0\x01Deformer'), S('Skin')]), cluster(40), cluster(41), cluster(42)),
        connections(conn(20, 40), conn(21, 41), conn(22, 42), conn(20, 41), conn(40, 30), conn(1, 99)),
      ]),
    )
    expect(s).toMatchObject({ skins: 1, clusters: 3, clusterBones: 3, bones: 3, boneMethod: 'skin-clusters', limbNodes: 4, models: 4 })
  })

  it('no skin: bones fall back to the LimbNode count', () => {
    const limb = (id: number) => n('Model', [L(id), S('b\0\x01Model'), S('LimbNode')])
    const s = scanFbx(fbx([objects(TRI, limb(20), limb(21))]))
    expect(s).toMatchObject({ skins: 0, bones: 2, boneMethod: 'limb-nodes' })
  })

  it('connections that come before Objects still link bones', () => {
    const limb = n('Model', [L(20), S('b\0\x01Model'), S('LimbNode')])
    const cl = n('Deformer', [L(40), S('c\0\x01SubDeformer'), S('Cluster')])
    expect(scanFbx(fbx([connections(conn(20, 40)), objects(TRI, limb, cl)]))).toMatchObject({ clusterBones: 1, boneMethod: 'skin-clusters' })
  })

  it('unit scale and up axis from GlobalSettings', () => {
    const p = (name: string, type: string, v: P) => n('P', [S(name), S(type), S(''), S(''), v])
    const s = scanFbx(fbx([n('GlobalSettings', [], [n('Properties70', [], [p('UpAxis', 'int', { t: 'I', v: 2 }), p('UnitScaleFactor', 'double', { t: 'D', v: 100 })])]), objects(TRI)]))
    expect(s).toMatchObject({ upAxis: 2, unitScaleCm: 100 })
  })

  it('an axis with no finite value gives null bounds, never Infinity', () => {
    const s = scanFbx(fbx([objects(mesh(1, [0, NaN, 0, 1, NaN, 2, 3, NaN, 4], [0, 1, -3]))]))
    expect(s).toMatchObject({ vertices: 3, triangles: 1, bounds: null })
    expect(JSON.parse(JSON.stringify(s.bounds))).toBeNull()
    // an infinite-only axis too, and another mesh can supply the missing axis
    expect(scanFbx(fbx([objects(mesh(1, [0, Infinity, 0, 1, -Infinity, 2], [0, 1, -2]))])).bounds).toBeNull()
    const two = fbx([objects(mesh(1, [0, NaN, 0, 1, NaN, 2], [0, 1, -2]), mesh(2, [0, 5, 0], [-1]))])
    expect(scanFbx(two).bounds).toEqual({ min: [0, 5, 0], max: [1, 5, 2] })
  })

  it.each([7400, 7500])('a file cut exactly after a top-level record is truncated, not complete (version %i)', (version) => {
    const nodes = [objects(TRI), connections(conn(1, 2))]
    const whole = fbx(nodes, version)
    const sentinel = version >= 7500 ? 25 : 13
    const junk = 16 // this builder's footer stand-in
    const endOfNodes = whole.length - junk - sentinel
    const endOfFirst = fbx([nodes[0]], version).length - junk - sentinel
    for (const cut of [endOfFirst, endOfNodes, endOfNodes + sentinel - 1]) {
      expect(() => scanFbx(whole.subarray(0, cut)), `cut at ${cut}`).toThrow(expect.objectContaining({ name: 'EngineParseError', reason: expect.stringContaining('top-level end record is missing') }))
    }
    // with the end record present, the footer is optional
    expect(scanFbx(whole.subarray(0, endOfNodes + sentinel)).triangles).toBe(1)
  })

  it('an empty scene scans to zeros', () => {
    expect(scanFbx(fbx([]))).toMatchObject({ geometries: 0, triangles: 0, bounds: null, unitScaleCm: null })
  })
})

describe('scanFbx: animation needs real keys (Stack <- Layer <- CurveNode <- Curve with KeyTime)', () => {
  const full = (keys: number) => [objects(TRI, stack(14, 'Take'), layer(50), curveNode(51), curve(52, keys)), connections(conn(50, 14), conn(51, 50), curveConn(52, 51))]

  it('(a) a stack with no layers is not animation', () => {
    expect(scanFbx(fbx([objects(TRI, stack(14, 'Take'))]))).toMatchObject({ animationStacks: 1, animations: 0, animationNames: [] })
  })
  it('(b) a layer and curve node with no curves is not animation', () => {
    const s = scanFbx(fbx([objects(TRI, stack(14, 'Take'), layer(50), curveNode(51)), connections(conn(50, 14), conn(51, 50))]))
    expect(s).toMatchObject({ animationStacks: 1, animations: 0 })
  })
  it('(c) a curve with KeyTime length 0 is not animation', () => {
    expect(scanFbx(fbx(full(0)))).toMatchObject({ animationStacks: 1, animations: 0 })
  })
  it('(d) a curve with 2 keys is animation, with the connections after or before Objects', () => {
    expect(scanFbx(fbx(full(2)))).toMatchObject({ animationStacks: 1, animations: 1, animationNames: ['Take'] })
    const [obj, con] = full(2)
    expect(scanFbx(fbx([con, obj]))).toMatchObject({ animations: 1, animationNames: ['Take'] })
  })
  it('counts only the stacks that reach keys, and names only those', () => {
    const s = scanFbx(fbx([objects(TRI, stack(14, 'Walk'), stack(15, 'Empty'), layer(50), curveNode(51), curve(52, 3)), connections(conn(50, 14), conn(51, 50), curveConn(52, 51))]))
    expect(s).toMatchObject({ animationStacks: 2, animations: 1, animationNames: ['Walk'] })
  })
  it('a broken chain (curve connected to the wrong parent) is not animation', () => {
    const s = scanFbx(fbx([objects(TRI, stack(14, 'Take'), layer(50), curveNode(51), curve(52, 2)), connections(conn(50, 14), conn(51, 50), curveConn(52, 99))]))
    expect(s.animations).toBe(0)
  })
  it('the analyzer tags animated only with keys', async () => {
    const doc = { id: 1, ext: 'fbx' } as unknown as FileDoc
    const run = (b: Uint8Array) =>
      fbxAnalyzer.analyze({
        file: doc,
        access: {
          async readBytes() {
            return b
          },
        } as never,
      })
    expect((await run(fbx(full(0)))).tags).not.toContain('animated')
    expect((await run(fbx(full(2)))).tags).toContain('animated')
  })
})

describe('scanFbx: review fixes', () => {
  it('a leaf Mesh geometry followed by a Shape: the Shape vertices do not count', () => {
    const leaf = n('Geometry', [L(1), S('g\0\x01Geometry'), S('Mesh')]) // no children
    const shape = mesh(9, [50, 50, 50, 60, 60, 60, 70, 70, 70], [0, 1, -3], false, 'Shape')
    const s = scanFbx(fbx([objects(leaf, shape)]))
    expect(s).toMatchObject({ geometries: 1, vertices: 0, triangles: 0, bounds: null })
  })

  it('a non-geometry object after a Mesh geometry does not inherit mesh state', () => {
    const s = scanFbx(fbx([objects(TRI, n('Model', [L(5), S('m'), S('Mesh')], [n('Vertices', [{ t: 'd', v: [9, 9, 9] }])]))]))
    expect(s).toMatchObject({ vertices: 3, bounds: { max: [1, 2, 0] } })
  })

  it('unit scale must be > 0 and up axis 0..2, otherwise null', () => {
    const p = (name: string, v: P) => n('P', [S(name), S('x'), S(''), S(''), v])
    const gs = (...ps: N[]) => fbx([n('GlobalSettings', [], [n('Properties70', [], ps)]), objects(TRI)])
    expect(scanFbx(gs(p('UnitScaleFactor', { t: 'D', v: 0 }), p('UpAxis', { t: 'I', v: 7 })))).toMatchObject({ unitScaleCm: null, upAxis: null })
    expect(scanFbx(gs(p('UnitScaleFactor', { t: 'D', v: -2 }), p('UpAxis', { t: 'I', v: -1 })))).toMatchObject({ unitScaleCm: null, upAxis: null })
    expect(scanFbx(gs(p('UnitScaleFactor', { t: 'D', v: 2.54 }), p('UpAxis', { t: 'I', v: 0 })))).toMatchObject({ unitScaleCm: 2.54, upAxis: 0 })
  })

  it('versions below 7000 are refused', () => {
    expect(() => scanFbx(fbx([objects(TRI)], 6100))).toThrow(expect.objectContaining({ name: 'EngineParseError', reason: 'fbx version below 7000 unsupported' }))
  })

  it('ASCII after a UTF-8 BOM or leading whitespace is still recognised as ASCII', () => {
    const enc = (t: string, bom = false) => new Uint8Array([...(bom ? [0xef, 0xbb, 0xbf] : []), ...new TextEncoder().encode(t)])
    for (const b of [enc('; FBX 7.3.0 project file', true), enc('\r\n  ; FBX 7.3.0'), enc('; FBX 7.3.0', true)]) {
      expect(() => scanFbx(b)).toThrow(expect.objectContaining({ reason: 'ascii fbx unsupported' }))
    }
  })

  it('too many connections throws instead of undercounting bones', () => {
    const limb = (id: number) => n('Model', [L(id), S('b\0\x01Model'), S('LimbNode')])
    const cl = n('Deformer', [L(40), S('c\0\x01SubDeformer'), S('Cluster')])
    const bytes = fbx([objects(TRI, limb(20), limb(21), cl), connections(conn(20, 40), conn(21, 40), conn(1, 99))])
    expect(() => scanFbx(bytes, { maxConnections: 2 })).toThrow(expect.objectContaining({ name: 'EngineParseError', reason: 'too many connections' }))
    expect(scanFbx(bytes, { maxConnections: 3 }).clusterBones).toBe(2)
  })
})

describe('scanFbx: malformed input throws EngineParseError only', () => {
  const good = () => fbx([objects(TRI, mesh(2, new Array(30).fill(1), [0, 1, 2, -4], true))])
  const err = (b: Uint8Array, o?: Parameters<typeof scanFbx>[1]) => {
    try {
      scanFbx(b, o)
    } catch (e) {
      return e
    }
    return null
  }

  it('ascii, bad magic, too short, unsupported version', () => {
    expect(err(new TextEncoder().encode('; FBX 7.4.0 project file\n'))).toMatchObject({ format: 'fbx', reason: 'ascii fbx unsupported' })
    expect(err(new Uint8Array(100))).toMatchObject({ format: 'fbx', reason: 'bad magic' })
    expect(err(new Uint8Array(3))).toBeInstanceOf(EngineParseError)
    expect(err(fbx([], 12345))).toMatchObject({ reason: expect.stringContaining('unsupported FBX version') })
  })

  it('every truncation point throws EngineParseError', () => {
    const g = good()
    let threw = 0
    for (let i = 0; i < g.length - 16; i += 3) {
      const e = err(g.subarray(0, i))
      if (e) {
        expect(e).toBeInstanceOf(EngineParseError)
        threw++
      }
    }
    expect(threw).toBeGreaterThan(g.length / 6)
  })

  it('a zip bomb (tiny compressed data declaring a huge length) is refused before inflating', () => {
    const bomb = fbx([objects(n('Geometry', [L(1), S('g'), S('Mesh')], [n('Vertices', [{ t: 'd', v: [0, 0, 0], z: true }])]))])
    new DataView(bomb.buffer).setUint32(arrayLengthOffset(bomb, 'd'), 20_000_000, true) // 160 MB declared, ~20 bytes held
    const t0 = Date.now()
    expect(err(bomb)).toMatchObject({ format: 'fbx', reason: expect.stringContaining('implausible') })
    expect(Date.now() - t0).toBeLessThan(2000)
  })

  it('per-array and total inflated caps', () => {
    expect(err(good(), { maxInflatedBytesPerArray: 8 })).toMatchObject({ reason: expect.stringContaining('per-array') })
    expect(err(good(), { maxTotalInflatedBytes: 8 })).toMatchObject({ reason: expect.stringContaining('total inflated') })
  })

  it('a declared length that does not match the inflated data', () => {
    const b = fbx([objects(n('Geometry', [L(1), S('g'), S('Mesh')], [n('Vertices', [{ t: 'd', v: [0, 0, 0, 1, 1, 1], z: true }])]))])
    new DataView(b.buffer).setUint32(arrayLengthOffset(b, 'd'), 3, true) // claims 3 doubles, holds 6
    expect(err(b)).toBeInstanceOf(EngineParseError)
  })

  it('deep nesting beyond the depth cap', () => {
    let node: N = n('Leaf')
    for (let i = 0; i < FBX_LIMITS.depth + 5; i++) node = n('X', [], [node])
    expect(err(fbx([node]))).toMatchObject({ reason: expect.stringContaining('nested too deeply') })
  })

  it('bad end offsets', () => {
    const bad = good()
    new DataView(bad.buffer).setUint32(27, 0xffffff, true) // first node's end offset
    expect(err(bad)).toBeInstanceOf(EngineParseError)
  })

  it('random byte flips: always a result or an EngineParseError, quickly', () => {
    const g = good()
    let seed = 987
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32
    const t0 = Date.now()
    for (let i = 0; i < 1500; i++) {
      const m = g.slice()
      for (let k = 0; k < 1 + Math.floor(rnd() * 4); k++) m[Math.floor(rnd() * m.length)] = Math.floor(rnd() * 256)
      const e = err(m)
      if (e) expect(e).toBeInstanceOf(EngineParseError)
    }
    expect(Date.now() - t0).toBeLessThan(10_000)
  })
})

describe('fbxAnalyzer', () => {
  const doc = (ext: string) => ({ id: 1, ext }) as unknown as FileDoc
  const access = (bytes: Uint8Array) =>
    ({
      async readBytes() {
        return bytes
      },
    }) as never

  it('accepts only fbx, in any case', () => {
    expect(fbxAnalyzer.accepts(doc('fbx'))).toBe(true)
    expect(fbxAnalyzer.accepts(doc('FBX'))).toBe(true)
    expect(fbxAnalyzer.accepts(doc('glb'))).toBe(false)
  })

  it('tags and metadata for a skinned, animated, textured, morphed mesh', async () => {
    const limb = (id: number) => n('Model', [L(id), S('b\0\x01Model'), S('LimbNode')])
    const bytes = fbx([
      objects(
        TRI,
        limb(20),
        n('Deformer', [L(30), S('s\0\x01Deformer'), S('Skin')]),
        n('Deformer', [L(40), S('c\0\x01SubDeformer'), S('Cluster')]),
        n('Deformer', [L(41), S('bs\0\x01SubDeformer'), S('BlendShapeChannel')]),
        n('Texture', [L(12), S('t\0\x01Texture'), S('')]),
        n('Material', [L(10), S('m\0\x01Material'), S('')]),
        stack(14, 'Idle'),
        layer(50),
        curveNode(51),
        curve(52, 2),
      ),
      connections(conn(20, 40), conn(50, 14), conn(51, 50), curveConn(52, 51)),
    ])
    const r = await fbxAnalyzer.analyze({ file: doc('fbx'), access: access(bytes) })
    expect(r.tags).toEqual(['fbx', 'animated', 'skinned', 'morph-targets', 'textured'])
    expect(r.metadata).toEqual({
      fbxVersion: 7500,
      animations: 1,
      animationNames: ['Idle'],
      skins: 1,
      bones: 1,
      boneMethod: 'skin-clusters',
      morphTargets: 1,
      materials: 1,
      textures: 1,
      meshes: 1,
      vertices: 3,
      triangles: 1,
      bounds: { min: [0, 0, 0], max: [1, 2, 0] },
      unitScaleCm: null,
      upAxis: null,
      parser: 'gamegrid-fbx-scan',
    })
    expect(r.thumbnail).toBeUndefined()
  })

  it('high-poly above 100,000 triangles only', async () => {
    const make = (tris: number) => {
      const idx: number[] = []
      for (let i = 0; i < tris; i++) idx.push(0, 1, -3)
      return fbx([objects(mesh(1, [0, 0, 0, 1, 0, 0, 0, 1, 0], idx, true))])
    }
    expect((await fbxAnalyzer.analyze({ file: doc('fbx'), access: access(make(100_000)) })).tags).not.toContain('high-poly')
    expect((await fbxAnalyzer.analyze({ file: doc('fbx'), access: access(make(100_001)) })).tags).toContain('high-poly')
  })

  it('ascii and garbage reject with EngineParseError; abort is honoured', async () => {
    await expect(fbxAnalyzer.analyze({ file: doc('fbx'), access: access(new TextEncoder().encode('; FBX 7.3.0\n')) })).rejects.toBeInstanceOf(EngineParseError)
    await expect(fbxAnalyzer.analyze({ file: doc('fbx'), access: access(new Uint8Array(50)) })).rejects.toBeInstanceOf(EngineParseError)
    const ac = new AbortController()
    ac.abort()
    await expect(fbxAnalyzer.analyze({ file: doc('fbx'), access: access(fbx([objects(TRI)])), signal: ac.signal })).rejects.toThrow(/aborted/)
  })
})

describe('fbxAnalyzer on a worker thread (GG_WORKER_DIR)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-fbx-worker-'))
  const prev = process.env.GG_WORKER_DIR
  afterAll(async () => {
    await closeWorkers()
    if (prev === undefined) delete process.env.GG_WORKER_DIR
    else process.env.GG_WORKER_DIR = prev
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('gives the same result as in-thread, and parse errors keep the EngineParseError name', async () => {
    await build({
      entryPoints: [path.join(process.cwd(), 'src/jobs/workers/fbxScan.worker.ts')],
      outfile: path.join(dir, 'fbxScan.worker.cjs'),
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent',
    })
    const doc = { id: 1, ext: 'fbx' } as unknown as FileDoc
    const access = (b: Uint8Array) => ({ async readBytes() { return b.slice() } }) as never
    const good = fbx([objects(TRI, mesh(2, [1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, -3]))])
    const inThread = await fbxAnalyzer.analyze({ file: doc, access: access(good) })
    process.env.GG_WORKER_DIR = dir
    const viaWorker = await fbxAnalyzer.analyze({ file: doc, access: access(good) })
    expect(viaWorker).toEqual(inThread)
    // name, not instanceof: the error was rebuilt on this side of the worker boundary
    const bad = await fbxAnalyzer.analyze({ file: doc, access: access(new TextEncoder().encode('; FBX 7.3.0\n')) }).catch((e: Error) => e)
    expect(bad).toBeInstanceOf(Error)
    expect((bad as Error).name).toBe('EngineParseError')
    expect((bad as Error).message).toMatch(/ascii fbx unsupported/)
  }, 30_000)
})

describe('regression: object ids crafted to collide in V8 hashing', () => {
  // Inverts the 64-bit integer mix V8 applies to BigInt keys, so that every id lands in one bucket.
  const M = (1n << 64n) - 1n
  const inverse = (a: bigint) => {
    let x = 1n
    for (let i = 0; i < 7; i++) x = (x * (2n - a * x)) & M
    return x
  }
  const unshift = (y: bigint, k: bigint) => {
    let x = y
    for (let i = 0n; i < 64n / k + 1n; i++) x = y ^ (x >> k)
    return x
  }
  const colliding = (i: number) => {
    let h = (BigInt(i + 1) << 30n) | 12345n
    h = unshift(h, 22n)
    h = (h * inverse(65n)) & M
    h = unshift(h, 11n)
    h = (h * inverse(21n)) & M
    h = unshift(h, 31n)
    return BigInt.asIntN(64, ((h + 1n) * inverse((1n << 18n) - 1n)) & M)
  }

  it('40,000 colliding ids scan in well under a second', () => {
    const models = Array.from({ length: 40_000 }, (_, i) => n('Model', [L(colliding(i))]))
    const bytes = fbxLarge(models, 7400)
    const t0 = Date.now()
    expect(scanFbx(bytes).models).toBe(40_000)
    expect(Date.now() - t0).toBeLessThan(1000) // 4.7 s with BigInt keys
  })
})

/** Like fbx([n('Objects', [], kids)]) without the array spreads that overflow on tens of thousands of nodes. */
function fbxLarge(kids: N[], version: number): Uint8Array {
  const wide = version >= 7500
  const hdr = wide ? 25 : 13
  const start = 27
  const name = new TextEncoder().encode('Objects')
  let at = start + hdr + name.length
  const encoded: number[][] = []
  for (const k of kids) {
    const b = nodeBytes(k, at, wide)
    encoded.push(b)
    at += b.length
  }
  const end = at + hdr
  const out = new Uint8Array(end + hdr)
  out.set(fbx([], version).subarray(0, start))
  const dv = new DataView(out.buffer)
  if (wide) dv.setBigUint64(start, BigInt(end), true)
  else dv.setUint32(start, end, true)
  out[start + hdr - 1] = name.length
  out.set(name, start + hdr)
  let p = start + hdr + name.length
  for (const b of encoded) {
    out.set(b, p)
    p += b.length
  }
  return out
}
