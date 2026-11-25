/**
 * Byte builder for FBX test files (docs/contracts/fbx-support.md §4).
 *
 * Written from the public notes on the binary FBX layout, NOT from the scanner's code, so a
 * misreading cannot be shared between reader and fixtures:
 *
 *   header  "Kaydara FBX Binary  \0" (21 bytes), 0x1A 0x00, uint32 version      = 27 bytes
 *   node    EndOffset, NumProperties, PropertyListLen (uint32 each below 7500, uint64 from 7500),
 *           NameLen (uint8), Name, property list, nested nodes, then a NULL record
 *           (all zeros, 13 bytes / 25 bytes) when the node has children. EndOffset is the
 *           absolute file offset just past the whole node.
 *   props   type code, then: Y int16, C bool(1), I int32, F float32, D float64, L int64,
 *           S/R uint32 length + bytes, and arrays f/d/i/l/b: uint32 element count,
 *           uint32 encoding (0 raw, 1 zlib), uint32 byte length of the stored data, data.
 *   file    header, top-level nodes, one NULL record, a footer.
 *
 * Objects follow the usual 7.x scene layout: Objects{Geometry, Model, Material, Texture, Video,
 * AnimationStack, AnimationLayer, Deformer}, Connections{C: "OO", child id, parent id} and
 * GlobalSettings/Properties70 for UpAxis and UnitScaleFactor. Object names are stored as
 * "Name\0\x01Class". Guesses are marked GUESS.
 */
import zlib from 'zlib'

// ------------------------------------------------------------------ property + node model

export type Prop =
  | { t: 'Y'; v: number }
  | { t: 'C'; v: boolean }
  | { t: 'I'; v: number }
  | { t: 'F'; v: number }
  | { t: 'D'; v: number }
  | { t: 'L'; v: number | bigint }
  | { t: 'S'; v: string }
  | { t: 'R'; v: Uint8Array }
  | {
      t: 'f' | 'd' | 'i' | 'l' | 'b'
      v: number[]
      /** Store zlib-compressed (encoding 1). */
      zlib?: boolean
      /** Malformed on purpose: the encoding field written into the header (overrides zlib). */
      encoding?: number
      /** Malformed on purpose: the element count written into the header instead of v.length. */
      declaredCount?: number
      /** Malformed on purpose: store exactly these bytes as the array data. */
      rawData?: Uint8Array
      /** Malformed on purpose: the "byte length" field, when it should differ from the data. */
      declaredByteLength?: number
    }

export interface FbxNode {
  name: string
  props?: Prop[]
  children?: FbxNode[]
}

export interface BuildOptions {
  /** 7400 uses 32-bit record headers, 7500 and up 64-bit ones. */
  version: number
  /** Append the usual footer (default true). */
  footer?: boolean
}

const MAGIC = Buffer.concat([Buffer.from('Kaydara FBX Binary  ', 'latin1'), Buffer.from([0x00, 0x1a, 0x00])])

class Out {
  private chunks: Buffer[] = []
  size = 0
  push(b: Buffer) { this.chunks.push(b); this.size += b.length }
  done() { return Buffer.concat(this.chunks) }
}

const ELEM: Record<string, number> = { f: 4, d: 8, i: 4, l: 8, b: 1 }

function encodeArray(p: Extract<Prop, { t: 'f' | 'd' | 'i' | 'l' | 'b' }>): Buffer {
  const size = ELEM[p.t]!
  let raw: Buffer
  if (p.rawData) raw = Buffer.from(p.rawData)
  else {
    raw = Buffer.alloc(p.v.length * size)
    p.v.forEach((x, i) => {
      if (p.t === 'f') raw.writeFloatLE(x, i * 4)
      else if (p.t === 'd') raw.writeDoubleLE(x, i * 8)
      else if (p.t === 'i') raw.writeInt32LE(x, i * 4)
      else if (p.t === 'l') raw.writeBigInt64LE(BigInt(x), i * 8)
      else raw.writeUInt8(x ? 1 : 0, i)
    })
  }
  const stored = p.zlib && !p.rawData ? zlib.deflateSync(raw) : raw
  const head = Buffer.alloc(13)
  head.write(p.t, 0, 'latin1')
  head.writeUInt32LE(p.declaredCount ?? p.v.length, 1)
  head.writeUInt32LE(p.encoding ?? (p.zlib ? 1 : 0), 5)
  head.writeUInt32LE(p.declaredByteLength ?? stored.length, 9)
  return Buffer.concat([head, stored])
}

