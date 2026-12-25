// glTF / GLB analyzer (runbook step 5, contract section 5; area brief docs/areas/3d-files.md).
//
// All bytes come through FileAccess (readBytes / resolveSibling); this file never touches the disk.
// The input is untrusted, so the analyzer reads the glTF JSON and counts straight from it instead of
// building a glTF-Transform Document: that needs no extension decoders (Draco, meshopt), allocates
// nothing proportional to the mesh data, and every loop is bounded by the size of the JSON. Buffers
// are loaded only to verify they exist and are long enough, and to recompute POSITION bounds when
// an accessor has no min/max. Any failure throws a plain Error.

import { glbImportClipNames, MAX_IMPORT_BYTES } from '@/engine/godot/glbImport'
import { parseGlb, summarizeGltfJson } from '@/engine/mesh/gltfHeader'

import { rigIndex } from './gltfRig'
import { resolveRelativeTargetPath } from './relativePath'
import type { ReferenceOut } from './types'

export { parseGlb }

// Structural stand-ins for the contract's FileDoc / FileAccess / Analyzer (src/analysis/types.ts and
// src/storage/fileAccess.ts). They are written to be assignable to those types.
export interface GltfFileDoc {
  id: string | number
  ext?: string | null
  name?: string | null
  relPath?: string | null
}
export interface GltfFileAccess {
  readBytes(fileRecordId: string | number, maxBytes?: number): Promise<Uint8Array>
  resolveSibling(fileRecordId: string | number, ref: string): Promise<{ id: string | number; relPath?: string } | null>
}
export interface GltfAnalysisResult {
  tags: string[]
  metadata: Record<string, unknown>
  references?: ReferenceOut[]
}

export const MAX_FILE_BYTES = 512 * 1024 * 1024
const MAX_JSON_BYTES = 64 * 1024 * 1024
export const MAX_DATA_URI_BYTES = 32 * 1024 * 1024
export const MAX_MESHOPT_DECODED_BYTES = 256 * 1024 * 1024
const MAX_NAMES = 100
const MAX_NAME_LENGTH = 200
export const HIGH_POLY_TRIANGLES = 100_000

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const count = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0)

function fail(msg: string): never {
  throw new Error(`glTF: ${msg}`)
}

function parseGltfJson(bytes: Uint8Array): Json {
  if (bytes.byteLength > MAX_JSON_BYTES) fail('.gltf JSON is too large')
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    fail('.gltf is not valid JSON')
  }
  if (!isObj(parsed)) fail('.gltf JSON is not an object')
  return parsed
}

/** Decoded byte length of a base64 data URI, computed without decoding it. */
function dataUriBytes(uri: string): number {
  const comma = uri.indexOf(',')
  if (comma < 0) fail('malformed data: URI')
  if (!/;base64$/i.test(uri.slice(0, comma))) fail('only base64 data: URIs are supported')
  const b64 = uri.length - comma - 1
  return Math.floor((b64 * 3) / 4)
}

function decodeDataUri(uri: string): Uint8Array {
  if (dataUriBytes(uri) > MAX_DATA_URI_BYTES) fail('data: URI is too large')
  const buf = Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64')
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
}

/** Cheap pre-check; FileAccess.resolveSibling enforces the real boundary again. */
function checkRef(uri: string): void {
  if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) fail(`external or absolute resource refused: ${uri.slice(0, 60)}`)
  let decoded: string
  try {
    decoded = decodeURIComponent(uri)
  } catch {
    fail('resource URI is malformed')
  }
  if (decoded.includes('\0')) fail('resource URI is malformed')
  if (decoded.startsWith('/') || decoded.startsWith('\\') || decoded.startsWith('//')) fail(`absolute resource refused: ${uri.slice(0, 60)}`)
  if (decoded.split(/[\\/]/).includes('..')) fail(`resource leaves the asset folder: ${uri.slice(0, 60)}`)
}

function safeName(v: unknown): string | null {
  return typeof v === 'string' ? v.slice(0, MAX_NAME_LENGTH) : null
}

