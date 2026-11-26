/**
 * `.map` bytes to the stored `quake-map` result and the thumbnail's raw pixels (docs/engines/quake.md
 * §2.10, §5). Pure: the worker thread and the in-thread run call this one function, so both give the
 * same result. The caller has already sniffed the file. Bad input throws only `EngineParseError`.
 *
 * Limits: the geometry work budget is deterministic and gives a flagged partial result. The optional
 * clock only stops a run that is far slower than the budget allows; such a result is thrown away
 * (QuakeTimeLimitError), because another run may well finish it. The thumbnail has its own pixel
 * budget and never looks at the clock.
 */
import { LIMITS } from '../limits'
import { buildGeometry } from './geometry'
import { GEOMETRY_LIMITS, type BrushDropReason, type QuakeGeometry } from './geometryTypes'
import { TEXTURE_OVERFLOW_NAME } from './limits'
import { parseMap } from './map'
import { keptName, storedFreeText } from './storedText'
import { mapStructure } from './structure'
import { displayText, wadList } from './text'
import { drawThumbnail, thumbnailHidden, type ThumbnailResult, type ThumbnailStatus } from './thumbnail'
import type { MapDialect, MapStructure, QuakeEntity, QuakeMap, WarningKind } from './types'

export const QUAKE_STORE_LIMITS = {
  /** Texture names stored for one map. */
  textures: 2048,
  /** Textures stored for one WAD. */
  wadTextures: 2048,
  /** Distinct classnames stored for one map. */
  classnames: LIMITS.storedKeys,
  /** Miptex headers read, one ranged read each, from a WAD too large to read whole. */
  rangedMiptexHeaders: 512,
} as const

export type QuakeVariant = 'quake' | 'quake2' | 'quake3' | 'hexen2'
export type DroppedReason = BrushDropReason | 'too-many-faces' | 'empty'

export interface QuakeMapMetadata {
  kind: 'quake-map'
  format: MapDialect
  variant: QuakeVariant
  gameHint: string | null
  formatHint: string | null
  entities: number
  pointEntities: number
  brushEntities: number
  /** Brushes the reader kept. Geometry may still drop some: see droppedBrushes. */
  brushes: number
  faces: number
  patches: number
  /** The sum of droppedBrushes. */
  invalidBrushes: number
  droppedBrushes: { reason: DroppedReason; count: number }[]
  classnames: { name: string; count: number }[]
  classnamesTruncated: boolean
  textures: { name: string; faces: number }[]
  texturesTruncated: boolean
  /** File names only, never paths. */
  wads: string[]
  message: string | null
  sky: string | null
  worldtype: string | null
  mapversion: string | null
  playerStarts: number
  /** The entity origin and yaw in degrees of the start the viewer uses (§4.4). */
  spawn: { origin: [number, number, number]; yaw: number } | null
  /** Quake units, from built geometry only. */
  bounds: { min: [number, number, number]; max: [number, number, number] } | null
  boundsPartial: boolean
  approximateUvFaces: number
  /** Our own words, counts and line numbers: never text from the file. */
  warnings: { kind: WarningKind | 'brush-primitives-skipped' | 'bad-texturing-faces'; count: number; lines: number[] }[]
  /** True when a stored list or string was cut. */
  truncated: boolean
  /** Whether there is a thumbnail, and if not, why (§2.10). The caller sets 'error' if encoding fails. */
  thumbnail: ThumbnailStatus
  /** Added by the caller, not by analyzeQuakeMap: where the run happened. */
  ranIn?: 'worker' | 'inline'
}

export interface QuakeMapAnalysis {
  tags: string[]
  metadata: QuakeMapMetadata
  /** The thumbnail's raw RGBA (QUAKE_THUMBNAIL.size square), when metadata.thumbnail is 'drawn'. */
  image: Uint8Array | null
}

export interface QuakeAnalyzeOptions {
  /** Never above GEOMETRY_LIMITS.workBudget. */
  workBudget?: number
  /** Never above QUAKE_THUMBNAIL.pixelTests. */
  pixelBudget?: number
  /** A cooperative time limit, counted from the start of the call. */
  deadline?: { now: () => number; limitMs: number }
}

/** The run was stopped by the clock alone. Not a property of the file: worth another try. */
export class QuakeTimeLimitError extends Error {
  constructor() {
    super('quake: analysis ran past its time limit')
    this.name = 'QuakeTimeLimitError'
  }
}

export const SPAWN_CLASSES = ['info_player_start', 'info_player_coop', 'info_player_deathmatch']
const VARIANTS = ['quake2', 'quake3', 'hexen2'] as const

