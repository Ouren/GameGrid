// Wavefront OBJ scanner: our own line parser (plain-text geometry, no code files involved).
// Counts and bounds only; it never builds geometry. Unknown or malformed lines are ignored.
// Input is untrusted: lines are length-capped and every loop is linear in the byte length.

import { decodeText, eachLine, isSpace, MESH_LIMITS, parseNumber } from './errors'

export interface ObjScan {
  vertices: number
  /** `f` lines. */
  faces: number
  /** A face of n vertices gives n-2 triangles (a triangle fan, like most loaders). */
  triangles: number
  objects: number
  groups: number
  /** Distinct `usemtl` names, capped at MESH_LIMITS.names. */
  usedMaterials: string[]
  /** Distinct names seen; not limited by the stored list, saturates at MESH_LIMITS.distinctNames. */
  usedMaterialCount: number
  /** `mtllib` references, in file order, at most 16. */
  mtllibs: string[]
  /** Min/max of the `v` lines (all of them, referenced or not); null when there are none. */
  bounds: { min: [number, number, number]; max: [number, number, number] } | null
}

export function scanObj(bytes: Uint8Array): ObjScan {
  const out: ObjScan = { vertices: 0, faces: 0, triangles: 0, objects: 0, groups: 0, usedMaterials: [], usedMaterialCount: 0, mtllibs: [], bounds: null }
  const seenMat = new Set<string>()
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  let sawBounds = false

  eachLine(bytes, 'obj', (line) => {
    const n = line.length
    let i = 0
    while (i < n && isSpace(line[i])) i++
    if (i >= n) return
    const c = line[i]
    if (c === 0x23) return // '#'
    let k = i
    while (k < n && !isSpace(line[k])) k++
    const kwLen = k - i
    if (kwLen === 1 && c === 0x76) {
      // v x y z [w | r g b]
      const vals: number[] = []
      let p = k
      while (vals.length < 3) {
        while (p < n && isSpace(line[p])) p++
        if (p >= n) break
        const s = p
        while (p < n && !isSpace(line[p])) p++
        vals.push(parseNumber(line, s, p))
      }
      if (vals.length === 3 && vals.every(Number.isFinite)) {
        out.vertices++
        sawBounds = true
        for (let a = 0; a < 3; a++) {
          if (vals[a] < min[a]) min[a] = vals[a]
          if (vals[a] > max[a]) max[a] = vals[a]
        }
      }
    } else if (kwLen === 1 && c === 0x66) {
      let tokens = 0
      let p = k
      while (p < n) {
        while (p < n && isSpace(line[p])) p++
        if (p >= n) break
        tokens++
        while (p < n && !isSpace(line[p])) p++
      }
      if (tokens > 0) out.faces++
      if (tokens >= 3) out.triangles += tokens - 2
    } else if (kwLen === 1 && c === 0x6f) out.objects++
    else if (kwLen === 1 && c === 0x67) out.groups++
    else if (kwLen === 6 && decodeText(line.subarray(i, k)) === 'usemtl') {
      const name = rest(line, k)
      if (name && !seenMat.has(name) && seenMat.size < MESH_LIMITS.distinctNames) {
        seenMat.add(name)
        if (out.usedMaterials.length < MESH_LIMITS.names) out.usedMaterials.push(name)
      }
    } else if (kwLen === 6 && decodeText(line.subarray(i, k)) === 'mtllib') {
      const name = rest(line, k)
      if (name && out.mtllibs.length < 16 && !out.mtllibs.includes(name)) out.mtllibs.push(name)
    }
  })
  out.usedMaterialCount = seenMat.size
  if (sawBounds) out.bounds = { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] }
  return out
}

/** The rest of the line after the keyword, trimmed, capped. */
function rest(line: Uint8Array, from: number): string {
  let s = from
  let e = line.length
  while (s < e && isSpace(line[s])) s++
  while (e > s && isSpace(line[e - 1])) e--
  return decodeText(line.subarray(s, Math.min(e, s + 1024)))
}