function encodeProp(p: Prop): Buffer {
  switch (p.t) {
    case 'Y': { const b = Buffer.alloc(3); b.write('Y', 0); b.writeInt16LE(p.v, 1); return b }
    case 'C': { const b = Buffer.alloc(2); b.write('C', 0); b.writeUInt8(p.v ? 1 : 0, 1); return b }
    case 'I': { const b = Buffer.alloc(5); b.write('I', 0); b.writeInt32LE(p.v, 1); return b }
    case 'F': { const b = Buffer.alloc(5); b.write('F', 0); b.writeFloatLE(p.v, 1); return b }
    case 'D': { const b = Buffer.alloc(9); b.write('D', 0); b.writeDoubleLE(p.v, 1); return b }
    case 'L': { const b = Buffer.alloc(9); b.write('L', 0); b.writeBigInt64LE(BigInt(p.v), 1); return b }
    case 'S': {
      const s = Buffer.from(p.v, 'utf8')
      const b = Buffer.alloc(5); b.write('S', 0); b.writeUInt32LE(s.length, 1)
      return Buffer.concat([b, s])
    }
    case 'R': {
      const b = Buffer.alloc(5); b.write('R', 0); b.writeUInt32LE(p.v.length, 1)
      return Buffer.concat([b, Buffer.from(p.v)])
    }
    default:
      return encodeArray(p)
  }
}

/** Encodes one node record that starts at absolute offset `start`. */
function encodeNode(n: FbxNode, start: number, wide: boolean): Buffer {
  const name = Buffer.from(n.name, 'latin1')
  const props = Buffer.concat((n.props ?? []).map(encodeProp))
  const headSize = (wide ? 24 : 12) + 1
  const bodyStart = start + headSize + name.length + props.length
  const kids: Buffer[] = []
  let at = bodyStart
  for (const c of n.children ?? []) {
    const b = encodeNode(c, at, wide)
    kids.push(b)
    at += b.length
  }
  if ((n.children ?? []).length > 0) {
    const nullRec = Buffer.alloc(headSize) // all zeros, name length 0
    kids.push(nullRec)
    at += nullRec.length
  }
  const head = Buffer.alloc(headSize)
  if (wide) {
    head.writeBigUInt64LE(BigInt(at), 0)
    head.writeBigUInt64LE(BigInt((n.props ?? []).length), 8)
    head.writeBigUInt64LE(BigInt(props.length), 16)
    head.writeUInt8(name.length, 24)
  } else {
    head.writeUInt32LE(at, 0)
    head.writeUInt32LE((n.props ?? []).length, 4)
    head.writeUInt32LE(props.length, 8)
    head.writeUInt8(name.length, 12)
  }
  return Buffer.concat([head, name, props, ...kids])
}

/** Builds a whole binary FBX file from top-level nodes. */
export function buildFbx(nodes: FbxNode[], o: BuildOptions): Uint8Array {
  const wide = o.version >= 7500
  const out = new Out()
  const header = Buffer.concat([MAGIC, Buffer.alloc(4)])
  header.writeUInt32LE(o.version, MAGIC.length)
  out.push(header)
  for (const n of nodes) out.push(encodeNode(n, out.size, wide))
  out.push(Buffer.alloc(wide ? 25 : 13)) // top-level NULL record
  if (o.footer !== false) {
    // 16-byte footer id, padding to a 16-byte boundary, 4 zero bytes, the version, 120 zeros, 16-byte tail.
    out.push(Buffer.from([0xfa, 0xbc, 0xab, 0x09, 0xd0, 0xc8, 0xd4, 0x66, 0xb1, 0x76, 0xfb, 0x83, 0x1c, 0xf7, 0x26, 0x7e]))
    out.push(Buffer.alloc((16 - (out.size % 16)) % 16))
    const v = Buffer.alloc(4)
    v.writeUInt32LE(o.version)
    out.push(Buffer.alloc(4))
    out.push(v)
    out.push(Buffer.alloc(120))
    out.push(Buffer.from([0xf8, 0x5a, 0x8c, 0x6a, 0xde, 0xf5, 0xd9, 0x7e, 0xec, 0xe9, 0x0c, 0xe3, 0x75, 0x8f, 0x29, 0x0b]))
  }
  return new Uint8Array(out.done())
}

