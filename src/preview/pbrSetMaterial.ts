/**
 * Pure, client-safe converter from detected sibling PBR texture sets (`PbrTextureSet.members`)
 * into the engine-neutral `MaterialSource` consumed by `MaterialViewer` and `buildMaterialScene`.
 */
import { createDefaultPbrMaterial } from '@/engine/scene3d'
import type { PbrChannel, PbrSetMember } from '@/model/pbrSets'

import { detectNormalFormat, finalizePbrMaterialSource } from './pbrMaterial'
import type { MaterialSource } from './types'

export { detectNormalFormat }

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

  return finalizePbrMaterialSource('pbr-set', fileRecordId, createDefaultPbrMaterial(), textures, missingSlots, normal?.name)
}
