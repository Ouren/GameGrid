/**
 * Pure-JS GLB container parser and glTF 2.0 JSON geometry/rig/material summarizer.
 * Zero `payload`, `references`, `fs`, or native addons — shared by `src/analysis/gltf.ts`
 * and headless `gamegrid-cli`.
 */

export const GLB_MAGIC = 0x46546c67 // 'glTF'
export const GLB_CHUNK_JSON = 0x4e4f534a // 'JSON'
export const GLB_CHUNK_BIN = 0x004e4942 // 'BIN\0'

const MAX_JSON_BYTES = 64 * 1024 * 1024

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0)
const isIndex = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const num3 = (v: unknown): [number, number, number] | null =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
    ? [v[0] as number, v[1] as number, v[2] as number]
    : null

export interface ParsedGlb {
  json: Json
  /** The GLB BIN chunk, when there is one. */
  bin: Uint8Array | null
}

function fail(msg: string): never {
  throw new Error(`glTF: ${msg}`)
}

/** Parses a binary glTF 2.0 (GLB) container into its JSON object and optional BIN chunk. */
export function parseGlb(bytes: Uint8Array): ParsedGlb {
  if (bytes.byteLength < 20) fail('GLB is truncated (shorter than header and first chunk header)')
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (dv.getUint32(0, true) !== GLB_MAGIC) fail('not a GLB (bad magic)')
  if (dv.getUint32(4, true) !== 2) fail('unsupported GLB version (only 2)')
  const total = dv.getUint32(8, true)
  if (total > bytes.byteLength) fail('GLB is truncated (header length exceeds file size)')
  if (total < 20) fail('GLB header length is invalid')
  let offset = 12
  let json: Json | null = null
  let bin: Uint8Array | null = null
  let chunks = 0
  while (offset < total) {
    if (offset + 8 > total) fail('GLB chunk header runs past the end of the file')
    if (++chunks > 16) fail('GLB has too many chunks')
    const len = dv.getUint32(offset, true)
    const type = dv.getUint32(offset + 4, true)
    const start = offset + 8
    if (len > total - start) fail('GLB chunk length runs past the end of the file')
    if (type === GLB_CHUNK_JSON && json === null) {
      if (len > MAX_JSON_BYTES) fail('GLB JSON chunk is too large')
      let parsed: unknown
      try {
        parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start, start + len)))
      } catch {
        fail('GLB JSON chunk is not valid JSON')
      }
      if (!isObj(parsed)) fail('GLB JSON chunk is not an object')
      json = parsed
    } else if (type === GLB_CHUNK_BIN && bin === null) {
      bin = bytes.subarray(start, start + len)
    }
    offset = start + len + ((4 - (len % 4)) % 4)
  }
  if (!json) fail('GLB has no JSON chunk')
  return { json, bin }
}

export interface GltfGeometrySummary {
  meshes: number
  primitives: number
  materials: number
  textures: number
  skins: number
  joints: number
  animations: number
  morphTargets: number
  vertices: number
  triangles: number
  usesDraco: boolean
  usesBasisu: boolean
  bounds: { min: number[]; max: number[] } | null
}

/**
 * Pure geometry, material, skin, animation, and optional local-space bounds summary for a parsed
 * glTF 2.0 JSON document.
 */