/** An ASCII FBX (starts with "; FBX"), which the analyzer must refuse as unsupported. */
export function buildAsciiFbx(): Uint8Array {
  return new TextEncoder().encode(`; FBX 7.4.0 project file
; Copyright (C) 1997-2015 Autodesk Inc. and/or its licensors.
; ----------------------------------------------------

FBXHeaderExtension:  {
\tFBXHeaderVersion: 1003
\tFBXVersion: 7400
}
Objects:  {
\tGeometry: 1000, "Geometry::tri", "Mesh" {
\t\tVertices: *9 {
\t\t\ta: 0,0,0,1,0,0,0,1,0
\t\t}
\t\tPolygonVertexIndex: *3 {
\t\t\ta: 0,1,-3
\t\t}
\t}
}
`)
}

// ------------------------------------------------------------------ scene builder

export interface MeshSpec {
  /** Flat x,y,z list. */
  vertices: number[]
  /** FBX polygon indices: the last index of each polygon is stored as -(index + 1). */
  indices: number[]
}

export interface SceneOptions {
  version: number
  meshes?: MeshSpec[]
  /** Skin deformer with this many clusters, each linked to its own LimbNode bone model. */
  skinClusters?: number
  blendShapeChannels?: number
  /** Stacks that reach a curve with keys (Stack <- Layer <- CurveNode <- Curve), so they count as animation. */
  animationStacks?: string[]
  /** Bare stacks (a layer, no curves): the default take some exporters write. They must not count. */
  emptyStacks?: string[]
  textures?: number
  materials?: number
  /** Extra LimbNode models with no cluster (skeleton without skin). */
  looseLimbNodes?: number
  /** GlobalSettings. Omitted when undefined. */
  unitScaleFactor?: number
  upAxis?: number
  compress?: boolean
  footer?: boolean
  /** First object id (default 1000). Use 2n**53n - 2n to straddle the 2^53 precision limit. */
  idBase?: bigint
  /** Extra characters on the first geometry's name, to shift array data to every byte alignment. */
  geometryNamePad?: number
  /** Shapes (Geometry, subtype Shape) hanging off each blend shape channel. */
  shapesPerChannel?: number
}

const S = (v: string): Prop => ({ t: 'S', v })
const L = (v: number | bigint): Prop => ({ t: 'L', v })
const named = (name: string, cls: string) => S(`${name}\u0000\u0001${cls}`)

export const TRIANGLE: MeshSpec = { vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, -3] }
export const QUAD: MeshSpec = { vertices: [-1, 0, -2, 1, 0, -2, 1, 3, 2, -1, 3, 2], indices: [0, 1, 2, -4] }
export const PENTAGON: MeshSpec = {
  vertices: [0, 0, 0, 2, 0, 0, 3, 2, 0, 1, 3, 0, -1, 2, 0],
  indices: [0, 1, 2, 3, -5],
}

