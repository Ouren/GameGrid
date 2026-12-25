/**
 * Bounded glTF / GLB extension guards & lazy decoder setup (`EXT_meshopt_compression`,
 * `KHR_draco_mesh_compression`, and `KHR_texture_basisu`).
 * Parses the glTF JSON header once per file and rejects oversized compressed payloads before
 * spawning any WASM decoder workers.
 */
import * as THREE from 'three'
import type { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import type { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import type { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js'

export const MAX_MESHOPT_DECODED_BYTES = 256 * 1024 * 1024
export const MAX_DRACO_VERTICES = 10_000_000
export const MAX_DRACO_INDICES = 30_000_000
export const MAX_DRACO_COMPRESSED_BYTES = 128 * 1024 * 1024

const MAX_JSON_BYTES = 64 * 1024 * 1024
const GLB_MAGIC = 0x46546c67
const CHUNK_JSON = 0x4e4f534a

const DRACO_DECODER_PATHS = {
  js: '/decoders/draco/gltf/draco_wasm_wrapper.js',
  wasm: '/decoders/draco/gltf/draco_decoder.wasm',
} as const

const BASIS_TRANSCODER_PATH = '/decoders/basis/'
const DECODER_WORKER_LIMIT = 2

type JsonObj = Record<string, unknown>
const isObj = (v: unknown): v is JsonObj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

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

function hasExtensionDeclared(json: JsonObj, name: string): boolean {
  return (
    (Array.isArray(json.extensionsUsed) && json.extensionsUsed.includes(name)) ||
    (Array.isArray(json.extensionsRequired) && json.extensionsRequired.includes(name))
  )
}

function inspectMeshoptJson(json: JsonObj): { usesMeshopt: boolean; decodedBytes: number } {
  let usesMeshopt = hasExtensionDeclared(json, 'EXT_meshopt_compression')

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
      if (!isNonNegInt(elemCount)) {
        throw new Error('EXT_meshopt_compression bufferView has invalid count')
      }
      if (!isNonNegInt(byteStride) || (elemCount > 0 && byteStride <= 0)) {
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

function inspectDracoJson(json: JsonObj): { usesDraco: boolean; vertices: number; indices: number; compressedBytes: number } {
  let usesDraco = hasExtensionDeclared(json, 'KHR_draco_mesh_compression')
  const accessors = Array.isArray(json.accessors) ? json.accessors : []
  const bufferViews = Array.isArray(json.bufferViews) ? json.bufferViews : []
  const meshes = Array.isArray(json.meshes) ? json.meshes : []
  const seenBufferViews = new Set<number>()

  let vertices = 0
  let indices = 0
  let compressedBytes = 0

  const accessorCount = (idx: unknown): number => {
    if (!isNonNegInt(idx)) return 0
    const acc = accessors[idx]
    return isObj(acc) && isNonNegInt(acc.count) ? acc.count : 0
  }

  for (const mesh of meshes) {
    if (!isObj(mesh) || !Array.isArray(mesh.primitives)) continue
    for (const prim of mesh.primitives) {
      if (!isObj(prim) || !isObj(prim.extensions) || !isObj(prim.extensions.KHR_draco_mesh_compression)) continue
      usesDraco = true
      const draco = prim.extensions.KHR_draco_mesh_compression
      const bvIdx = draco.bufferView
      if (!isNonNegInt(bvIdx) || bvIdx >= bufferViews.length || !isObj(bufferViews[bvIdx])) {
        throw new Error('KHR_draco_mesh_compression primitive has invalid bufferView index')
      }
      const bv = bufferViews[bvIdx] as JsonObj
      if (!isNonNegInt(bv.byteLength)) {
        throw new Error('KHR_draco_mesh_compression bufferView has invalid byteLength')
      }
      if (!seenBufferViews.has(bvIdx)) {
        seenBufferViews.add(bvIdx)
        compressedBytes += bv.byteLength
        if (!Number.isSafeInteger(compressedBytes) || compressedBytes > MAX_DRACO_COMPRESSED_BYTES) {
          throw new Error('KHR_draco_mesh_compression compressed payload exceeds the 128 MiB cap')
        }
      }
      const attrs = isObj(prim.attributes) ? prim.attributes : {}
      vertices += accessorCount(attrs.POSITION)
      if (vertices > MAX_DRACO_VERTICES) {
        throw new Error(`KHR_draco_mesh_compression vertex count exceeds the ${MAX_DRACO_VERTICES.toLocaleString()} cap`)
      }
      if (prim.indices !== undefined) {
        indices += accessorCount(prim.indices)
        if (indices > MAX_DRACO_INDICES) {
          throw new Error(`KHR_draco_mesh_compression index count exceeds the ${MAX_DRACO_INDICES.toLocaleString()} cap`)
        }
      }
    }
  }

  return { usesDraco, vertices, indices, compressedBytes }
}

function inspectBasisuJson(json: JsonObj): { usesBasisu: boolean } {
  if (hasExtensionDeclared(json, 'KHR_texture_basisu')) return { usesBasisu: true }
  if (Array.isArray(json.textures)) {
    for (const tex of json.textures) {
      if (isObj(tex) && isObj(tex.extensions) && isObj(tex.extensions.KHR_texture_basisu)) {
        return { usesBasisu: true }
      }
    }
  }
  return { usesBasisu: false }
}

export function inspectMeshoptGltf(data: ArrayBuffer): { usesMeshopt: boolean; decodedBytes: number } {
  const json = extractGltfJson(data)
  if (!json) return { usesMeshopt: false, decodedBytes: 0 }
  return inspectMeshoptJson(json)
}

export function inspectDracoGltf(data: ArrayBuffer): { usesDraco: boolean; vertices: number; indices: number; compressedBytes: number } {
  const json = extractGltfJson(data)
  if (!json) return { usesDraco: false, vertices: 0, indices: 0, compressedBytes: 0 }
  return inspectDracoJson(json)
}

export function inspectBasisuGltf(data: ArrayBuffer): { usesBasisu: boolean } {
  const json = extractGltfJson(data)
  if (!json) return { usesBasisu: false }
  return inspectBasisuJson(json)
}

let sharedDraco: DRACOLoader | null = null
let sharedDracoPromise: Promise<DRACOLoader> | null = null
let sharedKtx2: KTX2Loader | null = null
let sharedKtx2Promise: Promise<KTX2Loader> | null = null

/**
 * Returns a reusable module-level `DRACOLoader` using a plain default `LoadingManager` so model
 * URL modifiers never rewrite `/decoders/draco/gltf/*` to `data:,`.
 */
export async function getSharedDracoLoader(): Promise<DRACOLoader> {
  if (sharedDraco) return sharedDraco
  if (!sharedDracoPromise) {
    sharedDracoPromise = import('three/examples/jsm/loaders/DRACOLoader.js')
      .then(({ DRACOLoader }) => {
        const loader = new DRACOLoader()
        loader.setDecoderPath({ js: DRACO_DECODER_PATHS.js, wasm: DRACO_DECODER_PATHS.wasm })
        loader.setWorkerLimit(DECODER_WORKER_LIMIT)
        sharedDraco = loader
        return loader
      })
      .catch((err) => {
        sharedDracoPromise = null
        throw err
      })
  }
  return sharedDracoPromise
}

/**
 * Returns a reusable module-level `KTX2Loader` using a plain default `LoadingManager` so model
 * URL modifiers never rewrite `/decoders/basis/*` to `data:,`. Runs a one-time throwaway 1x1
 * WebGL capability probe when no active renderer is provided.
 */
export async function getSharedKtx2Loader(renderer?: THREE.WebGLRenderer): Promise<KTX2Loader> {
  if (sharedKtx2) return sharedKtx2
  if (!sharedKtx2Promise) {
    sharedKtx2Promise = import('three/examples/jsm/loaders/KTX2Loader.js')
      .then(({ KTX2Loader }) => {
        const loader = new KTX2Loader()
        loader.setTranscoderPath(BASIS_TRANSCODER_PATH)
        loader.setWorkerLimit(DECODER_WORKER_LIMIT)
        if (renderer) {
          loader.detectSupport(renderer)
        } else {
          const canvas = document.createElement('canvas')
          canvas.width = 1
          canvas.height = 1
          const probe = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'low-power' })
          try {
            loader.detectSupport(probe)
          } finally {
            probe.dispose()
            probe.forceContextLoss()
          }
        }
        sharedKtx2 = loader
        return loader
      })
      .catch((err) => {
        sharedKtx2Promise = null
        throw err
      })
  }
  return sharedKtx2Promise
}

/** Disposes shared Draco/KTX2 decoder worker pools (for test cleanup or shutdown). */
export function disposeSharedGltfDecoders(): void {
  sharedDraco?.dispose()
  sharedDraco = null
  sharedDracoPromise = null
  sharedKtx2?.dispose()
  sharedKtx2 = null
  sharedKtx2Promise = null
}

/** Lazily attaches `three`'s inline-WASM MeshoptDecoder only when the glTF/GLB uses EXT_meshopt_compression. */
export async function attachMeshoptIfNeeded(loader: GLTFLoader, data: ArrayBuffer): Promise<void> {
  const { usesMeshopt } = inspectMeshoptGltf(data)
  if (!usesMeshopt) return
  const { MeshoptDecoder } = await import('three/examples/jsm/libs/meshopt_decoder.module.js')
  await MeshoptDecoder.ready
  loader.setMeshoptDecoder(MeshoptDecoder)
}

/**
 * Single-pass glTF extension guard and lazy decoder attachment for meshopt, Draco, and BasisU/KTX2.
 * Throws before decoding if any meshopt or Draco safety cap is exceeded.
 */
export async function attachGltfDecodersIfNeeded(
  loader: GLTFLoader,
  data: ArrayBuffer,
  renderer?: THREE.WebGLRenderer,
): Promise<void> {
  const json = extractGltfJson(data)
  if (!json) return
  const { usesMeshopt } = inspectMeshoptJson(json)
  const { usesDraco } = inspectDracoJson(json)
  const { usesBasisu } = inspectBasisuJson(json)

  const tasks: Promise<void>[] = []
  if (usesMeshopt) {
    tasks.push(
      import('three/examples/jsm/libs/meshopt_decoder.module.js').then(async ({ MeshoptDecoder }) => {
        await MeshoptDecoder.ready
        loader.setMeshoptDecoder(MeshoptDecoder)
      }),
    )
  }
  if (usesDraco) {
    tasks.push(
      getSharedDracoLoader().then((draco) => {
        loader.setDRACOLoader(draco)
      }),
    )
  }
  if (usesBasisu) {
    tasks.push(
      getSharedKtx2Loader(renderer).then((ktx2) => {
        loader.setKTX2Loader(ktx2)
      }),
    )
  }
  if (tasks.length > 0) await Promise.all(tasks)
}
