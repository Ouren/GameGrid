/**
 * Pure, client-safe Material Preview assembly helpers shared across `pbr-set`, `mtl`, `usd`,
 * `blender`, and `unity` Material Preview builders. Zero Node/Payload imports.
 */
import type { PbrMaterialData, ScenePreviewEngine } from '@/engine/scene3d'

import type { MaterialSource } from './types'

const DX_NORMAL_RE = /(?:^|[_\-.\s])(?:normaldx|dx|directx)(?:[_\-.\s.]|$)/i

/** Detects DirectX (-Y) vs OpenGL (+Y) tangent-space normal convention from a filename. */
export function detectNormalFormat(filename: string): 'gl' | 'dx' {
  return DX_NORMAL_RE.test(filename) ? 'dx' : 'gl'
}

/**
 * Promotes PBR material flags based on resolved texture slots (ORM packing, normal format,
 * emission fallback, height displacement, opacity cutout/alpha) and wraps into a `MaterialSource`.
 */
export function finalizePbrMaterialSource(
  engine: ScenePreviewEngine,
  fileId: string | number,
  base: PbrMaterialData,
  textures: MaterialSource['textures'],
  missingSlots: MaterialSource['missingSlots'],
  normalName?: string,
): MaterialSource {
  const hasOrm = Boolean(textures.orm)
  const material: PbrMaterialData = {
    ...base,
    materialType: hasOrm ? 'ORMMaterial3D' : base.materialType,
    ...(textures.albedo ? { hasAlbedoTexture: true } : {}),
    ...(textures.normal
      ? { normalEnabled: true, normalFormat: normalName ? detectNormalFormat(normalName) : base.normalFormat ?? 'gl' }
      : {}),
    ...(hasOrm ? { metallic: 1, roughness: 1, aoEnabled: true } : {}),
    ...(textures.metallic && !hasOrm ? { metallic: 1 } : {}),
    ...(textures.roughness && !hasOrm ? { roughness: 1 } : {}),
    ...(textures.ao ? { aoEnabled: true } : {}),
    ...(textures.emission ? { emissionEnabled: true, emissionColor: base.emissionEnabled ? base.emissionColor : [1, 1, 1] } : {}),
    ...(textures.height ? { heightEnabled: true, heightScale: base.heightScale ?? 0.08 } : {}),
    ...(textures.opacity
      ? {
          opacityMapEnabled: true,
          transparency: base.transparency === 'alpha-scissor' ? 'alpha-scissor' : 'alpha',
          cullMode: 'disabled',
        }
      : {}),
  }
  return { kind: 'material', engine, fileRecordId: fileId, material, textures, missingSlots }
}
