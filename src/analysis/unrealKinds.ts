/**
 * The wording the "Used by" and "Uses" panels use for Unreal's reference kinds
 * (docs/architecture/references.md). Registered when this module is first imported, which the
 * analyzer and the file page both do, so every process that reads or shows references has it.
 */
import { registerReferenceKind } from '../model/references'

export const UNREAL_KINDS = {
  material: { uses: 'Materials', usedBy: 'Used as material by' },
  texture: { uses: 'Textures', usedBy: 'Used as texture by' },
  mesh: { uses: 'Meshes', usedBy: 'Used as mesh by' },
  animation: { uses: 'Animations', usedBy: 'Used as animation by' },
  audio: { uses: 'Audio', usedBy: 'Used as audio by' },
  blueprint: { uses: 'Blueprints', usedBy: 'Referenced by' },
  level: { uses: 'Levels', usedBy: 'Referenced by levels' },
  'soft-ref': { uses: 'Soft references', usedBy: 'Soft-referenced by' },
  'source-import': { uses: 'Source import', usedBy: 'Imported by' },
  uses: { uses: 'Uses', usedBy: 'Used by' },
} as const

for (const [kind, labels] of Object.entries(UNREAL_KINDS)) registerReferenceKind(kind, labels)
