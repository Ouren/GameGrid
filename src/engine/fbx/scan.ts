// Binary FBX scanner (contract docs/contracts/fbx-support.md §1, plan docs/areas/fbx-plan.md).
//
// Our own reader of the third-party-documented FBX node-record layout. It never uses the
// Autodesk FBX SDK. It walks the node records without building a scene, takes counts from object
// nodes and array headers, and inflates only `Vertices` and `PolygonVertexIndex` (one array at a
// time, `maxOutputLength` set, declared size checked first) to get triangles and bounds.
// Every offset is checked against the byte length; bad input throws EngineParseError('fbx') only.

import { inflateSync } from 'node:zlib'

import { EngineParseError } from '../errors'
import { capText, LIMITS } from '../limits'

export interface FbxScanOptions {
  /** Largest uncompressed size of one inflated array. Default 256 MiB. */
  maxInflatedBytesPerArray?: number
  /** Total declared bytes of every inflated array in one file. Default 1 GiB. */
  maxTotalInflatedBytes?: number
  /** Most OO/OP connection records kept for resolving bones and animation. Default 2,000,000. */
  maxConnections?: number
}

export interface FbxScan {
  version: number
  geometries: number
  models: number
  limbNodes: number
  materials: number
  textures: number
  videos: number
  /** Every AnimationStack object, with or without keys. */
  animationStacks: number
  /** Stacks that reach at least one AnimationCurve with keys (Stack <- Layer <- CurveNode <- Curve). */
  animations: number
  /** Names of the stacks counted in `animations`, in file order. */
  animationNames: string[]
  skins: number
  clusters: number
  /** Distinct models linked by skin clusters. */
  clusterBones: number
  /** Bones reported: clusterBones, else the LimbNode count. */
  bones: number
  boneMethod: 'skin-clusters' | 'limb-nodes' | 'none'
  blendShapeChannels: number
  vertices: number
  triangles: number
  /** Raw, mesh-local min/max of Vertices; null when no mesh has finite vertices. */
  bounds: { min: [number, number, number]; max: [number, number, number] } | null
  unitScaleCm: number | null
  upAxis: number | null
  texturePaths?: string[]
}

export const FBX_LIMITS = {
  depth: 64,
  nodes: 2_000_000,
  connections: 2_000_000,
  propsPerNode: 100_000,
  perArrayBytes: 256 * 1024 * 1024,
  totalInflatedBytes: 1024 * 1024 * 1024,
  /** zlib's best case is about 1032:1; anything beyond this is a lie about the declared size. */
  maxRatio: 1100,
} as const

const MAGIC = 'Kaydara FBX Binary  \0'
const HEADER_BYTES = 27 // magic (21) + 0x1A 0x00 + version u32
const fail = (reason: string, offset?: number): never => {
  throw new EngineParseError('fbx', reason, offset)
}

type PropValue = string | bigint | number | ArrayRef | null
interface ArrayRef {
  kind: 'array'
  type: string
  length: number
  encoding: number
  compressedLength: number
  dataStart: number
}

/**
 * Object ids come from the file. V8 hashes BigInt keys predictably, so crafted ids can all collide and
 * make Set lookups quadratic. String keys use V8's seeded string hash. The prefix matters: a bare
 * number-like string would get the unseeded array-index hash.
 */
const idKey = (id: bigint): string => `i${id.toString(36)}`

const ELEM_SIZE: Record<string, number> = { f: 4, d: 8, l: 8, i: 4, b: 1 }
const SCALAR_SIZE: Record<string, number> = { Y: 2, C: 1, I: 4, F: 4, D: 8, L: 8 }

interface Frame {
  name: string
  end: number
}

export function scanFbx(bytes: Uint8Array, opts: FbxScanOptions = {}): FbxScan {
  try {
    return scan(bytes, opts)
  } catch (e) {
    if (e instanceof EngineParseError) throw e
    throw new EngineParseError('fbx', e instanceof Error ? capText(e.message) : 'unreadable file')
  }
}