export const gltfAnalyzer = {
  id: 'gltf',
  // 2: the skeleton and clip index (`rig`), for matching a model with animation files.
  // 3: external buffer and texture reference emission.
  version: 3,
  exts: ['glb', 'gltf'] as const,
  // The Godot `<model>.import` file beside the model names the clips (`rig.godotNames`), so a change to it
  // re-analyzes the model.
  companionExts: ['import'] as const,

  accepts(file: GltfFileDoc): boolean {
    const ext = (file.ext ?? '').toLowerCase().replace(/^\./, '')
    return ext === 'glb' || ext === 'gltf'
  },

  async analyze(ctx: { file: GltfFileDoc; access: GltfFileAccess; signal?: AbortSignal }): Promise<GltfAnalysisResult> {
    const { file, access, signal } = ctx
    const aborted = () => {
      if (signal?.aborted) throw new Error('glTF analysis aborted')
    }
    const ext = (file.ext ?? '').toLowerCase().replace(/^\./, '')
    const raw = await access.readBytes(file.id, MAX_FILE_BYTES)
    if (raw.byteLength > MAX_FILE_BYTES) fail('file exceeds the 512 MiB cap')
    aborted()

    let budget = MAX_FILE_BYTES - raw.byteLength
    const take = (n: number) => {
      budget -= n
      if (budget < 0) fail('assets exceed the 512 MiB cap')
    }

    const isGlb = ext === 'glb'
    const { json, bin } = isGlb ? parseGlb(raw) : { json: parseGltfJson(raw), bin: null }

    const asset = json.asset
    if (!isObj(asset) || typeof asset.version !== 'string' || !asset.version.startsWith('2')) fail('missing or unsupported asset.version (need glTF 2.x)')

    // Buffers: resolve every one and check it is at least as long as declared.
    const buffers = arr(json.buffers)
    const bufferData: (Uint8Array | null)[] = []
    const references: ReferenceOut[] = []
    const seenRefKeys = new Set<string>()
    const addRef = (kind: string, targetPath: string | null) => {
      if (!targetPath) return
      const key = `${kind}\0${targetPath}`
      if (seenRefKeys.has(key)) return
      seenRefKeys.add(key)
      references.push({ kind, targetPath })
    }
    for (let i = 0; i < buffers.length; i++) {
      aborted()
      const b = buffers[i]
      if (!isObj(b)) fail(`buffers[${i}] is not an object`)
      const byteLength = count(b.byteLength)
      if (byteLength === 0) fail(`buffers[${i}].byteLength is missing or invalid`)
      const meshoptFallback =
        isObj(b.extensions) && isObj(b.extensions.EXT_meshopt_compression) && b.extensions.EXT_meshopt_compression.fallback === true
      let data: Uint8Array | null = null
      if (typeof b.uri === 'string') {
        if (b.uri.startsWith('data:')) {
          take(dataUriBytes(b.uri))
          data = decodeDataUri(b.uri)
        } else {
          checkRef(b.uri)
          const doc = await access.resolveSibling(file.id, b.uri)
          if (!doc) fail(`buffers[${i}] refers to a file that is not in the index: ${b.uri.slice(0, 60)}`)
          addRef('buffer', doc.relPath ?? resolveRelativeTargetPath(file.relPath, b.uri))
          data = await access.readBytes(doc.id, Math.min(MAX_FILE_BYTES, Math.max(budget, 0)))
          take(data.byteLength)
        }
      } else if (meshoptFallback) {
        if (byteLength > MAX_MESHOPT_DECODED_BYTES) fail('EXT_meshopt_compression fallback buffer exceeds the 256 MiB cap')
      } else if (isGlb && i === 0 && bin) {
        data = bin
      } else {
        fail(`buffers[${i}] has no data`)
      }
      if (data && data.byteLength < byteLength) fail(`buffers[${i}] is truncated (${data.byteLength} of ${byteLength} bytes)`)
      bufferData.push(data)
    }

    // Images: only confirm the sibling exists; the pixels are never read here.
    const missingImages: string[] = []
    for (const img of arr(json.images)) {
      aborted()
      if (!isObj(img) || typeof img.uri !== 'string') continue
      if (img.uri.startsWith('data:')) {
        take(dataUriBytes(img.uri))
        continue
      }
      checkRef(img.uri)
      const doc = await access.resolveSibling(file.id, img.uri)
      addRef('texture', doc?.relPath ?? resolveRelativeTargetPath(file.relPath, img.uri))
      if (!doc && missingImages.length < MAX_NAMES) missingImages.push(img.uri.slice(0, MAX_NAME_LENGTH))
    }

    const bufferViews = arr(json.bufferViews)
    let usesMeshopt = arr(json.extensionsUsed).includes('EXT_meshopt_compression')
    let meshoptDecodedBytes = 0
    for (let i = 0; i < bufferViews.length; i++) {
      const bv = bufferViews[i]
      if (!isObj(bv) || !isObj(bv.extensions) || !isObj(bv.extensions.EXT_meshopt_compression)) continue
      usesMeshopt = true
      const ext = bv.extensions.EXT_meshopt_compression
      const elemCount = ext.count
      const byteStride = ext.byteStride
      if (typeof elemCount !== 'number' || !Number.isInteger(elemCount) || elemCount < 0) fail(`bufferViews[${i}] has invalid EXT_meshopt_compression.count`)
      if (typeof byteStride !== 'number' || !Number.isInteger(byteStride) || (elemCount > 0 && byteStride <= 0) || byteStride < 0) {
        fail(`bufferViews[${i}] has invalid EXT_meshopt_compression.byteStride`)
      }
      const decoded = elemCount * byteStride
      if (!Number.isSafeInteger(decoded) || meshoptDecodedBytes + decoded > MAX_MESHOPT_DECODED_BYTES) {
        fail('EXT_meshopt_compression decoded size exceeds the 256 MiB cap')
      }
      meshoptDecodedBytes += decoded
    }

    const summary = summarizeGltfJson(json, bufferData, { checkAbort: aborted })
    const usesDraco = summary.usesDraco
    const usesBasisu = summary.usesBasisu
    const animationList = arr(json.animations)
    const animationNames: string[] = []
    for (const a of animationList) {
      const name = isObj(a) ? safeName(a.name) : null
      if (name && animationNames.length < MAX_NAMES) animationNames.push(name)
    }

    const metadata: Record<string, unknown> = {
      animations: summary.animations,
      animationNames,
      skins: summary.skins,
      joints: summary.joints,
      morphTargets: summary.morphTargets,
      materials: summary.materials,
      textures: summary.textures,
      meshes: summary.meshes,
      primitives: summary.primitives,
      vertices: summary.vertices,
      triangles: summary.triangles,
      // Union of POSITION accessor min/max: mesh-local space, node transforms, skinning and morph
      // displacement are not applied. null when no primitive has usable bounds.
      bounds: summary.bounds,
    }
    if (missingImages.length) metadata.missingImages = missingImages
    if (usesMeshopt) metadata.meshopt = true
    if (usesDraco) metadata.draco = true
    if (usesBasisu) metadata.basisu = true
    const rig = rigIndex(json)
    if (rig) {
      // Godot's names for the clips, from the .import file beside the model (best effort: a missing or odd file says nothing).
      if (rig.clips.length > 0 && file.name) {
        try {
          const sibling = await access.resolveSibling(file.id, `${file.name}.import`)
          if (sibling) {
            const names = glbImportClipNames(new TextDecoder().decode(await access.readBytes(sibling.id, MAX_IMPORT_BYTES)))
            if (Object.keys(names).length > 0) rig.godotNames = names
          }
        } catch {
          /* no names, not a failure */
        }
      }
      metadata.rig = rig
    }

    const tags = ['gltf']
    if (summary.animations > 0) tags.push('animated')
    if (summary.skins > 0) tags.push('skinned')
    if (summary.morphTargets > 0) tags.push('morph-targets')
    if (summary.textures > 0) tags.push('textured')
    if (summary.triangles > HIGH_POLY_TRIANGLES) tags.push('high-poly')
    if (usesDraco) tags.push('draco')
    if (usesBasisu) tags.push('ktx2')
    return { tags, metadata, references }
  },
}
