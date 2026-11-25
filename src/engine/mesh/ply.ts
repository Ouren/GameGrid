// PLY scanner: ascii, binary_little_endian and binary_big_endian. Vertex and face counts, triangles
// from the face lists (k-2 per face), bounds from x/y/z. Every declared count is checked against the
// bytes that are left before it is trusted, and every read is bounds-checked.

import { decodeText, isSpace, MESH_LIMITS, MeshParseError, parseNumber } from './errors'

export interface PlyScan {
  format: 'ascii' | 'binary_little_endian' | 'binary_big_endian'
  elements: { name: string; count: number }[]
  vertices: number
  faces: number
  triangles: number
  bounds: { min: [number, number, number]; max: [number, number, number] } | null
  hasColors: boolean
  hasNormals: boolean
  hasUVs: boolean
}

interface Prop {
  name: string
  type: string
  /** For list properties: the type of the count; `type` is then the item type. */
  countType?: string
}
interface Element {
  name: string
  count: number
  props: Prop[]
}

// No prototype: a header type such as "toString" or "__proto__" must not look like a known type
// (it would turn the offsets into strings and switch off every bounds check).
const SIZE: Record<string, number> = Object.assign(Object.create(null) as Record<string, number>, {
  char: 1, int8: 1, uchar: 1, uint8: 1,
  short: 2, int16: 2, ushort: 2, uint16: 2,
  int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4,
  double: 8, float64: 8,
})

function readScalar(dv: DataView, at: number, type: string, le: boolean): number {
  switch (type) {
    case 'char': case 'int8': return dv.getInt8(at)
    case 'uchar': case 'uint8': return dv.getUint8(at)
    case 'short': case 'int16': return dv.getInt16(at, le)
    case 'ushort': case 'uint16': return dv.getUint16(at, le)
    case 'int': case 'int32': return dv.getInt32(at, le)
    case 'uint': case 'uint32': return dv.getUint32(at, le)
    case 'float': case 'float32': return dv.getFloat32(at, le)
    default: return dv.getFloat64(at, le)
  }
}