export function summarizeGltfJson(
  json: Json,
  bufferData?: ReadonlyArray<Uint8Array | null>,
  opts?: { checkAbort?: () => void },
): GltfGeometrySummary {
  const accessors = arr(json.accessors)
  const bufferViews = arr(json.bufferViews)
  const accessorCount = (idx: unknown): number => {
    if (!isIndex(idx)) return 0
    const a = accessors[idx]
    return isObj(a) ? count(a.count) : 0
  }

  const accessorBounds = (idx: number): { min: number[]; max: number[] } | null => {
    const a = accessors[idx]
    if (!isObj(a)) return null
    const min = num3(a.min)
    const max = num3(a.max)
    if (min && max) return { min, max }
    if (!bufferData) return null
    if (a.type !== 'VEC3' || a.componentType !== 5126 || a.sparse !== undefined || !isIndex(a.bufferView)) return null
    const view = bufferViews[a.bufferView]
    if (!isObj(view) || !isIndex(view.buffer)) return null
    const data = bufferData[view.buffer]
    if (!data) return null
    const n = count(a.count)
    const stride = Math.max(count(view.byteStride), 12)
    const base = count(view.byteOffset) + count(a.byteOffset)
    if (n === 0 || base + (n - 1) * stride + 12 > data.byteLength) return null
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const lo = [Infinity, Infinity, Infinity]
    const hi = [-Infinity, -Infinity, -Infinity]
    for (let v = 0; v < n; v++) {
      for (let c = 0; c < 3; c++) {
        const x = dv.getFloat32(base + v * stride + c * 4, true)
        if (!Number.isFinite(x)) continue // NaN / Infinity never poison the bounds
        if (x < lo[c]) lo[c] = x
        if (x > hi[c]) hi[c] = x
      }
    }
    return lo.every(Number.isFinite) && hi.every(Number.isFinite) ? { min: lo, max: hi } : null
  }

  let usesDraco =
    arr(json.extensionsUsed).includes('KHR_draco_mesh_compression') ||
    arr(json.extensionsRequired).includes('KHR_draco_mesh_compression')
  let usesBasisu =
    arr(json.extensionsUsed).includes('KHR_texture_basisu') ||
    arr(json.extensionsRequired).includes('KHR_texture_basisu')
  for (const tex of arr(json.textures)) {
    if (isObj(tex) && isObj(tex.extensions) && isObj(tex.extensions.KHR_texture_basisu)) {
      usesBasisu = true
      break
    }
  }

  const meshes = arr(json.meshes)
  let primitives = 0
  let vertices = 0
  let triangles = 0
  let morphTargets = 0
  let bMin: number[] | null = null
  let bMax: number[] | null = null

  for (const mesh of meshes) {
    opts?.checkAbort?.()
    if (!isObj(mesh)) continue
    for (const prim of arr(mesh.primitives)) {
      if (!isObj(prim)) continue
      primitives++
      if (isObj(prim.extensions) && isObj(prim.extensions.KHR_draco_mesh_compression)) usesDraco = true
      const attrs = isObj(prim.attributes) ? prim.attributes : {}
      const posIdx = attrs.POSITION
      const vcount = accessorCount(posIdx)
      vertices += vcount
      const mode = prim.mode === undefined ? 4 : prim.mode
      const n = prim.indices !== undefined ? accessorCount(prim.indices) : vcount
      if (mode === 4) triangles += Math.floor(n / 3)
      else if (mode === 5 || mode === 6) triangles += Math.max(n - 2, 0)
      morphTargets = Math.max(morphTargets, arr(prim.targets).length)
      if (isIndex(posIdx)) {
        const b = accessorBounds(posIdx)
        if (b) {
          bMin = bMin ? bMin.map((v, i) => Math.min(v, b.min[i])) : [...b.min]
          bMax = bMax ? bMax.map((v, i) => Math.max(v, b.max[i])) : [...b.max]
        }
      }
    }
  }

  const joints = new Set<number>()
  const skinList = arr(json.skins)
  for (const s of skinList) {
    if (!isObj(s)) continue
    for (const j of arr(s.joints)) if (isIndex(j)) joints.add(j)
  }

  return {
    meshes: meshes.length,
    primitives,
    materials: arr(json.materials).length,
    textures: arr(json.textures).length,
    skins: skinList.length,
    joints: joints.size,
    animations: arr(json.animations).length,
    morphTargets,
    vertices,
    triangles,
    usesDraco,
    usesBasisu,
    bounds: bMin && bMax ? { min: bMin, max: bMax } : null,
  }
}
