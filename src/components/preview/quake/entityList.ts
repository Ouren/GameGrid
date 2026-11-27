/**
 * The entity list's model (docs/engines/quake.md §2.7, §4.5): the classname filter, the pages and the
 * words for one entity. Pure. At most one page of rows is ever rendered.
 */
import { PAIR_CUT, TARGET, type EntityTable } from '@/engine/quake/entities'
import { RANGE_STRIDE, SURFACE } from '@/engine/quake/geometryTypes'
import type { PickFilter } from '@/engine/quake/pick'
import { MARKER_FAMILY, VIEWER_LIMITS, type MarkerFamily, type ViewerScene } from '@/engine/quake/viewerScene'

import { READOUT } from './readout'

/** Rows on one page. */
export const ENTITY_PAGE = 50
/** Characters of a filter that count. */
const FILTER_CHARS = 200

const FAMILY_WORDS: Record<MarkerFamily, string> = {
  [MARKER_FAMILY.light]: 'light marker',
  [MARKER_FAMILY.monster]: 'monster marker',
  [MARKER_FAMILY.item]: 'item, weapon or ammo marker',
  [MARKER_FAMILY.info]: 'info marker',
  [MARKER_FAMILY.other]: 'other marker',
}

const COMPASS = ['east', 'north-east', 'north', 'north-west', 'west', 'south-west', 'south', 'south-east']

export const classnameOf = (table: EntityTable, row: number): string => table.classnames[table.classIndex[row]!] || '(no classname)'

/** In words what the 3D view shows by colour and arrow only. */
export function familyText(table: EntityTable, row: number): string {
  if (table.brush[row]) return 'Brush entity'
  // A point entity has a marker only with a usable origin.
  if (table.target[row] !== TARGET.origin) return 'Point entity, without a marker'
  const words = `Point entity, ${FAMILY_WORDS[table.family[row] as MarkerFamily]}`
  const yaw = table.facing[row]!
  if (Number.isNaN(yaw)) return words
  const turned = ((yaw % 360) + 360) % 360
  return `${words}, its arrow faces ${Math.round(turned) % 360}° (${COMPASS[Math.round(turned / 45) % 8]})`
}

/** Made once for a map, so that typing builds no strings but the filter's own. */
export const lowerClassnames = (table: EntityTable): string[] => table.classnames.map((name) => name.toLowerCase())

/** The rows whose classname contains the filter, ignoring case: each name is looked at once, then each row. */
export function filterEntities(table: EntityTable, lower: readonly string[], filter: string): Uint32Array {
  const wanted = filter.slice(0, FILTER_CHARS).trim().toLowerCase()
  const matches = lower.map((name) => name.includes(wanted))
  const rows = new Uint32Array(table.entity.length)
  let count = 0
  for (let row = 0; row < rows.length; row++) if (matches[table.classIndex[row]!]) rows[count++] = row
  return rows.subarray(0, count)
}

export interface EntityPage {
  rows: number[]
  page: number
  pages: number
  /** The places, from 1, of the first and last row shown among those that match; 0 with none. */
  from: number
  to: number
  /** Matching rows on other pages. */
  notShown: number
}

export function pageOf(matches: Uint32Array, wanted: number): EntityPage {
  const pages = Math.max(1, Math.ceil(matches.length / ENTITY_PAGE))
  const page = Math.min(Math.max(wanted, 0), pages - 1)
  const rows = Array.from(matches.subarray(page * ENTITY_PAGE, (page + 1) * ENTITY_PAGE))
  return { rows, page, pages, from: rows.length ? page * ENTITY_PAGE + 1 : 0, to: page * ENTITY_PAGE + rows.length, notShown: matches.length - rows.length }
}

export interface EntityPair {
  key: string
  value: string
  keyCut: boolean
  valueCut: boolean
}

export interface EntityDetails {
  pairs: EntityPair[]
  /** Keys the entity has that are not here. */
  leftOut: number
  /** Some of it is left out because the map's entity text is over the cap on all of it. */
  sizeCut: boolean
}

export function entityDetails(table: EntityTable, row: number): EntityDetails {
  const pairs: EntityPair[] = []
  for (let p = table.pairStart[row]!; p < table.pairStart[row + 1]!; p++) {
    const cut = table.pairCut[p]!
    pairs.push({ key: table.pairs[p * 2]!, value: table.pairs[p * 2 + 1]!, keyCut: (cut & PAIR_CUT.key) !== 0, valueCut: (cut & PAIR_CUT.value) !== 0 })
  }
  return { pairs, leftOut: table.keyCount[row]! - pairs.length, sizeCut: table.sizeCut[row] === 1 }
}

/** Why there is no "Go to" for an entity, or null when there is one. */
export function noGoToReason(table: EntityTable, row: number): string | null {
  const target = table.target[row]
  if (target === TARGET.bounds || target === TARGET.origin) return null
  if (target === TARGET.badOrigin) return 'its origin is not three numbers within the map limits'
  // A brush entity whose brushes were all dropped or are patches is still a brush entity.
  return table.brush[row] ? 'none of its brushes are drawn and it has no origin' : 'it has no origin and no brushes'
}

