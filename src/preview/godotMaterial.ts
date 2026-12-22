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
import { createGodotRefResolver, type GodotRefResolver } from './godotRefs'
import type { MaterialSource, PreviewSource } from './types'

type Id = string | number
interface FileRow {
  id: Id
  name: string
  ext?: string | null
  class: string
  status: string
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Returns all resolvable PBR texture slots for a Godot StandardMaterial3D / ORMMaterial3D. */
export function godotPbrTextureSlots(pbr: GodotPbrMaterialData): { slot: string; ref: MaterialTexRef | undefined }[] {
  return [
    { slot: 'albedo', ref: pbr.albedoTexture },
    { slot: 'orm', ref: pbr.ormTexture },
    { slot: 'metallic', ref: pbr.metallicTexture },
    { slot: 'roughness', ref: pbr.roughnessTexture },
    { slot: 'normal', ref: pbr.normalTexture },
    { slot: 'emission', ref: pbr.emissionTexture },
    { slot: 'ao', ref: pbr.aoTexture },
    { slot: 'clearcoat', ref: pbr.clearcoatTexture },
    { slot: 'height', ref: pbr.heightTexture },
    { slot: 'transmission', ref: pbr.refractionTexture },
    { slot: 'anisotropy', ref: pbr.anisotropyTexture },
    { slot: 'detailAlbedo', ref: pbr.detailAlbedoTexture },
    { slot: 'detailMask', ref: pbr.detailMaskTexture },
    { slot: 'detailNormal', ref: pbr.detailNormalTexture },
  ]
}

/** Resolves Godot ext_resource texture refs to app /files/:id/raw URLs via path and uid:// references. */
export async function resolveGodotTextureMap(
  payload: Payload,
  fileId: Id,
  extResources: Record<string, unknown>[],
  slots: { slot: string; ref: MaterialTexRef | undefined }[],
  resolver?: GodotRefResolver,
): Promise<{
  textures: MaterialSource['textures']
  missingSlots: MaterialSource['missingSlots']
}> {
  const textures: MaterialSource['textures'] = {}
  const missingSlots: MaterialSource['missingSlots'] = []
  const activeResolver = resolver ?? createGodotRefResolver(payload)

  for (const { slot, ref } of slots) {
    if (!ref) continue
    if (ref.kind === 'procedural') {
      textures[slot] = { procedural: ref.texture }
      continue
    }
    const res = await activeResolver.resolveTextureRef(fileId, extResources, ref, {
      allowHdr: slot === 'panorama',
    })
    if ('reason' in res) {
      missingSlots.push({ slot, rawPath: ref.path, reason: res.reason })
      continue
    }
    textures[slot] = { url: res.url, rawPath: ref.path }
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
  resolver?: GodotRefResolver,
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
    slots.push(...godotPbrTextureSlots(pbr))
  } else if (mat.materialType === 'PanoramaSkyMaterial') {
    slots.push({ slot: 'panorama', ref: (mat as GodotSkyMaterialData).panoramaTexture })
  }

  const { textures, missingSlots } = await resolveGodotTextureMap(payload, file.id, ext, slots, resolver)
  return {
    kind: 'material',
    engine: 'godot',
    fileRecordId: file.id,
    material: resolvedMaterial,
    textures,
    missingSlots,
  }
}
