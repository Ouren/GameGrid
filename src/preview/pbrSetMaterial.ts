/**
 * Pure, client-safe converter from detected sibling PBR texture sets (`PbrTextureSet.members`)
 * into the engine-neutral `MaterialSource` consumed by `MaterialViewer` and `buildMaterialScene`.
 */
import type { PbrMaterialData } from '@/engine/scene3d'
import type { PbrChannel, PbrSetMember } from '@/model/pbrSets'
import type { MaterialSource } from './types'

const DX_NORMAL_RE = /(?:^|[_\-.\s])(?:normaldx|dx|directx)(?:[_\-.\s.]|$)/i

/** Detects DirectX (-Y) vs OpenGL (+Y) tangent-space normal convention from a filename. */
export function detectNormalFormat(filename: string): 'gl' | 'dx' {
  return DX_NORMAL_RE.test(filename) ? 'dx' : 'gl'
}

function firstLoadable(members: readonly PbrSetMember[], channel: PbrChannel): PbrSetMember | undefined {
  return members.find((m) => m.channel === channel && m.loadable)
}

/** Converts sibling PBR texture set members into a `MaterialSource` for the unified `MaterialViewer`. */
export function buildPbrSetMaterialSource(
  members: readonly PbrSetMember[],
  fileRecordId: string | number = 0,
): MaterialSource {
  const albedo = firstLoadable(members, 'albedo')
  const normal = firstLoadable(members, 'normal')
  const orm = firstLoadable(members, 'orm')
  const rough = firstLoadable(members, 'roughness')
  const metal = firstLoadable(members, 'metallic')
  const ao = firstLoadable(members, 'ao')
  const emissive = firstLoadable(members, 'emissive')
  const height = firstLoadable(members, 'height')
  const opacity = firstLoadable(members, 'opacity')

  const textures: MaterialSource['textures'] = {}
  if (albedo) textures.albedo = { url: albedo.url, rawPath: albedo.relPath }
  if (normal) textures.normal = { url: normal.url, rawPath: normal.relPath }
  if (orm) textures.orm = { url: orm.url, rawPath: orm.relPath }
  if (rough) textures.roughness = { url: rough.url, rawPath: rough.relPath }
  if (metal) textures.metallic = { url: metal.url, rawPath: metal.relPath }
  if (ao) textures.ao = { url: ao.url, rawPath: ao.relPath }
  if (emissive) textures.emission = { url: emissive.url, rawPath: emissive.relPath }
  if (height) textures.height = { url: height.url, rawPath: height.relPath }
  if (opacity) textures.opacity = { url: opacity.url, rawPath: opacity.relPath }

  const missingSlots = members
    .filter((m) => !m.loadable)
    .map((m) => ({
      slot: m.channel,
      rawPath: m.name,
      reason: 'format not loadable in browser preview',
    }))

  const material: PbrMaterialData = {
    materialType: orm ? 'ORMMaterial3D' : 'StandardMaterial3D',
    previewSupport: 'full',
    albedoColor: [1, 1, 1, 1],
    hasAlbedoTexture: Boolean(albedo),
    metallic: orm || metal ? 1 : 0,
    metallicSpecular: 0.5,
    metallicTextureChannel: 2,
    roughness: orm || rough ? 1 : 0.75,
    roughnessTextureChannel: 1,
    normalEnabled: Boolean(normal),
    normalScale: 1,
    normalFormat: normal ? detectNormalFormat(normal.name) : 'gl',
    emissionEnabled: Boolean(emissive),
    emissionColor: [1, 1, 1],
    emissionEnergy: 1,
    emissionOperator: 'add',
    aoEnabled: Boolean(ao || orm),
    aoLightAffect: 0,
    aoTextureChannel: 0,
    clearcoatEnabled: false,
    clearcoat: 0,
    clearcoatRoughness: 0.5,
    rimEnabled: false,
    rim: 0,
    rimTint: 0.5,
    heightEnabled: Boolean(height),
    heightScale: 0.08,
    opacityMapEnabled: Boolean(opacity),
    transparency: opacity ? 'alpha' : 'disabled',
    alphaScissorThreshold: 0.5,
    cullMode: opacity ? 'disabled' : 'back',
    shadingMode: 'per-pixel',
    blendMode: 'mix',
    uv1Scale: [1, 1, 1],
    uv1Offset: [0, 0, 0],
    uv1Triplanar: false,
    textureFilter: 'linear-mipmap-aniso',
    vertexColorUseAsAlbedo: false,
    unsupportedFeatures: [],
  }

  return {
    kind: 'material',
    engine: 'pbr-set',
    fileRecordId,
    material,
    textures,
    missingSlots,
  }
}
