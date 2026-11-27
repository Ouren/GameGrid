/**
 * The entities the .map viewer lists and reads out (docs/engines/quake.md §2.7, §4.5), made in the
 * worker. Pure. Every string is untrusted: paths are hidden as in the stored row, each string is cut,
 * and all the text together is capped, so that no map makes the page hold much more than that.
 */
import { numbers } from './analyze'
import { keptName, shownText, shownValue } from './storedText'
import type { MapStructure, QuakeEntity, QuakeMap } from './types'

/** Shown for a classname that did not fit in the text budget: it is not the same as having none. */
const CLASSNAME_LEFT_OUT = '(classname left out: too much entity text)'

export const ENTITY_LIMITS = {
  /** Keys shown of one entity, the first in file order. */
  keys: 32,
  /** All text that leaves the worker: the characters of the classnames, keys and values... */
  textBudget: 8_000_000,
  /** ...plus this for each classname and each pair, so that empty strings are not free. */
  textCost: 8,
} as const

/** Values of `EntityTable.target`: where "Go to" can go. */
export const TARGET = { noOrigin: 0, origin: 1, bounds: 2, badOrigin: 3 } as const

/** Bits of `EntityTable.pairCut`. */
export const PAIR_CUT = { key: 1, value: 2 } as const

/** One row per point or brush entity, in file order: never the world, a layer or a group. */
export interface EntityTable {
  /** Per row: the map entity. */
  entity: Uint32Array
  /** Per map entity: its row, or -1. */
  rowOfEntity: Int32Array
  /** Per row: an index into `classnames`. */
  classIndex: Uint32Array
  /** Each classname once, as shown. */
  classnames: string[]
  /** Per row: the marker family (MARKER_FAMILY), also of a brush entity, which has no marker. */
  family: Uint8Array
  /** Per row: 1 for a brush entity. */
  brush: Uint8Array
  /** Per row: for a player start, where its marker's arrow points (degrees, 90 north); else NaN. */
  facing: Float32Array
  /** Per row: how many keys the file gives it. */
  keyCount: Uint32Array
  /** Row r has the pairs `pairStart[r] .. pairStart[r + 1] - 1`. */
  pairStart: Uint32Array
  /** Key, value, key, value... as shown. */
  pairs: string[]
  /** Per pair: PAIR_CUT bits. */
  pairCut: Uint8Array
  /** Per row: 1 when it lost keys or its classname to the cap on all text. */
  sizeCut: Uint8Array
  /** How many rows did. */
  rowsCut: number
  /** Per row: TARGET. */
  target: Uint8Array
  /** Per row, six numbers in viewer space (min, max): the brushes' box, or the origin twice. */
  targetBox: Float32Array
}

export interface EntityTableGeometry {
  /** Six numbers per brush of the map, in map units. */
  brushBounds: Float32Array
  /** Per brush: 1 when it is drawn. */
  brushBuilt: Uint8Array
  /** The map point at the viewer's zero. */
  origin: readonly number[]
}

export interface EntityTableOptions {
  /** For tests. Never above ENTITY_LIMITS.textBudget. */
  textBudget?: number
  /** Map units per viewer unit. */
  unit?: number
  familyOf?: (classname: string) => number
  yawOf?: (entity: QuakeEntity) => number
}

/** The box, in map units, of each entity's drawn brushes. Min above max for one with none. */
function brushBoxes(map: QuakeMap, geometry: EntityTableGeometry): Float64Array {
  const boxes = new Float64Array(map.entities.length * 6)
  for (let e = 0; e < map.entities.length; e++) {
    boxes.fill(Infinity, e * 6, e * 6 + 3)
    boxes.fill(-Infinity, e * 6 + 3, e * 6 + 6)
  }
  for (let brush = 0; brush < geometry.brushBuilt.length; brush++) {
    if (geometry.brushBuilt[brush] !== 1) continue
    const at = map.brushEntity[brush]! * 6
    for (let a = 0; a < 3; a++) {
      boxes[at + a] = Math.min(boxes[at + a]!, geometry.brushBounds[brush * 6 + a]!)
      boxes[at + 3 + a] = Math.max(boxes[at + 3 + a]!, geometry.brushBounds[brush * 6 + 3 + a]!)
    }
  }
  return boxes
}

