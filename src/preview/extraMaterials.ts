/**
 * Server-side 3D Material Ball preview builders for standalone Wavefront `.mtl`, OpenUSD
 * (`.usd`/`.usda`/`.usdc`/`.usdz`), and Blender (`.blend`) files.
 * Reuses the unified `MaterialSource` / `PbrMaterialData` pipeline, `imagePreviewUrl`,
 * `parsePbrTextureName`, and `detectNormalFormat`. Never touches `fs`.
 */
import type { Payload } from 'payload'

import type { MtlMaterialDef } from '@/engine/mesh/mtl'
import { createDefaultPbrMaterial } from '@/engine/scene3d'
import type { UsdMaterialDef } from '@/engine/usd/parse'
import { parsePbrTextureName } from '@/model/pbrSets'
import { usesOf } from '@/model/references'

import { finalizePbrMaterialSource } from './pbrMaterial'
import { imagePreviewUrl, isPreviewableImageExt } from './scene3d'
import type { MaterialSource, PreviewSource } from './types'

type Id = string | number
interface FileRow {
  id: Id
  name: string
  relPath?: string
  ext?: string | null
  class?: string
  status: string
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const extOf = (f: FileRow) => (f.ext || f.name.split('.').pop() || '').replace(/^\./, '').toLowerCase()
const isLoadableImage = (f: FileRow): boolean => isPreviewableImageExt(extOf(f))
const basenameLower = (s: string): string => (s.replace(/\\/g, '/').split('/').pop() ?? s).toLowerCase()

function resolveMappedMaterialTextures(
  primaryMaps: Partial<Record<string, string>> | undefined,
  anyDeclaredMaps: boolean,
  files: readonly FileRow[],
): { textures: MaterialSource['textures']; missingSlots: MaterialSource['missingSlots']; normalName?: string } {
  const textures: MaterialSource['textures'] = {}
  const missingSlots: MaterialSource['missingSlots'] = []
  let normalName: string | undefined

  if (primaryMaps) {
    for (const [slot, rawRef] of Object.entries(primaryMaps)) {
      if (!rawRef) continue
      const match = matchTextureFile(rawRef, files)
      if (!match || !isLoadableImage(match)) {
        missingSlots.push({
          slot,
          rawPath: rawRef,
          reason: !match ? 'texture file not found in project index' : 'format not loadable in browser preview',
        })
        continue
      }
      textures[slot] = { url: imagePreviewUrl(match), rawPath: match.relPath ?? match.name }
      if (slot === 'normal') normalName = match.name
    }
  }

  // Only fall back to PBR filename matching when no material in the file declared explicit maps.
  if (!anyDeclaredMaps && Object.keys(textures).length === 0 && files.length > 0) {
    const cls = classifyLinkedTextures(files)
    Object.assign(textures, cls.textures)
    missingSlots.push(...cls.missingSlots)
    normalName ??= cls.normalName
  }
  return { textures, missingSlots, normalName }
}

/**
 * Classifies linked image files into PBR texture slots using `parsePbrTextureName`.
 * Falls back to assigning the first unmatched loadable image to `albedo`.
 */
function classifyLinkedTextures(files: readonly FileRow[]): {
  textures: MaterialSource['textures']
  missingSlots: MaterialSource['missingSlots']
  hasOrm: boolean
  normalName?: string
  matchedCount: number
} {
  const textures: MaterialSource['textures'] = {}
  const missingSlots: MaterialSource['missingSlots'] = []
  const unmatchedLoadable: FileRow[] = []
  let normalName: string | undefined

  for (const f of files) {
    if (f.status !== 'present' || f.class === 'code') continue
    if (!isLoadableImage(f)) {
      missingSlots.push({
        slot: parsePbrTextureName(f.name)?.channel ?? 'texture',
        rawPath: f.name,
        reason: 'format not loadable in browser preview',
      })
      continue
    }
    const parsed = parsePbrTextureName(f.name)
    if (!parsed) {
      unmatchedLoadable.push(f)
      continue
    }
    const slot = parsed.channel === 'emissive' ? 'emission' : parsed.channel
    if (!textures[slot]) {
      textures[slot] = { url: imagePreviewUrl(f), rawPath: f.relPath ?? f.name }
      if (slot === 'normal') normalName = f.name
    }
  }

  if (!textures.albedo && unmatchedLoadable.length > 0) {
    const first = unmatchedLoadable[0]!
    textures.albedo = { url: imagePreviewUrl(first), rawPath: first.relPath ?? first.name }
  }

  return {
    textures,
    missingSlots,
    hasOrm: Boolean(textures.orm),
    normalName,
    matchedCount: Object.keys(textures).length,
  }
}

const NON_TEXTURE_REF_KINDS = new Set([
  'linked-library',
  'sublayer',
  'payload',
  'usd-reference',
  'mesh',
  'material',
  'scene',
  'prefab',
  'script',
  'include',
  'shader',
])

function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+/g, '/').toLowerCase()
}

