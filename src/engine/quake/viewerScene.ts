/**
 * What the .map viewer draws (docs/engines/quake.md §2.3, §2.7, §6): map bytes and texture sizes to
 * flat arrays a worker can transfer, and the in-place rewrites that layer and surface toggles need.
 * Pure: no DOM, no Node, no clock. Every byte is untrusted; bad input throws only `EngineParseError`.
 *
 * Positions, bounds, markers and the spawn are in three.js space: (x, z, -y) / 32, relative to the
 * geometry's origin. That is a turn about X with determinant +1: nothing is mirrored and triangles
 * keep their winding.
 */
import { numbers, SPAWN_CLASSES, yawOf } from './analyze'
import { buildEntityTable, entityBuffers, type EntityTable } from './entities'
import { buildGeometry } from './geometry'
import { RANGE_STRIDE, SURFACE, type GeometryBatch, type QuakeGeometry, type Surface } from './geometryTypes'
import { TEXTURE_OVERFLOW_NAME } from './limits'
import { parseMap } from './map'
import { buildPickData, type PickData } from './pick'
import { HIDDEN_PATH, holdsAbsolutePath, shownText, storedFreeText, storedName } from './storedText'
import { inheritFlags, mapStructure } from './structure'
import { entitySurface } from './surface'
import { displayText } from './text'
import type { MapStructure, QuakeMap } from './types'

export const VIEWER_LIMITS = {
  markers: 20_000,
  /** Layers and groups given to the panel. The rest still hide what they contain. */
  listedItems: 500,
  /** Characters of a layer or group name. */
  nameChars: 200,
  listedMissingTextures: 500,
  /** Player starts the camera can go to. */
  spawns: 256,
} as const

/** Map units per three.js unit. */
export const VIEWER_UNIT = 32

export const MARKER_FAMILY = { light: 0, monster: 1, item: 2, info: 3, other: 4 } as const
export type MarkerFamily = (typeof MARKER_FAMILY)[keyof typeof MARKER_FAMILY]

/** Bits of `ViewerScene.vertexFlags`. */
const BRUSH_ENTITY = 1
const MOVING = 2

/** Brightness per facing direction, as seen on screen. A slanted face blends them. */
const SHADE = { east: 0.8, west: 0.8, north: 0.66, south: 0.66, up: 1, down: 0.5 } as const
/** Multiplies the (linear) colour of a tinted brush. */
const BLUE = [0.3, 0.5, 1] as const

export interface Box3 {
  min: [number, number, number]
  max: [number, number, number]
}

export interface ViewerTextureSize {
  name: string
  width: number
  height: number
}

export interface ViewerTexture {
  /** For display. */
  name: string
  /** The name, among the sizes given, whose picture this texture takes; null when there is none. */
  source: string | null
  /** Faces of the map file that use it, drawn or not. */
  faces: number
}

export interface ViewerItem {
  /** Index of the layer or group entity. */
  entity: number
  kind: 'layer' | 'group'
  name: string
  /** The file hides it. */
  hidden: boolean
  omitFromExport: boolean
  /** The layer or group entity holding this one, or -1. */
  parent: number
}

export interface ViewerSpawn {
  /** The entity's origin: the eye is above it. */
  position: [number, number, number]
  /** Degrees from east toward north. */
  yaw: number
}

export interface ViewerMarkers {
  /** Three numbers each. */
  positions: Float32Array
  family: Uint8Array
  /** Degrees from east toward north for a player start; NaN for every other marker. */
  yaw: Float32Array
  entity: Uint32Array
  /** Point entities with a usable origin, kept or not. */
  total: number
  truncated: boolean
}

export type ViewerNoticeKind =
  | 'approximate-uv'
  | 'patches'
  | 'brush-primitives'
  | 'invalid-brushes'
  | 'partial-time'
  | 'partial-work'
  | 'partial-vertices'
  | 'outliers'
  | 'markers-truncated'

