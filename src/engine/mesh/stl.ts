// STL scanner: binary and ASCII. Triangle count and bounds only.
// A binary file is trusted only when 84 + 50 * count equals the file size exactly (many binary
// files also start with "solid", so the size check comes first). Anything else must be ASCII.

import { decodeText, eachLine, isSpace, MeshParseError, parseNumber } from './errors'

export interface StlScan {
  format: 'binary' | 'ascii'
  triangles: number
  vertices: number
  bounds: { min: [number, number, number]; max: [number, number, number] } | null
}

export function scanStl(bytes: Uint8Array): StlScan {
  const len = bytes.byteLength
  if (len < 15) throw new MeshParseError('stl', 'file is too short to be an STL file')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, len)
  if (len >= 84) {
    const n = dv.getUint32(80, true)
    if (84 + 50 * n === len) return scanBinary(dv, n)
  }
  if (!startsWithSolid(bytes)) {
    throw new MeshParseError('stl', len >= 84 ? 'triangle count does not match the file size' : 'not an STL file')
  }
  return scanAscii(bytes)
}

function startsWithSolid(b: Uint8Array): boolean {
  let i = 0
  while (i < b.length && i < 64 && isSpace(b[i])) i++
  return decodeText(b.subarray(i, i + 5)).toLowerCase() === 'solid'
}

function scanBinary(dv: DataView, n: number): StlScan {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  let saw = false
  for (let t = 0; t < n; t++) {
    const base = 84 + t * 50 + 12 // skip the normal
    for (let v = 0; v < 3; v++) {
      for (let c = 0; c < 3; c++) {
        const x = dv.getFloat32(base + v * 12 + c * 4, true)
        if (!Number.isFinite(x)) continue
        saw = true
        if (x < min[c]) min[c] = x
        if (x > max[c]) max[c] = x
      }
    }
  }
  return { format: 'binary', triangles: n, vertices: n * 3, bounds: saw && min.every(Number.isFinite) ? { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] } : null }
}

function scanAscii(bytes: Uint8Array): StlScan {
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  let saw = false
  let facets = 0
  let vertices = 0
  eachLine(bytes, 'stl', (line) => {
    const n = line.length
    let i = 0
    while (i < n && isSpace(line[i])) i++
    if (i >= n) return
    const c = line[i] | 0x20 // lowercase ASCII letters
    if (c === 0x66 /* f */) {
      // "facet normal ..." (not "endfacet", which starts with 'e')
      if (n - i >= 5 && decodeText(line.subarray(i, i + 5)).toLowerCase() === 'facet') facets++
    } else if (c === 0x76 /* v */) {
      if (n - i >= 6 && decodeText(line.subarray(i, i + 6)).toLowerCase() === 'vertex') {
        const vals: number[] = []
        let p = i + 6
        while (vals.length < 3) {
          while (p < n && isSpace(line[p])) p++
          if (p >= n) break
          const s = p
          while (p < n && !isSpace(line[p])) p++
          vals.push(parseNumber(line, s, p))
        }
        if (vals.length === 3 && vals.every(Number.isFinite)) {
          vertices++
          saw = true
          for (let a = 0; a < 3; a++) {
            if (vals[a] < min[a]) min[a] = vals[a]
            if (vals[a] > max[a]) max[a] = vals[a]
          }
        }
      }
    }
  })
  if (facets === 0) throw new MeshParseError('stl', 'no facets found')
  return { format: 'ascii', triangles: facets, vertices, bounds: saw ? { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] } : null }
}
