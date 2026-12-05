import { registerReferenceKind } from '@/model/references'

/**
 * The wording of the Godot reference kinds, registered once (docs/architecture/references.md). The
 * engine registers, the panels stay neutral. Importing this module is what registers them.
 */
export const GODOT_REFERENCE_KINDS = {
  inherits: { uses: 'Inherits from', usedBy: 'Inherited by' },
  instances: { uses: 'Instances', usedBy: 'Instanced by' },
  script: { uses: 'Scripts', usedBy: 'Used as a script by' },
  shader: { uses: 'Uses shader', usedBy: 'Used as shader by' },
  material: { uses: 'Uses material', usedBy: 'Used as material by' },
  texture: { uses: 'Uses texture', usedBy: 'Used as texture by' },
  include: { uses: 'Includes', usedBy: 'Included by' },
  uses: { uses: 'Uses', usedBy: 'Used by' },
  'import-of': { uses: 'Import record', usedBy: 'Imported by Godot' },
  'uid-of': { uses: 'Godot id file', usedBy: 'Id file of' },
} as const

for (const [kind, labels] of Object.entries(GODOT_REFERENCE_KINDS)) registerReferenceKind(kind, labels)

/** The kinds the Used by panel leaves out: they feed the import card instead. */
export const SIDECAR_KINDS = ['import-of', 'uid-of'] as const