export function buildEntityTable(map: QuakeMap, structure: MapStructure, geometry: EntityTableGeometry, options: EntityTableOptions = {}): EntityTable {
  const unit = options.unit ?? 32
  const listed: number[] = []
  const rowOfEntity = new Int32Array(map.entities.length).fill(-1)
  structure.roles.forEach((role, index) => {
    if (role === 'point' || role === 'brush') rowOfEntity[index] = listed.push(index) - 1
  })
  const rows = listed.length
  let left = Math.max(0, Math.min(options.textBudget ?? ENTITY_LIMITS.textBudget, ENTITY_LIMITS.textBudget))
  const sizeCut = new Uint8Array(rows)

  // Classnames first: the name of every entity is worth more than the keys of the first ones.
  const classnames: string[] = []
  const known = new Map<string, number>()
  const classIndex = new Uint32Array(rows)
  const family = new Uint8Array(rows)
  const facing = new Float32Array(rows).fill(NaN)
  /** The entry for names that no longer fit. */
  let unsent = -1
  listed.forEach((index, row) => {
    const item = map.entities[index]!
    const raw = item.properties.get('classname') ?? ''
    family[row] = options.familyOf?.(raw) ?? 0
    if (structure.roles[index] === 'point' && raw.startsWith('info_player')) facing[row] = options.yawOf?.(item) ?? 0
    const name = shownText(keptName(raw).text).text
    let at = known.get(name)
    if (at === undefined) {
      const cost = name.length + ENTITY_LIMITS.textCost
      if (cost > left) {
        sizeCut[row] = 1
        if (unsent < 0) unsent = classnames.push(CLASSNAME_LEFT_OUT) - 1
        classIndex[row] = unsent
        return
      }
      left -= cost
      at = classnames.push(name) - 1
      known.set(name, at)
    }
    classIndex[row] = at
  })

  const keyCount = new Uint32Array(rows)
  const pairStart = new Uint32Array(rows + 1)
  const pairs: string[] = []
  const cuts: number[] = []
  let full = false
  listed.forEach((index, row) => {
    const { properties } = map.entities[index]!
    keyCount[row] = properties.size
    let shown = 0
    for (const [rawKey, rawValue] of properties) {
      if (shown === ENTITY_LIMITS.keys) break
      // Once the cap is reached, no further value is even looked at.
      if (!full) {
        const key = shownText(keptName(rawKey).text)
        const value = shownValue(rawKey, rawValue)
        const cost = key.text.length + value.text.length + ENTITY_LIMITS.textCost
        if (cost <= left) {
          left -= cost
          pairs.push(key.text, value.text)
          cuts.push((key.cut ? PAIR_CUT.key : 0) | (value.cut ? PAIR_CUT.value : 0))
          shown++
          continue
        }
        full = true
      }
      sizeCut[row] = 1
      break
    }
    pairStart[row + 1] = cuts.length
  })

  const boxes = brushBoxes(map, geometry)
  const brush = new Uint8Array(rows)
  const target = new Uint8Array(rows)
  const targetBox = new Float32Array(rows * 6)
  const [ox, oy, oz] = geometry.origin as [number, number, number]
  /** A map box as a viewer box: north is -z, so the y ends swap. */
  const put = (row: number, min: ArrayLike<number>, max: ArrayLike<number>) => {
    targetBox.set([(min[0]! - ox) / unit, (min[2]! - oz) / unit, (oy - max[1]!) / unit, (max[0]! - ox) / unit, (max[2]! - oz) / unit, (oy - min[1]!) / unit], row * 6)
  }
  listed.forEach((index, row) => {
    brush[row] = structure.roles[index] === 'brush' ? 1 : 0
    const at = index * 6
    if (boxes[at]! <= boxes[at + 3]!) {
      target[row] = TARGET.bounds
      put(row, boxes.subarray(at, at + 3), boxes.subarray(at + 3, at + 6))
      return
    }
    const text = map.entities[index]!.properties.get('origin')
    const origin = text === undefined ? null : numbers(text, 3)
    target[row] = origin ? TARGET.origin : text === undefined ? TARGET.noOrigin : TARGET.badOrigin
    if (origin) put(row, origin, origin)
  })

  let rowsCut = 0
  for (const cut of sizeCut) rowsCut += cut

  return {
    entity: Uint32Array.from(listed),
    rowOfEntity,
    classIndex,
    classnames,
    family,
    brush,
    facing,
    keyCount,
    pairStart,
    pairs,
    pairCut: Uint8Array.from(cuts),
    sizeCut,
    rowsCut,
    target,
    targetBox,
  }
}

/** The table's typed arrays, to move out of a worker. The strings are copied. */
export function entityBuffers(table: EntityTable): ArrayBuffer[] {
  return Object.values(table).flatMap((value) => (ArrayBuffer.isView(value) ? [value.buffer as ArrayBuffer] : []))
}