export interface ViewerScene {
  /** The world's `message`, as it may be shown; null when there is none or it holds a file path. */
  title: string | null
  /** Every layer and group of the file, listed or not. The default layer is not one. */
  layerCount: number
  groupCount: number
  positions: Float32Array
  uvs: Float32Array
  /** Per vertex: the linear brightness of its face's direction. */
  shade: Float32Array
  vertexFlags: Uint8Array
  /** All triangles, grouped by batch. */
  indices: Uint32Array
  batches: GeometryBatch[]
  /** RANGE_STRIDE numbers per (brush, batch) run: indexStart, indexCount, brush, entity. */
  ranges: Uint32Array
  /** Per entity: 1 for a trigger, whose brushes show with the tool brushes whatever their textures. */
  triggerEntity: Uint8Array
  /** Per entity: the layer or group entity it belongs to, or -1. May loop. */
  parents: Int32Array
  /** Per entity: 1 for a layer or group that the file itself hides. */
  authorHidden: Uint8Array
  /** One per texture name of the map; batches index into it (-1 is the shared fallback). */
  textures: ViewerTexture[]
  /** Names of drawn textures without a picture, at most VIEWER_LIMITS.listedMissingTextures. */
  missingTextures: string[]
  missingTotal: number
  items: ViewerItem[]
  itemsTotal: number
  markers: ViewerMarkers
  /** What the crosshair is tested against (pick.ts). */
  pick: PickData
  /** What the entity list and the crosshair readout show (entities.ts). */
  entities: EntityTable
  /** The map point at the viewer's zero, to give positions back in map units. */
  origin: [number, number, number]
  /** Player starts with a usable origin: info_player_start first, then coop, then deathmatch, each in file order. */
  spawns: ViewerSpawn[]
  /** The first of `spawns`: where the camera starts. */
  spawn: ViewerSpawn | null
  /** What to frame: without stray brushes. The markers' box when there is no geometry. */
  framingBounds: Box3 | null
  bounds: Box3 | null
  counts: { entities: number; brushes: number; brushesDrawn: number; faces: number }
  /** Only what applies, each with how many. */
  notices: { kind: ViewerNoticeKind; count: number }[]
}

export interface ViewerSceneOptions {
  /** Asked before each brush; true ends the build with a partial result. The caller owns the clock. */
  stop?: () => boolean
  /** Never above GEOMETRY_LIMITS.workBudget. */
  workBudget?: number
}

/** Map coordinates relative to `origin`, as three.js coordinates. Written so that no -0 comes out. */
const toThree = (x: number, y: number, z: number, origin: readonly number[]): [number, number, number] => [
  (x - origin[0]!) / VIEWER_UNIT,
  (z - origin[2]!) / VIEWER_UNIT,
  (origin[1]! - y) / VIEWER_UNIT,
]

function boxToThree(box: Box3 | null, origin: readonly number[]): Box3 | null {
  if (!box) return null
  // North is -z, so the box's z ends swap.
  const low = toThree(box.min[0], box.max[1], box.min[2], origin)
  const high = toThree(box.max[0], box.min[1], box.max[2], origin)
  return { min: low, max: high }
}

function familyOf(classname: string): MarkerFamily {
  const name = classname.slice(0, 16).toLowerCase()
  if (name.startsWith('light')) return MARKER_FAMILY.light
  if (name.startsWith('monster_')) return MARKER_FAMILY.monster
  if (name.startsWith('item_') || name.startsWith('weapon_') || name.startsWith('ammo_')) return MARKER_FAMILY.item
  return name.startsWith('info_') ? MARKER_FAMILY.info : MARKER_FAMILY.other
}

/** Point entities only: an entity with a `_tb_type` has the role of a layer or group, never 'point'. */
function markersOf(map: QuakeMap, structure: MapStructure, origin: readonly number[]): ViewerMarkers {
  const room = Math.min(map.entities.length, VIEWER_LIMITS.markers)
  const positions = new Float32Array(room * 3)
  const family = new Uint8Array(room)
  const yaw = new Float32Array(room)
  const entity = new Uint32Array(room)
  let kept = 0
  let total = 0
  map.entities.forEach((item, index) => {
    if (structure.roles[index] !== 'point') return
    const at = numbers(item.properties.get('origin') ?? '', 3)
    if (!at) return
    total++
    if (kept === room) return
    const classname = item.properties.get('classname') ?? ''
    positions.set(toThree(at[0]!, at[1]!, at[2]!, origin), kept * 3)
    family[kept] = familyOf(classname)
    yaw[kept] = classname.startsWith('info_player') ? yawOf(item) : NaN
    entity[kept] = index
    kept++
  })
  return {
    positions: positions.slice(0, kept * 3),
    family: family.slice(0, kept),
    yaw: yaw.slice(0, kept),
    entity: entity.slice(0, kept),
    total,
    truncated: total > kept,
  }
}