/** Builds a file with the usual 7.x object graph. Returns bytes. */
export function buildScene(o: SceneOptions): Uint8Array {
  const compress = o.compress ?? false
  let nextId = o.idBase ?? BigInt(1000)
  const id = () => nextId++
  const objects: FbxNode[] = []
  const connections: FbxNode[] = []
  const link = (child: number | bigint, parent: number | bigint) =>
    connections.push({ name: 'C', props: [S('OO'), L(child), L(parent)] })

  for (const [i, m] of (o.meshes ?? []).entries()) {
    const geo = id()
    const model = id()
    objects.push({
      name: 'Geometry',
      props: [L(geo), named(`geo${i}${'x'.repeat(i === 0 ? (o.geometryNamePad ?? 0) : 0)}`, 'Geometry'), S('Mesh')],
      children: [
        { name: 'GeometryVersion', props: [{ t: 'I', v: 124 }] },
        { name: 'Vertices', props: [{ t: 'd', v: m.vertices, zlib: compress }] },
        { name: 'PolygonVertexIndex', props: [{ t: 'i', v: m.indices, zlib: compress }] },
      ],
    })
    objects.push({ name: 'Model', props: [L(model), named(`mesh${i}`, 'Model'), S('Mesh')], children: [{ name: 'Version', props: [{ t: 'I', v: 232 }] }] })
    link(model, 0)
    link(geo, model)

    if (i === 0) {
      for (let k = 0; k < (o.materials ?? 0); k++) {
        const mat = id()
        objects.push({ name: 'Material', props: [L(mat), named(`mat${k}`, 'Material'), S('')] })
        link(mat, model)
        if (k < (o.textures ?? 0)) {
          const vid = id()
          const tex = id()
          objects.push({ name: 'Video', props: [L(vid), named(`vid${k}`, 'Video'), S('Clip')] })
          objects.push({ name: 'Texture', props: [L(tex), named(`tex${k}`, 'Texture'), S('')] })
          link(tex, mat)
          link(vid, tex)
        }
      }
      // Textures beyond the materials hang off the model.
      for (let k = o.materials ?? 0; k < (o.textures ?? 0); k++) {
        const tex = id()
        objects.push({ name: 'Texture', props: [L(tex), named(`tex${k}`, 'Texture'), S('')] })
        link(tex, model)
      }
      if (o.skinClusters) {
        const skin = id()
        objects.push({ name: 'Deformer', props: [L(skin), named('skin', 'Deformer'), S('Skin')] })
        link(skin, geo)
        for (let c = 0; c < o.skinClusters; c++) {
          const cluster = id()
          const bone = id()
          objects.push({ name: 'Deformer', props: [L(cluster), named(`cluster${c}`, 'SubDeformer'), S('Cluster')] })
          objects.push({ name: 'Model', props: [L(bone), named(`bone${c}`, 'Model'), S('LimbNode')] })
          link(cluster, skin)
          link(bone, cluster) // the cluster's bone: the model linked to the cluster
          link(bone, 0)
        }
      }
      if (o.blendShapeChannels) {
        const bs = id()
        objects.push({ name: 'Deformer', props: [L(bs), named('blend', 'Deformer'), S('BlendShape')] })
        link(bs, geo)
        for (let c = 0; c < o.blendShapeChannels; c++) {
          const ch = id()
          objects.push({ name: 'Deformer', props: [L(ch), named(`channel${c}`, 'SubDeformer'), S('BlendShapeChannel')] })
          link(ch, bs)
          for (let sh = 0; sh < (o.shapesPerChannel ?? 0); sh++) {
            const shape = id()
            objects.push({
              name: 'Geometry',
              props: [L(shape), named(`shape${c}_${sh}`, 'Geometry'), S('Shape')],
              children: [{ name: 'Indexes', props: [{ t: 'i', v: [0, 1, 2] }] }, { name: 'Vertices', props: [{ t: 'd', v: [0, 0, 0, 0, 0, 0, 0, 0, 0] }] }],
            })
            link(shape, ch)
          }
        }
      }
    }
  }
  for (let k = 0; k < (o.looseLimbNodes ?? 0); k++) {
    const bone = id()
    objects.push({ name: 'Model', props: [L(bone), named(`limb${k}`, 'Model'), S('LimbNode')] })
    link(bone, 0)
  }
  for (const stackName of o.animationStacks ?? []) {
    const stack = id()
    const layer = id()
    objects.push({ name: 'AnimationStack', props: [L(stack), named(stackName, 'AnimStack'), S('')] })
    objects.push({ name: 'AnimationLayer', props: [L(layer), named('BaseLayer', 'AnimLayer'), S('')] })
    link(layer, stack)
    const node = id()
    const curve = id()
    objects.push({ name: 'AnimationCurveNode', props: [L(node), named('T', 'AnimCurveNode'), S('')] })
    objects.push({
      name: 'AnimationCurve',
      props: [L(curve), named('', 'AnimCurve'), S('')],
      children: [
        { name: 'KeyTime', props: [{ t: 'l', v: [0, 46186158000] }] },
        { name: 'KeyValueFloat', props: [{ t: 'f', v: [0, 1] }] },
      ],
    })
    link(node, layer)
    connections.push({ name: 'C', props: [S('OP'), L(curve), L(node), S('d|X')] })
  }
  for (const stackName of o.emptyStacks ?? []) {
    const stack = id()
    const layer = id()
    objects.push({ name: 'AnimationStack', props: [L(stack), named(stackName, 'AnimStack'), S('')] })
    objects.push({ name: 'AnimationLayer', props: [L(layer), named('BaseLayer', 'AnimLayer'), S('')] })
    link(layer, stack)
  }

  const settings: FbxNode[] = []
  const p70: FbxNode[] = []
  if (o.upAxis !== undefined) p70.push({ name: 'P', props: [S('UpAxis'), S('int'), S('Integer'), S(''), { t: 'I', v: o.upAxis }] })
  if (o.unitScaleFactor !== undefined) p70.push({ name: 'P', props: [S('UnitScaleFactor'), S('double'), S('Number'), S(''), { t: 'D', v: o.unitScaleFactor }] })
  if (p70.length > 0) {
    settings.push({
      name: 'GlobalSettings',
      children: [{ name: 'Version', props: [{ t: 'I', v: 1000 }] }, { name: 'Properties70', children: p70 }],
    })
  }

  return buildFbx(
    [
      { name: 'FBXHeaderExtension', children: [{ name: 'FBXHeaderVersion', props: [{ t: 'I', v: 1003 }] }, { name: 'FBXVersion', props: [{ t: 'I', v: o.version }] }] },
      ...settings,
      { name: 'Definitions', children: [{ name: 'Version', props: [{ t: 'I', v: 100 }] }] },
      { name: 'Objects', children: objects },
      { name: 'Connections', children: connections },
    ],
    { version: o.version, footer: o.footer },
  )
}