const byCountThenName = <T extends { name: string }>(count: (item: T) => number) => {
  return (a: T, b: T): number => count(b) - count(a) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

/** A header hint, else patches (Quake 3), else a count of extra numbers that EVERY face carries. */
function variantOf(map: QuakeMap): QuakeVariant {
  for (const hint of [map.header.format, map.header.game]) {
    const plain = (hint ?? '').slice(0, 64).toLowerCase().replace(/[^a-z0-9]/g, '')
    for (const variant of VARIANTS) if (plain.startsWith(variant)) return variant
  }
  if (map.patchCount > 0 || map.primitiveCount > 0) return 'quake3'
  const first = map.faceTrailing[0]
  if ((first === 3 || first === 1) && map.faceTrailing.every((n) => n === first)) return first === 3 ? 'quake2' : 'hexen2'
  return 'quake'
}

/** `count` finite numbers within the coordinate cap, or null. */
export function numbers(value: string, count: number): number[] | null {
  if (value.length > 256) return null
  const words = value.trim().split(/\s+/)
  if (words.length !== count) return null
  const out = words.map(Number)
  return out.every((n) => Number.isFinite(n) && Math.abs(n) <= GEOMETRY_LIMITS.coordinate) ? out : null
}

/** `angle`, else the yaw of `angles`. -1 and -2 (up and down) face yaw 0. */
export function yawOf(entity: QuakeEntity): number {
  const angle = entity.properties.get('angle')
  const yaw = angle !== undefined ? numbers(angle, 1)?.[0] : numbers(entity.properties.get('angles') ?? '', 3)?.[1]
  return yaw === undefined || yaw === -1 || yaw === -2 ? 0 : yaw
}

export function spawnOf(starts: QuakeEntity[]): QuakeMapMetadata['spawn'] {
  for (const classname of SPAWN_CLASSES) {
    for (const entity of starts) {
      if (entity.properties.get('classname') !== classname) continue
      const origin = numbers(entity.properties.get('origin') ?? '', 3)
      if (origin) return { origin: origin as [number, number, number], yaw: yawOf(entity) }
    }
  }
  return null
}

/**
 * Counts by stored name, most used first, at most `limit` entries. Control characters are replaced
 * only in the entries kept, then names that became equal are merged.
 */
function histogram(items: Iterable<[string, number]>, limit: number) {
  const counts = new Map<string, number>()
  let cut = false
  for (const [raw, count] of items) {
    const name = keptName(raw)
    cut ||= name.cut
    counts.set(name.text, (counts.get(name.text) ?? 0) + count)
  }
  const sorted = (from: Map<string, number>) => [...from].map(([name, count]) => ({ name, count })).sort(byCountThenName((item) => item.count))
  const all = sorted(counts)
  const shown = new Map<string, number>()
  for (const { name, count } of all.slice(0, limit)) {
    const text = displayText(name)
    shown.set(text, (shown.get(text) ?? 0) + count)
  }
  return { list: sorted(shown), truncated: all.length > limit, cut }
}

function* classnamesOf(map: QuakeMap): Generator<[string, number]> {
  for (const entity of map.entities) {
    const classname = entity.properties.get('classname')
    if (classname !== undefined) yield [classname, 1]
  }
}

function droppedOf(map: QuakeMap, geometry: QuakeGeometry): QuakeMapMetadata['droppedBrushes'] {
  const parserCount = (kind: WarningKind): number => map.warnings.find((w) => w.kind === kind)?.count ?? 0
  const counts: [DroppedReason, number][] = [
    ...(Object.entries(geometry.droppedBrushes) as [BrushDropReason, number][]),
    ['too-many-faces', parserCount('brush-too-many-faces')],
    ['empty', parserCount('brush-empty')],
  ]
  return counts
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => (a.reason < b.reason ? -1 : 1))
}

function tagsOf(map: QuakeMap, structure: MapStructure, m: QuakeMapMetadata, usesWad: boolean): string[] {
  const tags = ['quake', 'quake-map']
  if (m.format === 'standard' || m.format === 'mixed') tags.push('quake-standard')
  if (m.format === 'valve220' || m.format === 'mixed') tags.push('valve220')
  if (m.variant !== 'quake') tags.push(`${m.variant}-map`)
  if (m.playerStarts > 0) tags.push('has-player-start')
  if (structure.roles.includes('brush')) tags.push('has-brush-entities')
  if (m.patches > 0) tags.push('has-patches')
  if (map.entities.some((e) => e.properties.has('_tb_linked_group_id'))) tags.push('has-linked-groups')
  if (usesWad) tags.push('uses-wad')
  // No missing-textures tag: it would go stale when a WAD is added later (§5).
  return tags
}