/**
 * What is announced when the person asks for what is under the crosshair: nothing is announced by
 * itself. `under` is a row, or one of READOUT.
 */
export function crosshairText(table: EntityTable, under: number): string {
  if (under === READOUT.nothing) return 'Nothing under the crosshair.'
  if (under === READOUT.world) return 'Under the crosshair: the world.'
  return `Under the crosshair: ${classnameOf(table, under)}. ${familyText(table, under)}. Its keys are listed beside the view.`
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The line above the list. */
export function listSummary(shown: EntityPage, matches: number, total: number): string {
  if (total === 0) return 'This map has no point or brush entities.'
  if (matches === 0) return 'No entity matches the filter.'
  const others = total - matches
  const filtered = others === 0 ? '' : ` ${others} of ${total} ${others === 1 ? 'does' : 'do'} not match the filter.`
  if (shown.notShown === 0) return `${count(matches, 'entity', 'entities')} shown.${filtered}`
  return `Showing ${shown.from} to ${shown.to} of ${matches} entities: ${shown.notShown} ${shown.notShown === 1 ? 'is on another page' : 'are on other pages'}.${filtered}`
}

/** What keeps an entity of the list from being drawn: switches that are off, or the marker limit. */
export type Unshown = { kind: 'off'; remedy: string } | { kind: 'no-marker' }

/** How an entity's brushes are drawn: always, with one switch on, or only with both. */
const DRAWN = { always: 1, tool: 2, sky: 4, toolAndSky: 8 } as const

type Drawn = Pick<ViewerScene, 'batches' | 'ranges' | 'triggerEntity' | 'markers' | 'entities'>
const drawnByScene = new WeakMap<ViewerScene['ranges'], { surfaces: Map<number, number>; marked: Set<number> }>()

/** Worked out once for a map: the ranges can be as many as the brushes. */
function drawnOf(scene: Drawn) {
  let known = drawnByScene.get(scene.ranges)
  if (known && known.marked.size === scene.markers.entity.length) return known
  const surfaces = new Map<number, number>()
  let range = 0
  for (const batch of scene.batches) {
    const end = batch.indexStart + batch.indexCount
    const tool = batch.surface === SURFACE.tool || batch.surface === SURFACE.trigger
    for (; range < scene.ranges.length && scene.ranges[range]! < end; range += RANGE_STRIDE) {
      const entity = scene.ranges[range + 3]!
      const needsTools = tool || Boolean(scene.triggerEntity[entity])
      const needsSky = batch.surface === SURFACE.sky
      // As writeVisibleIndices has it: a sky face of a trigger is drawn only with both switches on.
      const bit = needsTools && needsSky ? DRAWN.toolAndSky : needsTools ? DRAWN.tool : needsSky ? DRAWN.sky : DRAWN.always
      surfaces.set(entity, (surfaces.get(entity) ?? 0) | bit)
    }
  }
  known = { surfaces, marked: new Set(scene.markers.entity) }
  drawnByScene.set(scene.ranges, known)
  return known
}

/** Null when something of the entity is drawn, or when it has nothing that could be. */
export function notShown(scene: Drawn, row: number, filter: PickFilter): Unshown | null {
  const entity = scene.entities.entity[row]!
  const { surfaces, marked } = drawnOf(scene)
  const off: string[] = []
  const brush = Boolean(scene.entities.brush[row])
  const bits = brush ? (surfaces.get(entity) ?? 0) : 0
  // Nothing of it could ever be drawn: no layer and no switch is worth naming.
  if (brush ? !bits : scene.entities.target[row] !== TARGET.origin) return null
  if (filter.hidden[entity]) off.push('its layer or group')
  if (brush) {
    const both = (bits & DRAWN.toolAndSky) !== 0
    const visible =
      (bits & DRAWN.always) !== 0 || ((bits & DRAWN.tool) !== 0 && filter.showTools) || ((bits & DRAWN.sky) !== 0 && filter.showSky) || (both && filter.showTools && filter.showSky)
    if (!visible) {
      const needed = [
        ...(bits & DRAWN.tool && !filter.showTools ? [['Show trigger and tool brushes']] : []),
        ...(bits & DRAWN.sky && !filter.showSky ? [['Show sky']] : []),
      ]
      // One switch is enough where some face needs only it; else every switch that is off is needed.
      const alone = needed.map((one) => one[0]!)
      const together = [...(filter.showTools ? [] : ['Show trigger and tool brushes']), ...(filter.showSky ? [] : ['Show sky'])]
      off.push(alone.length ? alone.join(' or ') : together.join(' and '))
    }
  } else {
    if (!marked.has(entity) && marked.size >= Math.min(VIEWER_LIMITS.markers, scene.markers.entity.length)) return { kind: 'no-marker' }
    if (!filter.showMarkers) off.push('Show point entity markers')
  }
  return off.length ? { kind: 'off', remedy: `turn on ${off.join(' and ')}` } : null
}

/** What "Go to" adds to its announcement, so that a view of something else is not taken for the target. */
export function goToNote(unshown: Unshown | null): string {
  if (!unshown) return ''
  return unshown.kind === 'off' ? `It is not shown: ${unshown.remedy}.` : 'It has no marker: the viewer draws at most 20,000.'
}