// ------------------------------------------------------------------ the fixture list (§4)

export interface FbxFixture {
  /** relPath -> bytes. */
  file: string
  bytes: Uint8Array
  /** Expected analyzer output. `error` set means an error row and no tags. */
  expected: { tags: string[]; metadata?: Record<string, unknown>; error?: RegExp }
}

const ZERO = { animations: 0, skins: 0, bones: 0, morphTargets: 0, materials: 0, textures: 0 }

export function buildFbxFixtures(): Record<string, FbxFixture> {
  const f: Record<string, FbxFixture> = {}
  const add = (key: string, bytes: Uint8Array, expected: FbxFixture['expected']) => {
    f[key] = { file: `fbx/${key}.fbx`, bytes, expected }
  }

  add('triangle', buildScene({ version: 7400, meshes: [TRIANGLE] }), {
    tags: ['fbx'],
    metadata: { ...ZERO, fbxVersion: 7400, meshes: 1, vertices: 3, triangles: 1, bounds: { min: [0, 0, 0], max: [1, 1, 0] }, parser: 'gamegrid-fbx-scan' },
  })
  add('quadCompressed', buildScene({ version: 7500, meshes: [QUAD], compress: true }), {
    tags: ['fbx'],
    metadata: { ...ZERO, fbxVersion: 7500, meshes: 1, vertices: 4, triangles: 2, bounds: { min: [-1, 0, -2], max: [1, 3, 2] } },
  })
  add('pentagon', buildScene({ version: 7700, meshes: [PENTAGON] }), {
    tags: ['fbx'],
    metadata: { ...ZERO, fbxVersion: 7700, meshes: 1, vertices: 5, triangles: 3, bounds: { min: [-1, 0, 0], max: [3, 3, 0] } },
  })
  add('twoMeshes', buildScene({ version: 7400, meshes: [TRIANGLE, QUAD], compress: true }), {
    tags: ['fbx'],
    metadata: { ...ZERO, meshes: 2, vertices: 7, triangles: 3, bounds: { min: [-1, 0, -2], max: [1, 3, 2] } },
  })
  add('skinned', buildScene({ version: 7500, meshes: [TRIANGLE], skinClusters: 3 }), {
    tags: ['fbx', 'skinned'],
    metadata: { ...ZERO, meshes: 1, skins: 1, bones: 3, vertices: 3, triangles: 1 },
  })
  add('limbsOnly', buildScene({ version: 7400, meshes: [TRIANGLE], looseLimbNodes: 2 }), {
    tags: ['fbx'],
    metadata: { ...ZERO, meshes: 1, skins: 0, bones: 2, boneMethod: 'limb-nodes' },
  })
  add('blendShapes', buildScene({ version: 7700, meshes: [TRIANGLE], blendShapeChannels: 2 }), {
    tags: ['fbx', 'morph-targets'],
    metadata: { ...ZERO, meshes: 1, morphTargets: 2 },
  })
  add('animated', buildScene({ version: 7400, meshes: [TRIANGLE], animationStacks: ['Take 001', 'Take 002'] }), {
    tags: ['animated', 'fbx'],
    metadata: { ...ZERO, animations: 2, animationNames: ['Take 001', 'Take 002'], meshes: 1 },
  })
  add('emptyTake', buildScene({ version: 7500, meshes: [TRIANGLE], emptyStacks: ['Take 001'] }), {
    tags: ['fbx'], // a bare default take is not animation
    metadata: { ...ZERO, animations: 0, meshes: 1 },
  })
  add('textured', buildScene({ version: 7500, meshes: [TRIANGLE], materials: 1, textures: 2 }), {
    tags: ['fbx', 'textured'],
    metadata: { ...ZERO, meshes: 1, materials: 1, textures: 2 },
  })
  add('units', buildScene({ version: 7400, meshes: [TRIANGLE], unitScaleFactor: 2.54, upAxis: 2 }), {
    tags: ['fbx'],
    metadata: { unitScaleCm: 2.54, upAxis: 2 }, // GUESS: unitScaleCm is UnitScaleFactor as stored, upAxis the raw int
  })
  // 100,001 triangles (each polygon is its own triangle on 3 shared vertices): the high-poly tag.
  const tri = 100_001
  add(
    'highPoly',
    buildScene({
      version: 7500,
      meshes: [{ vertices: TRIANGLE.vertices, indices: Array.from({ length: tri * 3 }, (_, i) => (i % 3 === 2 ? -3 : i % 3)) }],
      compress: true,
    }),
    { tags: ['fbx', 'high-poly'], metadata: { meshes: 1, vertices: 3, triangles: tri } },
  )
  add('ascii', buildAsciiFbx(), { tags: [], error: /ascii/i })
  const whole = buildScene({ version: 7500, meshes: [QUAD] })
  add('truncated', whole.slice(0, Math.floor(whole.length * 0.5)), { tags: [], error: /./ })
  add('notFbx', new TextEncoder().encode('PK\u0003\u0004 this is not an fbx file at all'), { tags: [], error: /magic/i })
  return f
}