export function scanPly(bytes: Uint8Array): PlyScan {
  const len = bytes.byteLength
  if (len < 10 || decodeText(bytes.subarray(0, 3)) !== 'ply') throw new MeshParseError('ply', 'bad magic')

  // --- header
  const limit = Math.min(len, MESH_LIMITS.plyHeaderBytes)
  const marker = new TextEncoder().encode('end_header')
  let h = -1
  for (let i = 0; i + marker.length < limit; i++) {
    if (bytes[i] !== marker[0]) continue
    let ok = true
    for (let j = 1; j < marker.length; j++) {
      if (bytes[i + j] !== marker[j]) {
        ok = false
        break
      }
    }
    if (ok && (i === 0 || bytes[i - 1] === 0x0a)) {
      h = i
      break
    }
  }
  if (h < 0) throw new MeshParseError('ply', 'no end_header within the first 1 MiB')
  let bodyStart = h + marker.length
  while (bodyStart < len && (bytes[bodyStart] === 0x0d || bytes[bodyStart] === 0x20)) bodyStart++
  if (bytes[bodyStart] !== 0x0a) throw new MeshParseError('ply', 'end_header is not followed by a newline', bodyStart)
  bodyStart++

  const lines = decodeText(bytes.subarray(0, h)).split(/\r?\n/)
  if (lines[0].trim() !== 'ply') throw new MeshParseError('ply', 'bad magic')
  let format: PlyScan['format'] | null = null
  const elements: Element[] = []
  for (let li = 1; li < lines.length; li++) {
    const t = lines[li].trim().split(/\s+/)
    if (!t[0] || t[0] === 'comment' || t[0] === 'obj_info') continue
    if (t[0] === 'format') {
      if (t[1] !== 'ascii' && t[1] !== 'binary_little_endian' && t[1] !== 'binary_big_endian') {
        throw new MeshParseError('ply', `unknown format ${String(t[1]).slice(0, 40)}`)
      }
      format = t[1]
    } else if (t[0] === 'element') {
      if (elements.length >= MESH_LIMITS.plyElements) throw new MeshParseError('ply', 'too many elements')
      const count = Number(t[2])
      if (!t[1] || !Number.isInteger(count) || count < 0) throw new MeshParseError('ply', 'bad element line')
      elements.push({ name: t[1], count, props: [] })
    } else if (t[0] === 'property') {
      const el = elements[elements.length - 1]
      if (!el) throw new MeshParseError('ply', 'property before any element')
      if (el.props.length >= MESH_LIMITS.plyProperties) throw new MeshParseError('ply', 'too many properties')
      if (t[1] === 'list') {
        if (SIZE[t[2]] === undefined || SIZE[t[3]] === undefined || !t[4]) throw new MeshParseError('ply', 'bad list property')
        el.props.push({ name: t[4], type: t[3], countType: t[2] })
      } else {
        if (SIZE[t[1]] === undefined || !t[2]) throw new MeshParseError('ply', `unknown property type ${String(t[1]).slice(0, 40)}`)
        el.props.push({ name: t[2], type: t[1] })
      }
    }
  }
  if (!format) throw new MeshParseError('ply', 'no format line')

  const remaining = len - bodyStart
  const out: PlyScan = {
    format,
    elements: elements.slice(0, 32).map((e) => ({ name: e.name.slice(0, 64), count: e.count })),
    vertices: 0,
    faces: 0,
    triangles: 0,
    bounds: null,
    hasColors: false,
    hasNormals: false,
    hasUVs: false,
  }
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  let saw = false

  // The smallest body the header allows, added up over all elements. A binary record is at least its
  // fixed bytes (a list: its count field). An ascii record is at least one digit and one separator per
  // property, and the very last separator may be missing. Refuse up front when the file cannot hold it.
  const slack = format === 'ascii' ? 1 : 0
  let needed = 0
  for (const el of elements) {
    const minRecord =
      format === 'ascii' ? el.props.length * 2 : el.props.reduce((a, p) => a + (p.countType ? SIZE[p.countType] : SIZE[p.type]), 0)
    needed += el.count * minRecord
    if (needed > remaining + slack || (minRecord === 0 && el.count > remaining)) {
      throw new MeshParseError('ply', `element ${el.name.slice(0, 40)} declares more records than the file can hold`)
    }
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, len)
  const le = format !== 'binary_big_endian'
  let pos = bodyStart
  const fail = (what: string): never => {
    throw new MeshParseError('ply', what, pos)
  }

  const nextNumber = (): number => {
    while (pos < len && isSpace(bytes[pos])) pos++
    if (pos >= len) fail('unexpected end of data')
    const s = pos
    while (pos < len && !isSpace(bytes[pos])) pos++
    return parseNumber(bytes, s, pos)
  }

  for (const el of elements) {
    const isVertex = el.name === 'vertex'
    const isFace = el.name === 'face'
    const pn = el.props.map((p) => p.name)
    const xi = pn.indexOf('x')
    const yi = pn.indexOf('y')
    const zi = pn.indexOf('z')
    const hasXyz = isVertex && xi >= 0 && yi >= 0 && zi >= 0 && !el.props[xi].countType && !el.props[yi].countType && !el.props[zi].countType
    if (isVertex) {
      out.hasColors = pn.includes('red')
      out.hasNormals = pn.includes('nx')
      out.hasUVs = pn.includes('s') || pn.includes('u') || pn.includes('texture_u')
      out.vertices += el.count
    }
    if (isFace) out.faces += el.count
    const faceListIdx = isFace ? el.props.findIndex((p) => p.countType && (p.name === 'vertex_indices' || p.name === 'vertex_index')) : -1

    // An element without properties has no bytes to read: looping over its count would only burn CPU.
    const records = el.props.length === 0 ? 0 : el.count
    for (let r = 0; r < records; r++) {
      const vals: number[] = hasXyz ? [0, 0, 0] : []
      for (let pi = 0; pi < el.props.length; pi++) {
        const p = el.props[pi]
        if (p.countType) {
          let k: number
          if (format === 'ascii') k = nextNumber()
          else {
            if (pos + SIZE[p.countType] > len) fail('unexpected end of data')
            k = readScalar(dv, pos, p.countType, le)
            pos += SIZE[p.countType]
          }
          if (!Number.isInteger(k) || k < 0) fail('bad list length')
          if (format === 'ascii') {
            if (k > len - pos) fail('list runs past the end of the data')
            for (let q = 0; q < k; q++) nextNumber()
          } else {
            const needed = k * SIZE[p.type]
            if (needed > len - pos) fail('list runs past the end of the data')
            pos += needed
          }
          if (pi === faceListIdx && k >= 3) out.triangles += k - 2
        } else {
          let v: number
          if (format === 'ascii') v = nextNumber()
          else {
            if (pos + SIZE[p.type] > len) fail('unexpected end of data')
            v = readScalar(dv, pos, p.type, le)
            pos += SIZE[p.type]
          }
          if (hasXyz) {
            if (pi === xi) vals[0] = v
            else if (pi === yi) vals[1] = v
            else if (pi === zi) vals[2] = v
          }
        }
      }
      if (hasXyz && vals.every(Number.isFinite)) {
        saw = true
        for (let a = 0; a < 3; a++) {
          if (vals[a] < min[a]) min[a] = vals[a]
          if (vals[a] > max[a]) max[a] = vals[a]
        }
      }
    }
  }
  if (saw) out.bounds = { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] }
  return out
}
