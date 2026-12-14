/**
 * Reference kind wording for Unity files in Uses / Used by panels.
 * Imported by both the Unity analyzer and FileDetailPage.
 */
import { registerReferenceKind } from '../model/references'

export const UNITY_KINDS = {
  prefab: { uses: 'Prefabs', usedBy: 'Used in prefab' },
  material: { uses: 'Materials', usedBy: 'Used as material by' },
  texture: { uses: 'Textures', usedBy: 'Used as texture by' },
  mesh: { uses: 'Meshes', usedBy: 'Used as mesh by' },
  audio: { uses: 'Audio', usedBy: 'Used as audio by' },
  animation: { uses: 'Animations', usedBy: 'Used as animation by' },
  script: { uses: 'Scripts (by GUID)', usedBy: 'Attached to' },
  shader: { uses: 'Shaders (by GUID)', usedBy: 'Used by material' },
  'meta-of': { uses: 'Metadata for', usedBy: 'Unity meta' },
  uses: { uses: 'Uses', usedBy: 'Used by' },
} as const

for (const [kind, labels] of Object.entries(UNITY_KINDS)) registerReferenceKind(kind, labels)