function scan(bytes: Uint8Array, opts: FbxScanOptions): FbxScan {
  const perArray = Math.min(opts.maxInflatedBytesPerArray ?? FBX_LIMITS.perArrayBytes, FBX_LIMITS.perArrayBytes)
  const totalCap = Math.min(opts.maxTotalInflatedBytes ?? FBX_LIMITS.totalInflatedBytes, FBX_LIMITS.totalInflatedBytes)
  const len = bytes.byteLength
  const dv = new DataView(bytes.buffer, bytes.byteOffset, len)

  {
    // ASCII FBX starts "; FBX", possibly after a UTF-8 BOM and whitespace.
    let a = 0
    if (len >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) a = 3
    while (a < len && a < 64 && (bytes[a] === 0x20 || bytes[a] === 0x09 || bytes[a] === 0x0a || bytes[a] === 0x0d)) a++
    if (a + 5 <= len && bytes[a] === 0x3b && bytes[a + 1] === 0x20 && bytes[a + 2] === 0x46 && bytes[a + 3] === 0x42 && bytes[a + 4] === 0x58) fail('ascii fbx unsupported')
  }
  if (len < HEADER_BYTES) fail('file is too short to be an FBX file')
  for (let i = 0; i < MAGIC.length; i++) if (bytes[i] !== MAGIC.charCodeAt(i)) fail('bad magic')
  const version = dv.getUint32(23, true)
  if (version < 7000) fail('fbx version below 7000 unsupported') // 6.x has no object ids
  if (version > 9999) fail(`unsupported FBX version ${version}`)
  const wide = version >= 7500
  const headerSize = wide ? 25 : 13

  const out: FbxScan = {
    version,
    geometries: 0,
    models: 0,
    limbNodes: 0,
    materials: 0,
    textures: 0,
    videos: 0,
    animationStacks: 0,
    animations: 0,
    animationNames: [],
    skins: 0,
    clusters: 0,
    clusterBones: 0,
    bones: 0,
    boneMethod: 'none',
    blendShapeChannels: 0,
    vertices: 0,
    triangles: 0,
    bounds: null,
    unitScaleCm: null,
    upAxis: null,
  }

  const u64 = (at: number): number => {
    const lo = dv.getUint32(at, true)
    const hi = dv.getUint32(at + 4, true)
    if (hi > 0x1fffff) fail('offset is out of range', at)
    return hi * 4294967296 + lo
  }

  const decoder = new TextDecoder('utf-8')
  const decode = (b: Uint8Array): string => decoder.decode(b)
  /** FBX names are "Name\0\x01Class". */
  const objectName = (v: PropValue): string => (typeof v === 'string' ? capText(v.split('\0')[0]) : '')

  /** Reads up to `max` property values; arrays come back as references, never copied. */
  function readProps(start: number, end: number, count: number, max: number): PropValue[] {
    const vals: PropValue[] = []
    let p = start
    for (let i = 0; i < count && i < max; i++) {
      if (p >= end) fail('property list is truncated', p)
      const t = String.fromCharCode(bytes[p])
      p += 1
      const sz = SCALAR_SIZE[t]
      if (sz !== undefined) {
        if (p + sz > end) fail('property is truncated', p)
        if (t === 'L') vals.push(dv.getBigInt64(p, true))
        else if (t === 'I') vals.push(dv.getInt32(p, true))
        else if (t === 'D') vals.push(dv.getFloat64(p, true))
        else if (t === 'F') vals.push(dv.getFloat32(p, true))
        else if (t === 'Y') vals.push(dv.getInt16(p, true))
        else vals.push(bytes[p])
        p += sz
      } else if (t === 'S' || t === 'R') {
        if (p + 4 > end) fail('property is truncated', p)
        const n = dv.getUint32(p, true)
        p += 4
        if (n > end - p) fail('string length runs past the property list', p)
        vals.push(t === 'S' ? decode(bytes.subarray(p, p + Math.min(n, LIMITS.storedString))) : null)
        p += n
      } else if (ELEM_SIZE[t] !== undefined) {
        if (p + 12 > end) fail('array header is truncated', p)
        const length = dv.getUint32(p, true)
        const encoding = dv.getUint32(p + 4, true)
        const compressedLength = dv.getUint32(p + 8, true)
        p += 12
        if (compressedLength > end - p) fail('array data runs past the property list', p)
        vals.push({ kind: 'array', type: t, length, encoding, compressedLength, dataStart: p })
        p += compressedLength
      } else {
        fail(`unknown property type 0x${bytes[p - 1].toString(16)}`, p - 1)
      }
    }
    return vals
  }

  let inflatedTotal = 0
  /** Returns a DataView over the array's decoded bytes. Raw arrays are read in place. */
  function arrayView(a: ArrayRef): DataView {
    const size = ELEM_SIZE[a.type]
    const declared = a.length * size
    if (declared > perArray) fail('array is larger than the per-array limit', a.dataStart)
    if (a.encoding === 0) {
      if (a.compressedLength !== declared) fail('raw array length does not match its element count', a.dataStart)
      return new DataView(bytes.buffer, bytes.byteOffset + a.dataStart, declared)
    }
    if (a.encoding !== 1) fail(`unknown array encoding ${a.encoding}`, a.dataStart)
    if (declared > a.compressedLength * FBX_LIMITS.maxRatio + 64) fail('declared array length is implausible for its compressed size', a.dataStart)
    inflatedTotal += declared
    if (inflatedTotal > totalCap) fail('total inflated size limit reached', a.dataStart)
    let buf: Buffer
    try {
      buf = inflateSync(bytes.subarray(a.dataStart, a.dataStart + a.compressedLength), { maxOutputLength: Math.max(declared, 1) })
    } catch {
      return fail('array could not be inflated', a.dataStart)
    }
    if (buf.byteLength !== declared) fail('inflated array has the wrong size', a.dataStart)
    return new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  }

  const maxConnections = Math.min(opts.maxConnections ?? FBX_LIMITS.connections, FBX_LIMITS.connections)
  const modelIds = new Set<string>()
  const clusterIds = new Set<string>()
  const stackNames = new Map<string, string>()
  const layerIds = new Set<string>()
  const curveNodeIds = new Set<string>()
  const keyedCurves = new Set<string>()
  const texturePathSet = new Set<string>()
  /** Every OO / OP connection (child, parent); Connections follow Objects, so they resolve after the walk. */
  const pending: [string, string][] = []
  let curveId: string | null = null

  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  let sawBounds = false

  const stack: Frame[] = []
  let pos = HEADER_BYTES
  let nodes = 0
  /** True while inside a Geometry of subtype Mesh (blend-shape "Shape" geometries are skipped). */
  let inMeshGeometry = false

  while (true) {
    const levelEnd = stack.length ? stack[stack.length - 1].end : len
    // The top-level list must end with its null record: a file cut exactly after a top-level node would
    // otherwise pass with partial counts. The footer after that record is not required (exporters vary).
    if (stack.length === 0 && pos + headerSize > len) fail('file is truncated: the top-level end record is missing', pos)
    if (pos + headerSize > levelEnd) fail('node record header runs past its parent', pos)

    const endOffset = wide ? u64(pos) : dv.getUint32(pos, true)
    const nProps = wide ? u64(pos + 8) : dv.getUint32(pos + 4, true)
    const propLen = wide ? u64(pos + 16) : dv.getUint32(pos + 8, true)
    const nameLen = bytes[pos + headerSize - 1]

    if (endOffset === 0 && nProps === 0 && propLen === 0 && nameLen === 0) {
      // null record: closes the current level
      pos += headerSize
      if (stack.length === 0) break // end of the top-level list; the footer is ignored
      const f = stack.pop()!
      if (pos !== f.end) fail('child list does not end at its parent end offset', pos)
      continue
    }

    if (++nodes > FBX_LIMITS.nodes) fail('too many nodes')
    if (stack.length >= FBX_LIMITS.depth) fail('nodes are nested too deeply', pos)
    if (nProps > FBX_LIMITS.propsPerNode) fail('too many properties on a node', pos)
    const nameStart = pos + headerSize
    const propStart = nameStart + nameLen
    const propEnd = propStart + propLen
    if (propEnd > len || endOffset > levelEnd || endOffset < propEnd || endOffset <= pos) fail('node record offsets are out of range', pos)
    const name = decode(bytes.subarray(nameStart, nameStart + nameLen))
    const depth = stack.length
    const parent = depth ? stack[depth - 1].name : ''
    const top = depth ? stack[0].name : ''

    if (depth === 1 && top === 'Objects') {
      const props = nProps ? readProps(propStart, propEnd, nProps, 3) : []
      const id = typeof props[0] === 'bigint' ? idKey(props[0]) : null
      const sub = typeof props[2] === 'string' ? props[2] : ''
      inMeshGeometry = name === 'Geometry' && sub === 'Mesh' // set on every object, so a leaf Mesh never leaks into a later Shape
      curveId = name === 'AnimationCurve' ? id : null
      switch (name) {
        case 'Geometry':
          if (sub === 'Mesh') out.geometries++
          break
        case 'Model':
          out.models++
          if (sub === 'LimbNode') out.limbNodes++
          if (id !== null) modelIds.add(id)
          break
        case 'Material':
          out.materials++
          break
        case 'Texture':
          out.textures++
          break
        case 'Video':
          out.videos++
          break
        case 'AnimationStack':
          out.animationStacks++
          if (id !== null && stackNames.size < FBX_LIMITS.nodes) stackNames.set(id, objectName(props[1]))
          break
        case 'AnimationLayer':
          if (id !== null) layerIds.add(id)
          break
        case 'AnimationCurveNode':
          if (id !== null) curveNodeIds.add(id)
          break
        case 'Deformer':
          if (sub === 'Skin') out.skins++
          else if (sub === 'Cluster') {
            out.clusters++
            if (id !== null) clusterIds.add(id)
          } else if (sub === 'BlendShapeChannel') out.blendShapeChannels++
          break
      }
    } else if (depth === 2 && top === 'Objects' && parent === 'Geometry' && inMeshGeometry) {
      if (name === 'Vertices' || name === 'PolygonVertexIndex') {
        const a = nProps ? readProps(propStart, propEnd, 1, 1)[0] : null
        if (a && typeof a === 'object' && a.kind === 'array') {
          if (name === 'Vertices' && (a.type === 'd' || a.type === 'f')) {
            const size = ELEM_SIZE[a.type]
            const view = arrayView(a)
            const n = Math.floor(a.length / 3)
            out.vertices += n
            for (let v = 0; v < n; v++) {
              for (let c = 0; c < 3; c++) {
                const x = a.type === 'd' ? view.getFloat64((v * 3 + c) * size, true) : view.getFloat32((v * 3 + c) * size, true)
                if (!Number.isFinite(x)) continue
                sawBounds = true
                if (x < min[c]) min[c] = x
                if (x > max[c]) max[c] = x
              }
            }
          } else if (name === 'PolygonVertexIndex' && a.type === 'i') {
            const view = arrayView(a)
            let k = 0
            for (let i = 0; i < a.length; i++) {
              k++
              if (view.getInt32(i * 4, true) < 0) {
                if (k >= 3) out.triangles += k - 2
                k = 0
              }
            }
          }
        }
      }
    } else if (depth === 2 && top === 'Objects' && parent === 'AnimationCurve' && name === 'KeyTime' && curveId !== null && nProps) {
      // Only the declared length is read; the key times are never inflated.
      const a = readProps(propStart, propEnd, 1, 1)[0]
      if (a && typeof a === 'object' && a.kind === 'array' && a.length > 0) keyedCurves.add(curveId)
    } else if (depth === 1 && top === 'Connections' && name === 'C') {
      const p = readProps(propStart, propEnd, nProps, 3)
      if ((p[0] === 'OO' || p[0] === 'OP') && typeof p[1] === 'bigint' && typeof p[2] === 'bigint') {
        if (pending.length >= maxConnections) fail('too many connections')
        pending.push([idKey(p[1]), idKey(p[2])])
      }
    } else if (depth === 2 && top === 'GlobalSettings' && parent === 'Properties70' && name === 'P') {
      const p = readProps(propStart, propEnd, nProps, 5)
      if (p[0] === 'UnitScaleFactor' && typeof p[4] === 'number' && Number.isFinite(p[4]) && p[4] > 0) out.unitScaleCm = p[4]
      if (p[0] === 'UpAxis' && typeof p[4] === 'number' && Number.isInteger(p[4]) && p[4] >= 0 && p[4] <= 2) out.upAxis = p[4]
    } else if (depth === 2 && top === 'Objects' && (parent === 'Texture' || parent === 'Video') && (name === 'RelativeFilename' || name === 'FileName')) {
      const p = nProps ? readProps(propStart, propEnd, 1, 1)[0] : null
      if (typeof p === 'string') {
        const clean = p.trim()
        if (clean && texturePathSet.size < 200) texturePathSet.add(capText(clean))
      }
    }

    if (propEnd === endOffset) {
      pos = endOffset // leaf node
    } else {
      stack.push({ name, end: endOffset })
      pos = propEnd
    }
  }

  // Bones: models linked to a cluster. Animation: Stack <- Layer <- CurveNode <- Curve with keys.
  const boneIds = new Set<string>()
  const keyedNodes = new Set<string>()
  const keyedLayers = new Set<string>()
  const keyedStacks = new Set<string>()
  for (const [c, par] of pending) {
    if (clusterIds.has(par) && modelIds.has(c)) boneIds.add(c)
    if (curveNodeIds.has(par) && keyedCurves.has(c)) keyedNodes.add(par)
  }
  for (const [c, par] of pending) if (layerIds.has(par) && keyedNodes.has(c)) keyedLayers.add(par)
  for (const [c, par] of pending) if (stackNames.has(par) && keyedLayers.has(c)) keyedStacks.add(par)
  for (const [id, nm] of stackNames) {
    if (keyedStacks.has(id) && out.animationNames.length < LIMITS.storedKeys) out.animationNames.push(nm)
  }
  out.animations = keyedStacks.size
  out.clusterBones = boneIds.size
  if (out.clusters > 0 && boneIds.size > 0) {
    out.bones = boneIds.size
    out.boneMethod = 'skin-clusters'
  } else if (out.limbNodes > 0) {
    out.bones = out.limbNodes
    out.boneMethod = 'limb-nodes'
  }
  // An axis with no finite value would leave +/-Infinity, which is not valid JSON: no bounds then.
  if (sawBounds && min.every(Number.isFinite) && max.every(Number.isFinite)) out.bounds = { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] }
  if (texturePathSet.size > 0) out.texturePaths = [...texturePathSet]
  return out
}