function spawnsOf(map: QuakeMap, structure: MapStructure, origin: readonly number[]): ViewerSpawn[] {
  const found: ViewerSpawn[] = []
  for (const classname of SPAWN_CLASSES) {
    for (const index of structure.playerStarts) {
      if (found.length === VIEWER_LIMITS.spawns) return found
      const start = map.entities[index]!
      if (start.properties.get('classname') !== classname) continue
      const at = numbers(start.properties.get('origin') ?? '', 3)
      if (at) found.push({ position: toThree(at[0]!, at[1]!, at[2]!, origin), yaw: yawOf(start) })
    }
  }
  return found
}

function boxOfPoints(points: Float32Array): Box3 | null {
  if (points.length === 0) return null
  const box: Box3 = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] }
  for (let i = 0; i < points.length; i++) {
    box.min[i % 3] = Math.min(box.min[i % 3]!, points[i]!)
    box.max[i % 3] = Math.max(box.max[i % 3]!, points[i]!)
  }
  return box
}

/** Built brushes that lie further from the framed box than the box is wide. */
function outliersOf(geometry: QuakeGeometry): number {
  const box = geometry.framingBounds
  if (!box) return 0
  const reach = Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2])
  let count = 0
  for (let brush = 0; brush < geometry.brushBuilt.length; brush++) {
    if (geometry.brushBuilt[brush] !== 1) continue
    for (let axis = 0; axis < 3; axis++) {
      if (geometry.brushBounds[brush * 6 + axis]! > box.max[axis]! + reach || geometry.brushBounds[brush * 6 + 3 + axis]! < box.min[axis]! - reach) {
        count++
        break
      }
    }
  }
  return count
}

/** The surfaces that show a texture's picture. */
const TEXTURED: ReadonlySet<Surface> = new Set<Surface>([SURFACE.normal, SURFACE.moving, SURFACE.liquid, SURFACE.cutout])