/** The thumbnail of a built map. Any error, here too, only costs the picture. */
function thumbnailOf(map: QuakeMap, structure: MapStructure, geometry: QuakeGeometry, pixelBudget: number | undefined): ThumbnailResult {
  try {
    return drawThumbnail(geometry, { hiddenEntities: thumbnailHidden(map, structure), pixelBudget })
  } catch {
    return { status: 'error', pixels: null, pixelTests: 0 }
  }
}

export function analyzeQuakeMap(bytes: Uint8Array, options: QuakeAnalyzeOptions = {}): QuakeMapAnalysis {
  const { deadline } = options
  const started = deadline ? deadline.now() : 0
  const late = deadline ? () => deadline.now() - started >= deadline.limitMs : undefined

  const map = parseMap(bytes)
  if (late?.()) throw new QuakeTimeLimitError()
  const structure = mapStructure(map)
  const geometry = buildGeometry(map, structure, { workBudget: options.workBudget, stop: late })
  if (geometry.partial === 'time') throw new QuakeTimeLimitError()

  const world = map.entities.find((e) => e.properties.get('classname') === 'worldspawn')
  let cut = false
  const text = (value: string | undefined): string | null => {
    const result = storedFreeText(value)
    cut ||= result.cut
    return result.text
  }

  const classnames = histogram(classnamesOf(map), QUAKE_STORE_LIMITS.classnames)

  const faces = new Uint32Array(map.textureNames.length)
  for (let face = 0; face < map.faceCount; face++) faces[map.faceTexture[face]!]!++
  const namesOverflowed = map.warnings.some((w) => w.kind === 'texture-names-truncated')
  const textures = histogram(
    map.textureNames.flatMap((name, i): [string, number][] => (namesOverflowed && name === TEXTURE_OVERFLOW_NAME ? [] : [[name, faces[i]!]])),
    QUAKE_STORE_LIMITS.textures,
  )
  const texturesTruncated = textures.truncated || namesOverflowed

  const droppedBrushes = droppedOf(map, geometry)
  const warnings: QuakeMapMetadata['warnings'] = map.warnings.map((w) => ({ kind: w.kind, count: w.count, lines: [...w.lines] }))
  if (map.primitiveCount > 0) warnings.push({ kind: 'brush-primitives-skipped', count: map.primitiveCount, lines: [] })
  if (geometry.badTexturingFaces > 0) warnings.push({ kind: 'bad-texturing-faces', count: geometry.badTexturingFaces, lines: [] })

  const starts = structure.playerStarts.map((i) => map.entities[i]!).filter((e) => SPAWN_CLASSES.includes(e.properties.get('classname')!))
  const wad = world?.properties.get('wad')
  const wads = wadList(wad ?? '')

  const metadata: QuakeMapMetadata = {
    kind: 'quake-map',
    format: map.dialect,
    variant: variantOf(map),
    gameHint: text(map.header.game),
    formatHint: text(map.header.format),
    entities: map.entities.length,
    pointEntities: structure.roles.filter((r) => r === 'point').length,
    brushEntities: structure.roles.filter((r) => r === 'brush').length,
    brushes: map.brushCount,
    faces: map.faceCount,
    patches: map.patchCount,
    invalidBrushes: droppedBrushes.reduce((sum, d) => sum + d.count, 0),
    droppedBrushes,
    classnames: classnames.list,
    classnamesTruncated: classnames.truncated,
    textures: textures.list.map(({ name, count }) => ({ name, faces: count })),
    texturesTruncated,
    wads: wads.names,
    message: text(world?.properties.get('message')),
    sky: text(world?.properties.get('sky') ?? world?.properties.get('skyname')),
    worldtype: text(world?.properties.get('worldtype')),
    mapversion: text(world?.properties.get('mapversion')),
    playerStarts: starts.length,
    spawn: spawnOf(starts),
    bounds: geometry.bounds,
    boundsPartial: geometry.partial !== null,
    approximateUvFaces: geometry.approximateUvFaces,
    warnings,
    truncated: false,
    thumbnail: 'nothing-to-draw',
  }
  metadata.truncated = wads.cut || cut || classnames.cut || textures.cut || classnames.truncated || texturesTruncated

  const thumbnail = thumbnailOf(map, structure, geometry, options.pixelBudget)
  metadata.thumbnail = thumbnail.status

  return { tags: tagsOf(map, structure, metadata, (wad ?? '').trim() !== ''), metadata, image: thumbnail.pixels }
}
