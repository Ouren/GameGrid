/**
 * The entity list's model (docs/engines/quake.md §2.7, §4.5): the classname filter, the pages and the
 * words for one entity. Pure. At most one page of rows is ever rendered.
 */
import { PAIR_CUT, TARGET, type EntityTable } from '@/engine/quake/entities'
import { MARKER_FAMILY, type MarkerFamily } from '@/engine/quake/viewerScene'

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