/** `input` is the map's bytes, or the map already parsed from them (it is not changed). */
export function buildViewerScene(input: Uint8Array | QuakeMap, textureSizes: readonly ViewerTextureSize[], options: ViewerSceneOptions = {}): ViewerScene {
  // Only a parsed map has brushes counted: anything else goes to the parser, which refuses what is not bytes.
  const map = input && 'brushCount' in input ? input : parseMap(input)
  const structure = mapStructure(map)

  const faceCounts = new Uint32Array(map.textureNames.length)
  for (const texture of map.faceTexture) faceCounts[texture]!++
  const given = new Map(textureSizes.map((t) => [t.name, t]))
  const sizes = new Float64Array(map.textureNames.length * 2)
  const textures = map.textureNames.map((raw, index): ViewerTexture => {
    // The names given come from the stored row, which holds them in their stored form.
    const stored = storedName(raw).text
    const size = given.get(raw) ?? given.get(stored)
    if (size) {
      sizes[index * 2] = size.width
      sizes[index * 2 + 1] = size.height
    }
    return { name: stored, source: size ? size.name : null, faces: faceCounts[index]! }
  })

  const geometry = buildGeometry(map, structure, { textureSizes: sizes, stop: options.stop, workBudget: options.workBudget })
  const { origin, indices, ranges, batches } = geometry
  const vertices = geometry.positions.length / 3

  const positions = new Float32Array(vertices * 3)
  const shade = new Float32Array(vertices)
  for (let v = 0; v < vertices; v++) {
    const at = v * 3
    positions[at] = geometry.positions[at]! / VIEWER_UNIT
    positions[at + 1] = geometry.positions[at + 2]! / VIEWER_UNIT
    positions[at + 2] = 0 - geometry.positions[at + 1]! / VIEWER_UNIT
    const x = geometry.normals[at]!
    const y = geometry.normals[at + 1]!
    const z = geometry.normals[at + 2]!
    const level = x * x * (x > 0 ? SHADE.east : SHADE.west) + y * y * (y > 0 ? SHADE.north : SHADE.south) + z * z * (z > 0 ? SHADE.up : SHADE.down)
    // Vertex colours are linear; the levels above are what the screen should show.
    shade[v] = Math.min(1, level) ** 2.2
  }

  const triggerEntity = new Uint8Array(map.entities.length)
  const entityFlags = new Uint8Array(map.entities.length)
  map.entities.forEach((item, index) => {
    const surface = entitySurface(item.properties.get('classname'))
    if (surface === SURFACE.trigger) triggerEntity[index] = 1
    if (structure.roles[index] === 'brush') entityFlags[index] = BRUSH_ENTITY | (surface === SURFACE.moving ? MOVING : 0)
  })
  const vertexFlags = new Uint8Array(vertices)
  for (let r = 0; r + RANGE_STRIDE <= ranges.length; r += RANGE_STRIDE) {
    const flags = entityFlags[ranges[r + 3]!]!
    if (flags === 0) continue
    for (let i = ranges[r]!; i < ranges[r]! + ranges[r + 1]!; i++) vertexFlags[indices[i]!] = flags
  }

  const missing = new Set<number>()
  for (const batch of batches) {
    if (batch.texture >= 0 && TEXTURED.has(batch.surface) && textures[batch.texture]!.source === null && map.textureNames[batch.texture] !== TEXTURE_OVERFLOW_NAME) {
      missing.add(batch.texture)
    }
  }
  const missingNames = [...new Set([...missing].sort((a, b) => a - b).map((i) => textures[i]!.name))]

  const authorHidden = new Uint8Array(map.entities.length)
  for (const item of structure.layersAndGroups) if (item.hidden) authorHidden[item.entity] = 1
  const items = structure.layersAndGroups.slice(0, VIEWER_LIMITS.listedItems).map(
    (item): ViewerItem => ({
      entity: item.entity,
      kind: item.kind,
      // Cut first: cleaning a long run of control characters is slow.
      name: holdsAbsolutePath(item.name) ? HIDDEN_PATH : displayText(item.name.slice(0, VIEWER_LIMITS.nameChars)),
      hidden: item.hidden,
      omitFromExport: item.omitFromExport,
      parent: structure.parents[item.entity]!,
    }),
  )

  const message = storedFreeText(map.entities[structure.roles.indexOf('worldspawn')]?.properties.get('message')).text
  const layerCount = structure.layersAndGroups.filter((item) => item.kind === 'layer').length

  const markers = markersOf(map, structure, origin)
  const spawns = spawnsOf(map, structure, origin)

  let brushesDrawn = 0
  for (const built of geometry.brushBuilt) brushesDrawn += built
  const warned = (kind: string): number => map.warnings.find((w) => w.kind === kind)?.count ?? 0
  const invalid = Object.values(geometry.droppedBrushes).reduce((sum, n) => sum + n, 0) + warned('brush-too-many-faces') + warned('brush-empty')
  const notices: ViewerScene['notices'] = []
  const note = (kind: ViewerNoticeKind, count: number) => {
    if (count > 0) notices.push({ kind, count })
  }
  note('approximate-uv', geometry.approximateUvFaces)
  note('patches', map.patchCount)
  note('brush-primitives', map.primitiveCount)
  note('invalid-brushes', invalid)
  // The count is of the brushes not drawn, those dropped as invalid before the stop included.
  if (geometry.partial) note(`partial-${geometry.partial}`, map.brushCount - brushesDrawn)
  note('outliers', outliersOf(geometry))
  note('markers-truncated', markers.total - markers.entity.length)

  const pick = buildPickData({
    positions,
    normals: geometry.normals,
    indices,
    ranges,
    batches,
    brushCount: map.brushCount,
    triggerEntity,
    markerPositions: markers.positions,
  })

  return {
    title: message?.trim() ? shownText(message).text : null,
    layerCount,
    groupCount: structure.layersAndGroups.length - layerCount,
    positions,
    uvs: geometry.uvs,
    shade,
    vertexFlags,
    indices,
    batches,
    ranges,
    triggerEntity,
    parents: structure.parents,
    authorHidden,
    textures,
    missingTextures: missingNames.slice(0, VIEWER_LIMITS.listedMissingTextures),
    missingTotal: missingNames.length,
    items,
    itemsTotal: structure.layersAndGroups.length,
    markers,
    pick,
    entities: buildEntityTable(map, structure, { brushBounds: geometry.brushBounds, brushBuilt: geometry.brushBuilt, origin }, { unit: VIEWER_UNIT, familyOf, yawOf }),
    origin: [origin[0]!, origin[1]!, origin[2]!],
    spawns,
    spawn: spawns[0] ?? null,
    framingBounds: boxToThree(geometry.framingBounds, origin) ?? boxOfPoints(markers.positions),
    bounds: boxToThree(geometry.bounds, origin) ?? boxOfPoints(markers.positions),
    counts: { entities: map.entities.length, brushes: map.brushCount, brushesDrawn, faces: map.faceCount },
    notices,
  }
}

