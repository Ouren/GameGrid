/**
 * Server-side preview source builder for Godot materials (.tres / .material).
 * Resolves texture slots from stored `godot` metadata AND `file-references` (so textures moved
 * outside Godot and matched by uid:// still load cleanly). Never touches fs or imports three.js.
 */
import type { Payload } from 'payload'

import type {
  GodotCanvasMaterialData,
  GodotMaterialData,
  GodotPbrMaterialData,
  GodotSkyMaterialData,
  MaterialTexRef,
} from '@/engine/godot/material'
import { usesOf } from '@/model/references'
import { BROWSER_IMAGE_EXTS, DECODED_IMAGE_EXTS, HDR_IMAGE_EXTS } from '@/engine/image/exts'

import type { MaterialSource, PreviewSource } from './types'

type Id = string | number
interface FileRow {
  id: Id
  name: string
  ext?: string | null
  class: string
  status: string
}

const rawUrl = (id: Id) => `/files/${id}/raw`
/** The browser's own formats from /raw; TGA, DDS, PCX, BMP and TIFF as a PNG decoded by /files/:id/image. */
const textureUrl = (id: Id, ext: string) => (DECODED_IMAGE_EXTS.has(ext) ? `/files/${id}/image` : rawUrl(id))
const extOf = (f: { name: string; ext?: string | null }) => (f.ext ?? f.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Resolves Godot ext_resource texture refs to app /files/:id/raw URLs via path and uid:// references. */
export async function resolveGodotTextureMap(
  payload: Payload,
  fileId: Id,
  extResources: Record<string, unknown>[],
  slots: { slot: string; ref: MaterialTexRef | undefined }[],
): Promise<{
  textures: MaterialSource['textures']
  missingSlots: MaterialSource['missingSlots']
}> {
  const textures: MaterialSource['textures'] = {}
  const missingSlots: MaterialSource['missingSlots'] = []

  const extNeeded = slots.filter((s): s is { slot: string; ref: Extract<MaterialTexRef, { kind: 'ext' }> } => s.ref?.kind === 'ext')
  const byPath = new Map<string, Id>()
  const byUid = new Map<string, Id>()

  // 1. Direct path-resolved IDs from godot analyzer metadata.
  for (const e of extResources) {
    if (typeof e.path === 'string' && (typeof e.fileRecordId === 'string' || typeof e.fileRecordId === 'number')) {
      byPath.set(e.path, e.fileRecordId)
      if (typeof e.uid === 'string') byUid.set(e.uid, e.fileRecordId)
    }
  }

  // 2. Also consult file-references (resolves uid:// moves and case-insensitive matches!).
  if (extNeeded.length > 0) {
    const uses = await usesOf(payload, String(fileId), { limit: 200 }).catch(() => [])
    for (const u of uses) {
      if (!u.target || u.target.status !== 'present') continue
      if (u.targetKey) byUid.set(u.targetKey, u.target.id)
      if (u.targetPath) byPath.set(`res://${u.targetPath}`, u.target.id)
    }
  }

  // Batch load candidate file records to verify present, non-code, and browser-decodable image extension.
  const candidateIds = new Set<Id>()
  for (const { ref } of extNeeded) {
    const id = byPath.get(ref.path) ?? (ref.uid ? byUid.get(ref.uid) : undefined)
    if (id !== undefined) candidateIds.add(id)
  }
  const filesById = new Map<string, FileRow>()
  if (candidateIds.size > 0) {
    const idList = [...candidateIds].slice(0, 200)
    const res = await payload.find({
      collection: 'files',
      where: { id: { in: idList } },
      depth: 0,
      limit: idList.length,
      pagination: false,
      overrideAccess: true,
    })
    for (const d of res.docs as unknown as FileRow[]) filesById.set(String(d.id), d)
  }

  for (const { slot, ref } of slots) {
    if (!ref) continue
    if (ref.kind === 'procedural') {
      textures[slot] = { procedural: ref.texture }
      continue
    }
    const id = byPath.get(ref.path) ?? (ref.uid ? byUid.get(ref.uid) : undefined)
    const doc = id !== undefined ? filesById.get(String(id)) : undefined
    if (!doc || doc.status !== 'present' || doc.class === 'code') {
      missingSlots.push({ slot, rawPath: ref.path, reason: 'file not found in indexed folder' })
      continue
    }
    const ext = extOf(doc)
    if (slot === 'panorama' && HDR_IMAGE_EXTS.has(ext)) {
      textures[slot] = { url: rawUrl(doc.id), rawPath: ref.path }
      continue
    }
    if (!BROWSER_IMAGE_EXTS.has(ext) && !DECODED_IMAGE_EXTS.has(ext)) {
      missingSlots.push({ slot, rawPath: ref.path, reason: `.${ext || 'unknown'} textures cannot be decoded in the browser` })
      continue
    }
    textures[slot] = { url: textureUrl(doc.id, ext), rawPath: ref.path }
  }

  return { textures, missingSlots }
}

/** Copies a Godot PBR material payload with neutral `hasAlbedoTexture` flag for shared Three.js builders. */
export function withNeutralPbrFlags(pbr: GodotPbrMaterialData): GodotPbrMaterialData {
  return pbr.albedoTexture && !pbr.hasAlbedoTexture ? { ...pbr, hasAlbedoTexture: true } : pbr
}

/** Builds an engine-neutral `material` PreviewSource (`engine: 'godot'`) for PBR/Canvas/Sky materials, or null if not one. */
export async function godotMaterialSource(
  payload: Payload,
  file: FileRow,
  meta: Record<string, unknown>,
): Promise<PreviewSource | null> {
  const mat = meta.material as GodotMaterialData | undefined
  if (!isObj(mat) || typeof mat.materialType !== 'string') return null

  if (mat.materialType === 'VisualShader' || mat.materialType === 'FogMaterial' || mat.materialType === 'ParticleProcessMaterial') {
    return { kind: 'none', reason: mat.reason || `${mat.materialType} is not previewable in the browser` }
  }
  if (mat.materialType === 'ShaderMaterial') {
    return null // Handled by godotShaderSource (Phase 5)
  }

  const ext = Array.isArray(meta.extResources) ? meta.extResources.filter(isObj) : []
  const slots: { slot: string; ref: MaterialTexRef | undefined }[] = []
  let resolvedMaterial: GodotPbrMaterialData | GodotCanvasMaterialData | GodotSkyMaterialData =
    mat as GodotPbrMaterialData | GodotCanvasMaterialData | GodotSkyMaterialData

  if (mat.materialType === 'StandardMaterial3D' || mat.materialType === 'ORMMaterial3D') {
    const pbr = mat as GodotPbrMaterialData
    resolvedMaterial = withNeutralPbrFlags(pbr)
    slots.push(
      { slot: 'albedo', ref: pbr.albedoTexture },
      { slot: 'orm', ref: pbr.ormTexture },
      { slot: 'metallic', ref: pbr.metallicTexture },
      { slot: 'roughness', ref: pbr.roughnessTexture },
      { slot: 'normal', ref: pbr.normalTexture },
      { slot: 'emission', ref: pbr.emissionTexture },
      { slot: 'ao', ref: pbr.aoTexture },
      { slot: 'clearcoat', ref: pbr.clearcoatTexture },
    )
  } else if (mat.materialType === 'PanoramaSkyMaterial') {
    slots.push({ slot: 'panorama', ref: (mat as GodotSkyMaterialData).panoramaTexture })
  }

  const { textures, missingSlots } = await resolveGodotTextureMap(payload, file.id, ext, slots)
  return {
    kind: 'material',
    engine: 'godot',
    fileRecordId: file.id,
    material: resolvedMaterial,
    textures,
    missingSlots,
  }
}
