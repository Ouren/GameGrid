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
  'tileset-sprite': { uses: 'Tileset sprite', usedBy: 'Sprite of tilesets' },
  'asset-sprite': { uses: 'Asset layer sprites', usedBy: 'Placed on asset layers in' },
  'parent-room': { uses: 'Parent room', usedBy: 'Child rooms' },
  path: { uses: 'Paths', usedBy: 'Used in rooms' },
  sequence: { uses: 'Sequences', usedBy: 'Used in rooms or sequences' },
  sound: { uses: 'Sounds', usedBy: 'Used in sequences' },
  'particle-sprite': { uses: 'Particle sprites', usedBy: 'Used by particle systems' },
  'room-order': { uses: 'Rooms in project order', usedBy: 'In room order of' },
  'sprite-frame': { uses: 'Sprite frames', usedBy: 'Frame of sprite' },
  'sprite-layer-frame': { uses: 'Sprite layer frames', usedBy: 'Layer frame of sprite' },
  'font-atlas': { uses: 'Font atlas', usedBy: 'Atlas of font' },
  'sound-file': { uses: 'Audio file', usedBy: 'Audio of sound' },
} as const

for (const [kind, labels] of Object.entries(GAMEMAKER_KINDS)) registerReferenceKind(kind, labels)
