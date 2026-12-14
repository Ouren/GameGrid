/**
 * Bounded EXT_meshopt_compression guard & lazy decoder setup for glTF / GLB previews.
 * Checks decoded buffer sizes before handing a meshopt-compressed glTF to GLTFLoader.
 */
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

export const MAX_MESHOPT_DECODED_BYTES = 256 * 1024 * 1024
const MAX_JSON_BYTES = 64 * 1024 * 1024
const GLB_MAGIC = 0x46546c67
const CHUNK_JSON = 0x4e4f534a

type JsonObj = Record<string, unknown>
const isObj = (v: unknown): v is JsonObj => typeof v === 'object' && v !== null && !Array.isArray(v)

function extractGltfJson(data: ArrayBuffer): JsonObj | null {
  if (data.byteLength < 2) return null
  const dv = new DataView(data)
  if (data.byteLength >= 20 && dv.getUint32(0, true) === GLB_MAGIC) {
    const chunkLen = dv.getUint32(12, true)
    const chunkType = dv.getUint32(16, true)
    if (chunkType !== CHUNK_JSON || chunkLen > MAX_JSON_BYTES || 20 + chunkLen > data.byteLength) return null
    try {
      const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(data, 20, chunkLen)))
      return isObj(parsed) ? parsed : null
    } catch {
      return null
    }
  }
  if (data.byteLength > MAX_JSON_BYTES) return null
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(data)))
    return isObj(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function inspectMeshoptGltf(data: ArrayBuffer): { usesMeshopt: boolean; decodedBytes: number } {
  const json = extractGltfJson(data)
  if (!json) return { usesMeshopt: false, decodedBytes: 0 }

  let usesMeshopt =
    (Array.isArray(json.extensionsUsed) && json.extensionsUsed.includes('EXT_meshopt_compression')) ||
    (Array.isArray(json.extensionsRequired) && json.extensionsRequired.includes('EXT_meshopt_compression'))

  if (Array.isArray(json.buffers)) {
    for (const buf of json.buffers) {
      if (!isObj(buf) || !isObj(buf.extensions) || !isObj(buf.extensions.EXT_meshopt_compression)) continue
      if (buf.extensions.EXT_meshopt_compression.fallback === true) {
        usesMeshopt = true
        if (typeof buf.byteLength === 'number' && (!Number.isSafeInteger(buf.byteLength) || buf.byteLength < 0 || buf.byteLength > MAX_MESHOPT_DECODED_BYTES)) {
          throw new Error('EXT_meshopt_compression fallback buffer exceeds the 256 MiB cap')
        }
      }
    }
  }

  let decodedBytes = 0
  if (Array.isArray(json.bufferViews)) {
    for (const bv of json.bufferViews) {
      if (!isObj(bv) || !isObj(bv.extensions) || !isObj(bv.extensions.EXT_meshopt_compression)) continue
      usesMeshopt = true
      const ext = bv.extensions.EXT_meshopt_compression
      const elemCount = ext.count
      const byteStride = ext.byteStride
      if (typeof elemCount !== 'number' || !Number.isInteger(elemCount) || elemCount < 0) {
        throw new Error('EXT_meshopt_compression bufferView has invalid count')
      }
      if (typeof byteStride !== 'number' || !Number.isInteger(byteStride) || (elemCount > 0 && byteStride <= 0) || byteStride < 0) {
        throw new Error('EXT_meshopt_compression bufferView has invalid byteStride')
      }
      const decoded = elemCount * byteStride
      if (!Number.isSafeInteger(decoded) || decodedBytes + decoded > MAX_MESHOPT_DECODED_BYTES) {
        throw new Error('EXT_meshopt_compression decoded size exceeds the 256 MiB cap')
      }
      decodedBytes += decoded
    }
  }

  return { usesMeshopt, decodedBytes }
}

/** Lazily attaches `three`'s inline-WASM MeshoptDecoder only when the glTF/GLB uses EXT_meshopt_compression. */
export async function attachMeshoptIfNeeded(loader: GLTFLoader, data: ArrayBuffer): Promise<void> {
  const { usesMeshopt } = inspectMeshoptGltf(data)
  if (!usesMeshopt) return
  const { MeshoptDecoder } = await import('three/examples/jsm/libs/meshopt_decoder.module.js')
  await MeshoptDecoder.ready
  loader.setMeshoptDecoder(MeshoptDecoder)
}