/** The arrays to move, not copy, out of a worker. */
export function transferListOf(scene: ViewerScene): ArrayBuffer[] {
  const { markers } = scene
  const arrays = [
    scene.positions,
    scene.uvs,
    scene.shade,
    scene.vertexFlags,
    scene.indices,
    scene.ranges,
    scene.triggerEntity,
    scene.parents,
    scene.authorHidden,
    markers.positions,
    markers.family,
    markers.yaw,
    markers.entity,
    ...Object.values(scene.pick),
  ]
  return [...new Set([...arrays.map((a) => a.buffer as ArrayBuffer), ...entityBuffers(scene.entities)])]
}

/** What the person has switched on. */
export interface ViewerView {
  /** Per entity: 1 for a layer or group that is switched off. What it holds is hidden too. */
  hidden: Uint8Array
  /** Tool and trigger brushes. */
  showTools: boolean
  showSky: boolean
}

export const defaultView = (scene: ViewerScene): ViewerView => ({ hidden: scene.authorHidden.slice(), showTools: false, showSky: true })

function effectiveHidden(scene: ViewerScene, view: ViewerView): Uint8Array {
  const hidden = view.hidden.slice()
  inheritFlags(scene.parents, [hidden])
  return hidden
}

/**
 * Writes the triangles that are visible into `out` (as long as `scene.indices`, allocated once) and
 * returns where each batch's triangles now start and how many indices it has.
 */
export function writeVisibleIndices(scene: ViewerScene, view: ViewerView, out: Uint32Array): { start: number; count: number }[] {
  const { indices, ranges, triggerEntity } = scene
  const hidden = effectiveHidden(scene, view)
  let written = 0
  let range = 0
  return scene.batches.map((batch) => {
    const start = written
    const end = batch.indexStart + batch.indexCount
    const toolBatch = batch.surface === SURFACE.tool || batch.surface === SURFACE.trigger
    const skyOff = batch.surface === SURFACE.sky && !view.showSky
    // Ranges and batches are both in index order.
    for (; range < ranges.length && ranges[range]! < end; range += RANGE_STRIDE) {
      const entity = ranges[range + 3]!
      if (skyOff || hidden[entity] || ((toolBatch || triggerEntity[entity]) && !view.showTools)) continue
      const first = ranges[range]!
      const count = ranges[range + 1]!
      out.set(indices.subarray(first, first + count), written)
      written += count
    }
    return { start, count: written - start }
  })
}

/** Writes the numbers of the visible markers into `out` and returns how many there are. */
export function writeVisibleMarkers(scene: ViewerScene, view: ViewerView, out: Uint32Array): number {
  const hidden = effectiveHidden(scene, view)
  let count = 0
  for (let i = 0; i < scene.markers.entity.length; i++) if (!hidden[scene.markers.entity[i]!]) out[count++] = i
  return count
}

/** Vertex colours: the baked brightness, tinted blue for movers, and for all brush entities on request. */
export function paintColors(scene: ViewerScene, highlightBrushEntities: boolean, out: Float32Array): void {
  const tinted = highlightBrushEntities ? BRUSH_ENTITY | MOVING : MOVING
  for (let v = 0; v < scene.shade.length; v++) {
    const blue = (scene.vertexFlags[v]! & tinted) !== 0
    const level = scene.shade[v]!
    out[v * 3] = blue ? level * BLUE[0] : level
    out[v * 3 + 1] = blue ? level * BLUE[1] : level
    out[v * 3 + 2] = blue ? level * BLUE[2] : level
  }
}