function matchTextureFile(rawRef: string, files: readonly FileRow[]): FileRow | undefined {
  const refNorm = normPath(rawRef)
  const exact = files.find((f) => normPath(f.relPath ?? f.name) === refNorm)
  if (exact) return exact
  const suffix = `/${refNorm}`
  const bySuffix = files.find((f) => {
    const rel = normPath(f.relPath ?? f.name)
    return rel.endsWith(suffix)
  })
  if (bySuffix) return bySuffix
  const base = basenameLower(rawRef)
  const baseMatches = files.filter((f) => basenameLower(f.name) === base)
  return baseMatches[0]
}

async function resolveUsedImageFiles(payload: Payload, fileId: Id, limit = 64): Promise<FileRow[]> {
  const uses = await usesOf(payload, String(fileId), { limit }).catch(() => [])
  const out: FileRow[] = []
  const seen = new Set<string>()
  for (const u of uses) {
    if (u.kind && NON_TEXTURE_REF_KINDS.has(u.kind)) continue
    const t = u.target as unknown as FileRow | null | undefined
    if (!t || t.status !== 'present' || t.class === 'code') continue
    const key = String(t.id)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(t)
  }
  return out
}

/** Builds a `MaterialSource` (`engine: 'mtl'`) for standalone Wavefront `.mtl` files. */
export async function mtlMaterialSource(
  payload: Payload,
  file: FileRow,
  meta: Record<string, unknown>,
): Promise<PreviewSource | null> {
  const defs = Array.isArray(meta.materialDefs) ? (meta.materialDefs.filter(isObj) as unknown as MtlMaterialDef[]) : []
  const usedFiles = await resolveUsedImageFiles(payload, file.id)

  // Also include fileRecordIds stored directly by mtlAnalyzer (v1/v2).
  const byId = new Map<string, FileRow>(usedFiles.map((f) => [String(f.id), f]))
  if (Array.isArray(meta.textures)) {
    const missingIds = [
      ...new Set(
        meta.textures
          .filter((t): t is { ref?: string; fileRecordId: Id } => isObj(t) && t.fileRecordId !== null && t.fileRecordId !== undefined)
          .map((t) => t.fileRecordId)
          .filter((id) => !byId.has(String(id))),
      ),
    ].slice(0, 16)
    if (missingIds.length > 0) {
      const found = await payload
        .find({
          collection: 'files',
          where: { id: { in: missingIds } },
          limit: missingIds.length,
          pagination: false,
          depth: 0,
          overrideAccess: true,
        })
        .catch(() => null)
      for (const rawDoc of found?.docs ?? []) {
        const doc = rawDoc as unknown as FileRow
        if (doc.status === 'present' && doc.class !== 'code') byId.set(String(doc.id), doc)
      }
    }
  }
  const allFiles = [...byId.values()]
  const primary = defs[0]
  if (!primary && allFiles.length === 0) return null

  const anyDeclaredMaps = defs.some((d) => d.maps && Object.keys(d.maps).length > 0)
  const { textures, missingSlots, normalName } = resolveMappedMaterialTextures(primary?.maps, anyDeclaredMaps, allFiles)

  const base = createDefaultPbrMaterial({
    materialType: textures.orm ? 'ORMMaterial3D' : 'StandardMaterial3D',
    aoEnabled: Boolean(textures.orm),
  })
  if (primary) {
    if (primary.diffuseColor) {
      base.albedoColor = [primary.diffuseColor[0], primary.diffuseColor[1], primary.diffuseColor[2], primary.opacity ?? 1]
    } else if (primary.opacity !== undefined) {
      base.albedoColor = [1, 1, 1, primary.opacity]
    }
    if (primary.roughness !== undefined) base.roughness = primary.roughness
    if (primary.metallic !== undefined) base.metallic = primary.metallic
    if (primary.emissiveColor && (primary.emissiveColor[0] > 0 || primary.emissiveColor[1] > 0 || primary.emissiveColor[2] > 0)) {
      base.emissionEnabled = true
      base.emissionColor = primary.emissiveColor
    }
    if (primary.opacity !== undefined && primary.opacity < 0.99) {
      base.transparency = 'alpha'
      base.cullMode = 'disabled'
    }
    if (primary.clearcoat !== undefined && primary.clearcoat > 0) {
      base.clearcoatEnabled = true
      base.clearcoat = primary.clearcoat
      base.clearcoatRoughness = primary.clearcoatRoughness ?? 0.1
    }
    if (primary.sheen !== undefined && primary.sheen > 0) {
      base.sheenEnabled = true
      base.sheen = primary.sheen
      base.sheenRoughness = 0.5
    }
    if (primary.anisotropy !== undefined && primary.anisotropy > 0) {
      base.anisotropyEnabled = true
      base.anisotropy = primary.anisotropy
      base.anisotropyRotation = primary.anisotropyRotation ?? 0
    }
    if (primary.transmission !== undefined && primary.transmission > 0) {
      base.transmissionEnabled = true
      base.transmission = primary.transmission
      base.ior = primary.ior ?? 1.5
      base.thickness = 0.5
    } else if (primary.ior !== undefined && primary.ior > 1.05 && primary.opacity !== undefined && primary.opacity < 0.99) {
      base.transmissionEnabled = true
      base.transmission = Math.max(0.2, 1 - primary.opacity)
      base.ior = primary.ior
      base.thickness = 0.5
    }
  }

  return finalizePbrMaterialSource('mtl', file.id, base, textures, missingSlots, normalName)
}

