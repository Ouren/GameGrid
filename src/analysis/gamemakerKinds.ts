/**
 * The wording the "Used by" and "Uses" panels use for GameMaker's reference kinds
 * (docs/architecture/references.md). Registered when this module is first imported, which the
 * analyzer and the file page both do, so every process that reads or shows references has it.
 */
import { registerReferenceKind } from '../model/references'

export const GAMEMAKER_KINDS = {
  sprite: { uses: 'Sprite', usedBy: 'Used as the sprite of' },
  mask: { uses: 'Collision mask', usedBy: 'Used as the collision mask of' },
  'parent-object': { uses: 'Parent object', usedBy: 'Child objects' },
  collision: { uses: 'Collides with', usedBy: 'Collision events in' },
  instance: { uses: 'Objects placed', usedBy: 'Placed in rooms' },
  background: { uses: 'Background sprite', usedBy: 'Background of rooms' },
  tileset: { uses: 'Tilesets', usedBy: 'Tileset of rooms' },
} as const

for (const [kind, labels] of Object.entries(GAMEMAKER_KINDS)) registerReferenceKind(kind, labels)
