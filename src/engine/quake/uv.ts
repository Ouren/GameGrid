/**
 * Texture coordinates of one face (docs/engines/quake.md §2.4). Computed in float64 from map
 * coordinates (not re-centred), divided by the texture size, then shifted by a whole number per face
 * so the float32 values stay small.
 *
 * Valve 220 faces use their explicit axes. Standard faces get a DELIBERATE PLACEHOLDER, not an engine
 * rule: a plain projection along the dominant normal axis that ignores rotation. It must be shown as
 * approximate.
 */
import { FACE_VALVE, TEXTURING, TEXTURING_STRIDE, type QuakeMap } from './types'

/** s = dot(point, U) + uShift and t = dot(point, V) + vShift, in texels, with the scales in U and V. */
interface Projection {
  ux: number
  uy: number
  uz: number
  uScale: number
  uShift: number
  vx: number
  vy: number
  vz: number
  vScale: number
  vShift: number
}

const projection: Projection = {
  ux: 0,
  uy: 0,
  uz: 0,
  uScale: 1,
  uShift: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  vScale: 1,
  vShift: 0,
}

/** Fills `projection` for one face. False when its numbers cannot be used. */
function readProjection(map: QuakeMap, face: number, nx: number, ny: number, nz: number): boolean {
  const data = map.faceTexturing
  const base = face * TEXTURING_STRIDE
  const p = projection
  const xScale = data[base + TEXTURING.xScale]!
  const yScale = data[base + TEXTURING.yScale]!
  p.uShift = data[base + TEXTURING.uOffset]!
  p.vShift = data[base + TEXTURING.vOffset]!
  if (!Number.isFinite(xScale) || !Number.isFinite(yScale) || !Number.isFinite(p.uShift) || !Number.isFinite(p.vShift)) {
    return false
  }
  p.uScale = xScale === 0 ? 1 : xScale
  p.vScale = yScale === 0 ? 1 : yScale

  if (map.faceKind[face] === FACE_VALVE) {
    // Rotation is already part of the axes, and the axes are not normalised.
    p.ux = data[base + TEXTURING.uAxis]!
    p.uy = data[base + TEXTURING.uAxis + 1]!
    p.uz = data[base + TEXTURING.uAxis + 2]!
    p.vx = data[base + TEXTURING.vAxis]!
    p.vy = data[base + TEXTURING.vAxis + 1]!
    p.vz = data[base + TEXTURING.vAxis + 2]!
    if (!Number.isFinite(p.ux) || !Number.isFinite(p.uy) || !Number.isFinite(p.uz)) return false
    if (!Number.isFinite(p.vx) || !Number.isFinite(p.vy) || !Number.isFinite(p.vz)) return false
    return !(p.ux === 0 && p.uy === 0 && p.uz === 0) && !(p.vx === 0 && p.vy === 0 && p.vz === 0)
  }

  // Placeholder. Ties go to Z, then X, then Y. The second coordinate is negated because texture rows
  // run downward.
  const ax = Math.abs(nx)
  const ay = Math.abs(ny)
  const az = Math.abs(nz)
  p.ux = p.uy = p.uz = p.vx = p.vy = p.vz = 0
  if (az >= ax && az >= ay) {
    p.ux = 1
    p.vy = -1
  } else if (ax >= ay) {
    p.uy = 1
    p.vz = -1
  } else {
    p.ux = 1
    p.vz = -1
  }
  return true
}

/** Scratch for one face's coordinates before the shift. */
let scratch = new Float64Array(64)

/**
 * Writes `count` UV pairs to `out` from `outOffset`, for the polygon whose x y z triples are in
 * `points` from vertex `first`. The face's outward unit normal is `nx ny nz`. Returns false, leaving
 * zeros, when the face's texturing numbers or the results are unusable.
 */
export function writeFaceUvs(
  map: QuakeMap,
  face: number,
  nx: number,
  ny: number,
  nz: number,
  points: Float64Array,
  first: number,
  count: number,
  width: number,
  height: number,
  out: Float32Array,
  outOffset: number,
): boolean {
  const end = outOffset + count * 2
  if (!readProjection(map, face, nx, ny, nz)) {
    out.fill(0, outOffset, end)
    return false
  }
  if (scratch.length < count * 2) scratch = new Float64Array(count * 4)

  const p = projection
  let minU = Infinity
  let minV = Infinity
  for (let i = 0; i < count; i++) {
    const at = (first + i) * 3
    const x = points[at]!
    const y = points[at + 1]!
    const z = points[at + 2]!
    const u = ((x * p.ux + y * p.uy + z * p.uz) / p.uScale + p.uShift) / width
    const v = ((x * p.vx + y * p.vy + z * p.vz) / p.vScale + p.vShift) / height
    if (!Number.isFinite(u) || !Number.isFinite(v)) {
      out.fill(0, outOffset, end)
      return false
    }
    scratch[i * 2] = u
    scratch[i * 2 + 1] = v
    if (u < minU) minU = u
    if (v < minV) minV = v
  }

  const shiftU = Math.floor(minU)
  const shiftV = Math.floor(minV)
  for (let i = 0; i < count * 2; i += 2) {
    const u = Math.fround(scratch[i]! - shiftU)
    const v = Math.fround(scratch[i + 1]! - shiftV)
    // A spread too wide for float32 would become infinite.
    if (!Number.isFinite(u) || !Number.isFinite(v)) {
      out.fill(0, outOffset, end)
      return false
    }
    out[outOffset + i] = u
    out[outOffset + i + 1] = v
  }
  return true
}