/** Valid binary seeds for fuzzing. */
export function fbxFuzzSeeds(): Uint8Array[] {
  return [
    buildScene({ version: 7400, meshes: [TRIANGLE] }),
    buildScene({ version: 7500, meshes: [QUAD], compress: true }),
    buildScene({
      version: 7700,
      meshes: [PENTAGON, TRIANGLE],
      skinClusters: 2,
      blendShapeChannels: 1,
      animationStacks: ['A', 'B'],
      materials: 1,
      textures: 1,
      unitScaleFactor: 100,
      upAxis: 1,
      compress: true,
    }),
    buildScene({ version: 7400, meshes: [QUAD], skinClusters: 3, compress: true }),
  ]
}

const geometryWith = (vertices: Prop): FbxNode[] => [
  { name: 'Objects', children: [{ name: 'Geometry', props: [L(1), named('g', 'Geometry'), S('Mesh')], children: [{ name: 'Vertices', props: [vertices] }] }] },
]

/** A tiny compressed array that declares a huge element count. */
export function declaredHugeArray(version: number, elements: number): Uint8Array {
  return buildFbx(geometryWith({ t: 'd', v: [], zlib: true, rawData: zlib.deflateSync(Buffer.alloc(64)), declaredCount: elements }), { version })
}

/**
 * A real zip bomb: `megabytes` MiB of zeros deflated to a few hundred KiB, with an honest
 * declared element count. Make it larger than the 256 MiB per-array cap and it must be refused.
 * Built by streaming 1 MiB chunks through zlib, so building it never holds the full size in
 * memory (the test measures the reader's peak memory, not the builder's).
 */
