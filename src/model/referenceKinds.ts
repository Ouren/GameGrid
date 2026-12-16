/**
 * Pure, side-effect-free catalog of Reference Kind labels (`src/model/referenceKinds.ts`).
 * Resolves wording by `(analyzer, kind)` first so engines sharing a kind (like `script`, `shader`,
 * `material`, or `texture`) keep engine-accurate labels with zero global import-order collisions.
 */

export interface KindLabels {
  /** Heading on the referring file's page. */
  uses: string
  /** Heading on the target's page. */
  usedBy: string
}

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
} as const satisfies Record<string, KindLabels>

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
} as const satisfies Record<string, KindLabels>

const UNITY_OVERRIDES: Record<string, KindLabels> = {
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
}

const DEFAULT_KIND_LABELS: Record<string, KindLabels> = {
  // 3D & general assets
  'material-lib': { uses: 'Material libraries', usedBy: 'Used by models' },
  buffer: { uses: 'Buffers', usedBy: 'Used by models' },
  texture: { uses: 'Textures', usedBy: 'Used as texture by' },
  material: { uses: 'Materials', usedBy: 'Used as material by' },
  // Godot structural kinds
  inherits: GODOT_REFERENCE_KINDS.inherits,
  instances: GODOT_REFERENCE_KINDS.instances,
  script: GODOT_REFERENCE_KINDS.script,
  shader: GODOT_REFERENCE_KINDS.shader,
  include: GODOT_REFERENCE_KINDS.include,
  uses: GODOT_REFERENCE_KINDS.uses,
  'import-of': GODOT_REFERENCE_KINDS['import-of'],
  'uid-of': GODOT_REFERENCE_KINDS['uid-of'],
  // Unity kinds
  prefab: UNITY_OVERRIDES.prefab!,
  mesh: UNITY_OVERRIDES.mesh!,
  audio: UNITY_OVERRIDES.audio!,
  animation: UNITY_OVERRIDES.animation!,
  'meta-of': UNITY_OVERRIDES['meta-of']!,
  // Unreal kinds
  blueprint: { uses: 'Blueprints', usedBy: 'Referenced by' },
  level: { uses: 'Levels', usedBy: 'Referenced by levels' },
  'soft-ref': { uses: 'Soft references', usedBy: 'Soft-referenced by' },
  'source-import': { uses: 'Source import', usedBy: 'Imported by' },
  // Quake map
  wad: { uses: 'WAD files', usedBy: 'Used by maps' },
  // GameMaker kinds
  ...GAMEMAKER_KINDS,
  // Blender
  'linked-library': { uses: 'Linked .blend libraries', usedBy: 'Linked by .blend' },
  'external-texture': { uses: 'External textures', usedBy: 'Referenced by .blend' },
  // OpenUSD
  sublayer: { uses: 'Sublayers', usedBy: 'Sublayered by USD' },
  payload: { uses: 'Payloads', usedBy: 'Payload of USD' },
  'usd-reference': { uses: 'USD references', usedBy: 'Referenced by USD' },
  'usd-texture': { uses: 'Textures', usedBy: 'Used by USD' },
  // Audio middleware (Wwise / FMOD)
  'audio-source': { uses: 'Audio sources', usedBy: 'Referenced by audio bank' },
}

const ANALYZER_KIND_LABELS: Record<string, Record<string, KindLabels>> = {
  godot: GODOT_REFERENCE_KINDS,
  'godot-shader': GODOT_REFERENCE_KINDS,
  'godot-sidecar': GODOT_REFERENCE_KINDS,
  unity: UNITY_OVERRIDES,
  'unity-meta': UNITY_OVERRIDES,
}

const lookup = (table: Record<string, KindLabels>, key: string): KindLabels | undefined =>
  Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined

/**
 * Resolves human-readable forward/reverse headings for a reference kind, preferring engine-specific
 * wording when `analyzer` is supplied and falling back safely for unknown or prototype property names.
 */
export function referenceKindLabels(kind: string, analyzer?: string): KindLabels {
  if (analyzer && Object.prototype.hasOwnProperty.call(ANALYZER_KIND_LABELS, analyzer)) {
    const specific = lookup(ANALYZER_KIND_LABELS[analyzer]!, kind)
    if (specific) return specific
  }
  const known = lookup(DEFAULT_KIND_LABELS, kind)
  if (known) return known
  const words = kind.replace(/-+/g, ' ').trim()
  const label = words ? words[0]!.toUpperCase() + words.slice(1) : 'Reference'
  return { uses: label, usedBy: label }
}
