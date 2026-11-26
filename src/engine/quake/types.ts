/**
 * Shapes produced by the Quake-family readers (docs/engines/quake.md §1). Pure data: this folder is
 * imported by a browser Web Worker, so nothing here or beside it may use Node, the DOM or `@/storage`.
 * Faces live in flat typed arrays, not one object each (§6, memory).
 */

/** Numbers per face in `QuakeMap.faceTexturing`. */
export const TEXTURING_STRIDE = 11
/**
 * Offsets inside one face's block of `faceTexturing`.
 * Valve 220 fills all of them. Standard leaves the two axes zero and fills uOffset, vOffset,
 * rotation, xScale and yScale.
 */
export const TEXTURING = { uAxis: 0, uOffset: 3, vAxis: 4, vOffset: 7, rotation: 8, xScale: 9, yScale: 10 } as const

export const FACE_STANDARD = 0
export const FACE_VALVE = 1

export interface QuakeEntity {
  /** Key/value pairs. A repeated key keeps the last value. A Map: keys are untrusted text. */
  properties: Map<string, string>
  /** This entity's brushes are `brushStart .. brushStart + brushCount - 1`. */
  brushStart: number
  brushCount: number
  /**
   * Brushes of this entity that were not kept (empty, or over the face cap). An entity whose brushes
   * were all dropped is still a brush entity, never a point entity.
   */
  droppedBrushCount: number
  /** `patchDef2` / `patchDef3` blocks inside this entity (counted, not read). */
  patchCount: number
  /** `brushDef` / `brushDef3` blocks inside this entity (counted, not read). */
  primitiveCount: number
}

export type WarningKind =
  | 'brush-too-many-faces' // brush dropped
  | 'brush-empty' // a `{ }` with no faces, dropped
  | 'duplicate-key'
  | 'texture-names-truncated'
  | 'quark-texture-positioning' // a //TX1 or //TX2 comment: Standard UVs would be wrong
  | 'unterminated-quote-recovered' // a value ending in a backslash, closed at end of line

export interface QuakeWarning {
  kind: WarningKind
  count: number
  /** At most QUAKE_LIMITS.warningExamples. Line numbers only: never text copied from the file. */
  lines: number[]
}

export type MapDialect = 'standard' | 'valve220' | 'mixed' | 'none'

export interface QuakeMap {
  /** From the `// Game:` and `// Format:` comments before the first entity. Hints only. */
  header: { game?: string; format?: string }
  /** From the face lines actually read, never from the header or `mapversion`. */
  dialect: MapDialect
  entities: QuakeEntity[]
  brushCount: number
  faceCount: number
  /** Length brushCount + 1: brush b has faces `brushFaceStart[b] .. brushFaceStart[b + 1] - 1`. */
  brushFaceStart: Uint32Array
  /** Length brushCount: index into `entities`. */
  brushEntity: Uint32Array
  /** Length faceCount * 9: three points x y z. Values may be non-finite; geometry rejects those. */
  facePoints: Float64Array
  /** Length faceCount: index into `textureNames`. */
  faceTexture: Uint32Array
  /** Length faceCount: FACE_STANDARD or FACE_VALVE. */
  faceKind: Uint8Array
  /** Length faceCount * TEXTURING_STRIDE. */
  faceTexturing: Float64Array
  /** Length faceCount: how many numbers followed the scales (0 Quake, 1 Hexen 2, 3 Quake 2, ...). */
  faceTrailing: Uint8Array
  /** Distinct names in first-use order, as written (case kept). */
  textureNames: string[]
  patchCount: number
  primitiveCount: number
  warnings: QuakeWarning[]
}

export interface TbLayerOrGroup {
  /** `_tb_id`, an opaque string. '' when absent or longer than QUAKE_LIMITS.tbIdChars. */
  id: string
  name: string
  kind: 'layer' | 'group'
  entity: number
  /** The flag set on this layer or group itself. */
  hidden: boolean
  omitFromExport: boolean
}

export interface DuplicateTbId {
  id: string
  /** How many layers and groups declare it (2 or more). */
  count: number
}

export const DUPLICATE_ID_LIMIT = 500

export type EntityRole = 'worldspawn' | 'tb-layer' | 'tb-group' | 'brush' | 'point'

export interface MapStructure {
  /** One per entity. Any `_tb_type` entity is editor structure, never a point or brush entity. */
  roles: EntityRole[]
  layersAndGroups: TbLayerOrGroup[]
  /** One per entity: the layer or group entity it belongs to, or -1. May loop (see inheritFlags). */
  parents: Int32Array
  /** One per entity: hidden or omitted itself, or through any parent layer or group. */
  hidden: Uint8Array
  omitted: Uint8Array
  /** Entities whose classname starts `info_player`, in file order. */
  playerStarts: number[]
  /** `_tb_id` values declared more than once; the first wins. At most DUPLICATE_ID_LIMIT entries. */
  duplicateIds: DuplicateTbId[]
  /** Parent chains that loop or point at a missing id. */
  danglingParents: number
  cycles: number
}

export type WadKind = 'WAD2' | 'WAD3'

export interface WadHeader {
  kind: WadKind
  entryCount: number
  directoryOffset: number
  /** Bytes of the directory: entryCount * 32. */
  directoryBytes: number
}

export interface WadEntry {
  offset: number
  diskSize: number
  size: number
  type: number
  compression: number
  /** Up to 16 bytes, cut at the first NUL. May be empty. */
  name: string
  /**
   * What the entry looks like from the directory alone: 'miptex' means "read its 40-byte header and
   * check it", never "trust it".
   */
  kind: 'miptex' | 'other' | 'unsupported-compression' | 'out-of-bounds'
}

export type MiptexResult =
  | { ok: true; name: string; width: number; height: number }
  | { ok: false; reason: 'short' | 'bad-size' | 'too-large' | 'mip-out-of-bounds' }