export async function zipBomb(version: number, megabytes: number, declaredElements?: number): Promise<Uint8Array> {
  // By default the declared count is honest. A smaller one makes a bomb that passes every declared-length check.
  const elements = declaredElements ?? (megabytes * 1024 * 1024) / 8
  const deflate = zlib.createDeflate({ level: 9 })
  const parts: Buffer[] = []
  deflate.on('data', (c: Buffer) => parts.push(c))
  const done = new Promise<void>((resolve, reject) => {
    deflate.on('end', resolve)
    deflate.on('error', reject)
  })
  const chunk = Buffer.alloc(1024 * 1024)
  for (let i = 0; i < megabytes; i++) {
    if (!deflate.write(chunk)) await new Promise((r) => deflate.once('drain', r))
  }
  deflate.end()
  await done
  const stored = Buffer.concat(parts)
  return buildFbx(geometryWith({ t: 'd', v: [], zlib: true, rawData: stored, declaredCount: elements }), { version })
}

/** Nodes nested `depth` levels deep. */
export function deepNesting(version: number, depth: number): Uint8Array {
  let node: FbxNode = { name: 'Leaf', props: [{ t: 'I', v: 1 }] }
  for (let i = 0; i < depth; i++) node = { name: 'N', children: [node] }
  return buildFbx([node], { version })
}

/** Which length-like field of the FIRST top-level node to overwrite. */
export type HeaderField = 'endOffset' | 'numProperties' | 'propertyListLen' | 'nameLen'

/**
 * Returns a copy of `bytes` with one field of the first node record replaced: a "lie" knob.
 * 32-bit files (version below 7500) hold uint32 fields, 64-bit files uint64 ones.
 */
export function lieAboutFirstNode(bytes: Uint8Array, field: HeaderField, value: number | bigint): Uint8Array {
  const out = new Uint8Array(bytes)
  const dv = new DataView(out.buffer)
  const version = dv.getUint32(23, true)
  const wide = version >= 7500
  const index = { endOffset: 0, numProperties: 1, propertyListLen: 2, nameLen: 3 }[field]
  if (field === 'nameLen') {
    out[27 + (wide ? 24 : 12)] = Number(value) & 0xff
  } else if (wide) {
    dv.setBigUint64(27 + index * 8, BigInt.asUintN(64, BigInt(value)), true)
  } else {
    dv.setUint32(27 + index * 4, Number(BigInt.asUintN(32, BigInt(value))), true)
  }
  return out
}

/** Rewrites only the version word, e.g. a 64-bit body under a 7400 header. */
export function withVersion(bytes: Uint8Array, version: number): Uint8Array {
  const out = new Uint8Array(bytes)
  new DataView(out.buffer).setUint32(23, version, true)
  return out
}

/** Iterative deep nesting (no recursion, so 10,000+ levels build fine): `depth` wrapper nodes around one leaf. */
export function deepNestingFast(version: number, depth: number): Uint8Array {
  const wide = version >= 7500
  const hs = (wide ? 24 : 12) + 1
  const wrapper = hs + 1 // header + one-byte name "N"
  const leaf = hs + 4 + 5 // header + name "Leaf" + one int property
  const leafStart = 27 + depth * wrapper
  const nullsEnd = leafStart + leaf + depth * hs
  const buf = Buffer.alloc(nullsEnd + hs)
  buf.write('Kaydara FBX Binary  ', 0, 'latin1')
  buf[20] = 0
  buf[21] = 0x1a
  buf[22] = 0
  buf.writeUInt32LE(version, 23)
  const put = (at: number, end: number, numProps: number, listLen: number, nameLen: number) => {
    if (wide) {
      buf.writeBigUInt64LE(BigInt(end), at)
      buf.writeBigUInt64LE(BigInt(numProps), at + 8)
      buf.writeBigUInt64LE(BigInt(listLen), at + 16)
      buf[at + 24] = nameLen
    } else {
      buf.writeUInt32LE(end, at)
      buf.writeUInt32LE(numProps, at + 4)
      buf.writeUInt32LE(listLen, at + 8)
      buf[at + 12] = nameLen
    }
  }
  for (let k = 0; k < depth; k++) {
    const at = 27 + k * wrapper
    put(at, leafStart + leaf + (depth - k) * hs, 0, 0, 1)
    buf.write('N', at + hs, 'latin1')
  }
  put(leafStart, leafStart + leaf, 1, 5, 4)
  buf.write('Leaf', leafStart + hs, 'latin1')
  buf[leafStart + hs + 4] = 0x49 // 'I'
  buf.writeInt32LE(1, leafStart + hs + 5)
  return new Uint8Array(buf) // the NULL records are the trailing zeros
}