/** Builds a `MaterialSource` (`engine: 'usd'`) for OpenUSD files with `UsdPreviewSurface` or linked textures. */
export async function usdMaterialSource(
  payload: Payload,
  file: FileRow,
  meta: Record<string, unknown>,
): Promise<PreviewSource | null> {
  const defs = Array.isArray(meta.materials) ? (meta.materials.filter(isObj) as unknown as UsdMaterialDef[]) : []
  const usedFiles = await resolveUsedImageFiles(payload, file.id)

  const primary = defs[0]
  if (!primary && usedFiles.filter(isLoadableImage).length === 0) return null

  const anyDeclaredMaps = defs.some((d) => d.maps && Object.keys(d.maps).length > 0)
  const { textures, missingSlots, normalName } = resolveMappedMaterialTextures(primary?.maps, anyDeclaredMaps, usedFiles)

  const base = createDefaultPbrMaterial({
    materialType: textures.orm ? 'ORMMaterial3D' : 'StandardMaterial3D',
    aoEnabled: Boolean(textures.orm),
  })
  if (primary) {
    if (primary.diffuseColor) {
      base.albedoColor = [primary.diffuseColor[0], primary.diffuseColor[1], primary.diffuseColor[2], primary.opacity ?? 1]
    } else if (primary.opacity !== undefined) {
      base.albedoColor = [1, 1, 1, primary.opacity]
    }
    if (primary.emissiveColor && (primary.emissiveColor[0] > 0 || primary.emissiveColor[1] > 0 || primary.emissiveColor[2] > 0)) {
      base.emissionEnabled = true
      base.emissionColor = primary.emissiveColor
    }
    if (primary.metallic !== undefined) base.metallic = primary.metallic
    if (primary.roughness !== undefined) base.roughness = primary.roughness
    if (primary.clearcoat !== undefined && primary.clearcoat > 0) {
      base.clearcoatEnabled = true
      base.clearcoat = primary.clearcoat
      base.clearcoatRoughness = primary.clearcoatRoughness ?? 0.1
    }
    if (primary.opacityThreshold !== undefined && primary.opacityThreshold > 0) {
      base.transparency = 'alpha-scissor'
      base.alphaScissorThreshold = primary.opacityThreshold
    } else if (primary.opacity !== undefined && primary.opacity < 0.99) {
      base.transparency = 'alpha'
      base.cullMode = 'disabled'
    }
    if (primary.ior !== undefined && primary.ior > 1.05 && primary.opacity !== undefined && primary.opacity < 0.99) {
      base.transmissionEnabled = true
      base.transmission = Math.max(0.2, 1 - primary.opacity)
      base.ior = primary.ior
      base.thickness = 0.5
    }
  }

  return finalizePbrMaterialSource('usd', file.id, base, textures, missingSlots, normalName)
}

/** Builds a `MaterialSource` (`engine: 'blender'`) when at least one external PBR texture resolves. */
export async function blenderMaterialSource(
  payload: Payload,
  file: FileRow,
  _meta: Record<string, unknown>,
): Promise<PreviewSource | null> {
  const usedFiles = await resolveUsedImageFiles(payload, file.id)
  if (usedFiles.length === 0) return null
  const cls = classifyLinkedTextures(usedFiles)
  if (cls.matchedCount === 0) return null
  return finalizePbrMaterialSource(
    'blender',
    file.id,
    createDefaultPbrMaterial({
      materialType: cls.hasOrm ? 'ORMMaterial3D' : 'StandardMaterial3D',
      aoEnabled: cls.hasOrm,
    }),
    cls.textures,
    cls.missingSlots,
    cls.normalName,
  )
}
