/**
 * What is under a point of the .map viewer's picture (docs/engines/quake.md §2.3). Pure: no DOM, no
 * Node, no clock. Everything is in the viewer's space.
 *
 * The rule is "what is drawn there". The ray is first cut to what the camera draws (near, far and the
 * ceiling cut). A brush is then hit only where the cut ray ENTERS it through a face that is drawn:
 * faces are drawn from outside only, so a brush around the eye, or one the cut has opened, is looked
 * through, and so is one entered through a hidden trigger, tool or sky face. Point-entity markers
 * follow the same rule, as balls of their drawn size. Not seen: the holes of a cut-out texture.
 *
 * Broad phase: a tree of boxes over the brushes and markers, split at the middle item of the longest
 * axis. It splits by rank, not by size, so one huge brush or one at the coordinate limit cannot crowd
 * the rest into one place; it has fewer than two nodes per item and a depth of about log2(items).
 * Narrow phase: the ray is clipped against the brush's planes (a box is wrong for a slope).
 * One pick looks at each node, brush, plane and marker at most once, so even when every box lies on
 * the ray its cost grows only linearly: at most 262,144 brushes, 1,500,000 planes (§6) and 20,000
 * markers.
 */
import { RANGE_STRIDE, SURFACE, type GeometryBatch } from './geometryTypes'
import { inheritFlags } from './structure'

/** A marker is drawn as an octahedron of this radius, in viewer units. */
export const PICK_MARKER_RADIUS = 0.3
/** Items in one leaf of the tree, at most. */
export const PICK_LEAF = 8

/** Bits of `PickData.planeNeeds`: what must be shown for a face to be drawn. */
const NEEDS_TOOLS = 1
const NEEDS_SKY = 2

/** Numbers per plane: nx ny nz d. Inside the brush, n.x <= d for each of its planes. */
const PLANE = 4

/** Flat arrays, so that a worker can transfer them. */
export interface PickData {
  /** Brush b has planes `planeStart[b] .. planeStart[b + 1] - 1`. Only brushes that are drawn. */
  planeStart: Uint32Array
  planes: Float32Array
  planeNeeds: Uint8Array
  /** Per brush: its map entity. */
  brushEntity: Uint32Array
  /** Six numbers per item (min, max). Items are the brushes, then the markers in marker order. */
  itemBoxes: Float32Array
  /** The item numbers in the order of the tree's leaves. */
  order: Uint32Array
  /** Six numbers per node. Node 0 is the root, and a node's first child is the next node. */
  nodeBox: Float32Array
  /** Two numbers per node. A leaf: its first place in `order`, and how many. Else: the second child, and 0. */
  nodeInfo: Uint32Array
}

export interface PickInput {
  /** Viewer space, three per vertex. */
  positions: Float32Array
  /** MAP space, three per vertex: the outward normal of its face. */
  normals: Float32Array
  indices: Uint32Array
  ranges: Uint32Array
  batches: readonly GeometryBatch[]
  /** How many brushes the map has, drawn or not. */
  brushCount: number
  triggerEntity: Uint8Array
  /** Viewer space, three per marker. */
  markerPositions: Float32Array
}

/** Calls `each` once per face polygon, with its brush, entity, first vertex, corners and needs. */
function eachPolygon(input: PickInput, each: (brush: number, entity: number, first: number, from: number, to: number, needs: number) => void): void {
  const { indices, ranges, batches, triggerEntity } = input
  let batch = 0
  for (let r = 0; r < ranges.length; r += RANGE_STRIDE) {
    const start = ranges[r]!
    const end = start + ranges[r + 1]!
    const brush = ranges[r + 2]!
    const entity = ranges[r + 3]!
    // Ranges and batches are both in index order.
    while (start >= batches[batch]!.indexStart + batches[batch]!.indexCount) batch++
    const surface = batches[batch]!.surface
    let needs = surface === SURFACE.tool || surface === SURFACE.trigger || triggerEntity[entity] ? NEEDS_TOOLS : 0
    if (surface === SURFACE.sky) needs |= NEEDS_SKY
    // A polygon is a fan: its triangles share their first corner.
    let from = start
    for (let i = start + 3; i <= end; i += 3) {
      if (i < end && indices[i] === indices[from]) continue
      each(brush, entity, indices[from]!, from, i, needs)
      from = i
    }
  }
}

/** The items in the order of one axis of their box centres, ties in item order. */
function sortedBy(boxes: Float32Array, count: number, axis: number): Uint32Array {
  const centres = new Float64Array(count)
  for (let i = 0; i < count; i++) centres[i] = boxes[i * 6 + axis]! + boxes[i * 6 + 3 + axis]!
  const order = new Uint32Array(count)
  for (let i = 0; i < count; i++) order[i] = i
  return order.sort((a, b) => centres[a]! - centres[b]! || a - b)
}

/** Without recursion. Three lists, one per axis, stay sorted while they are split, so a node costs its size. */
function buildTree(boxes: Float32Array, count: number): Pick<PickData, 'order' | 'nodeBox' | 'nodeInfo'> {
  const lists = [0, 1, 2].map((axis) => sortedBy(boxes, count, axis))
  const scratch = new Uint32Array(count)
  const left = new Uint8Array(count)
  const room = count === 0 ? 0 : 2 * Math.ceil(count / (PICK_LEAF / 2))
  const nodeBox = new Float32Array(room * 6)
  const nodeInfo = new Uint32Array(room * 2)
  const order = new Uint32Array(count)
  let nodes = 0
  const centre = (item: number, axis: number) => boxes[item * 6 + axis]! + boxes[item * 6 + 3 + axis]!
  /** Triples of start, end and the node whose second child this is (-1 for none). */
  const stack: number[] = count === 0 ? [] : [0, count, -1]
  while (stack.length > 0) {
    const parent = stack.pop()!
    const end = stack.pop()!
    const start = stack.pop()!
    const node = nodes++
    if (parent >= 0) nodeInfo[parent * 2] = node

    for (let a = 0; a < 3; a++) {
      nodeBox[node * 6 + a] = Infinity
      nodeBox[node * 6 + 3 + a] = -Infinity
    }
    for (let i = start; i < end; i++) {
      const item = lists[0]![i]!
      for (let a = 0; a < 3; a++) {
        if (boxes[item * 6 + a]! < nodeBox[node * 6 + a]!) nodeBox[node * 6 + a] = boxes[item * 6 + a]!
        if (boxes[item * 6 + 3 + a]! > nodeBox[node * 6 + 3 + a]!) nodeBox[node * 6 + 3 + a] = boxes[item * 6 + 3 + a]!
      }
    }

    if (end - start <= PICK_LEAF) {
      nodeInfo[node * 2] = start
      nodeInfo[node * 2 + 1] = end - start
      order.set(lists[0]!.subarray(start, end), start)
      continue
    }

    let axis = 0
    let widest = -Infinity
    for (let a = 0; a < 3; a++) {
      const spread = centre(lists[a]![end - 1]!, a) - centre(lists[a]![start]!, a)
      if (spread > widest) {
        widest = spread
        axis = a
      }
    }
    const middle = (start + end) >> 1
    for (let i = start; i < end; i++) left[lists[axis]![i]!] = i < middle ? 1 : 0
    for (let a = 0; a < 3; a++) {
      if (a === axis) continue
      const list = lists[a]!
      let low = start
      let high = 0
      for (let i = start; i < end; i++) {
        const item = list[i]!
        if (left[item]) list[low++] = item
        else scratch[high++] = item
      }
      list.set(scratch.subarray(0, high), low)
    }
    // The first half is taken next, so it becomes the next node.
    stack.push(middle, end, node, start, middle, -1)
  }
  return { order, nodeBox: nodeBox.slice(0, nodes * 6), nodeInfo: nodeInfo.slice(0, nodes * 2) }
}

export function buildPickData(input: PickInput): PickData {
  const { positions, normals, indices, markerPositions } = input

  // Faces per brush of the map: the drawn brushes then get numbers in map order.
  const faces = new Uint32Array(input.brushCount)
  eachPolygon(input, (brush) => void faces[brush]!++)
  const numberOf = new Int32Array(input.brushCount).fill(-1)
  let brushes = 0
  let planeCount = 0
  for (let brush = 0; brush < faces.length; brush++) {
    if (faces[brush] === 0) continue
    numberOf[brush] = brushes++
    planeCount += faces[brush]!
  }
  const planeStart = new Uint32Array(brushes + 1)
  for (let brush = 0; brush < faces.length; brush++) {
    const number = numberOf[brush]!
    if (number >= 0) planeStart[number + 1] = planeStart[number]! + faces[brush]!
  }

  const markers = markerPositions.length / 3
  const items = brushes + markers
  const planes = new Float32Array(planeCount * PLANE)
  const planeNeeds = new Uint8Array(planeCount)
  const brushEntity = new Uint32Array(brushes)
  const itemBoxes = new Float32Array(items * 6)
  for (let b = 0; b < brushes; b++) {
    itemBoxes.fill(Infinity, b * 6, b * 6 + 3)
    itemBoxes.fill(-Infinity, b * 6 + 3, b * 6 + 6)
  }
  const next = planeStart.slice(0, brushes)
  eachPolygon(input, (brush, entity, first, from, to, needs) => {
    const number = numberOf[brush]!
    brushEntity[number] = entity
    const plane = next[number]!++
    // Map (x, y, z) is viewer (x, z, -y).
    const nx = normals[first * 3]!
    const ny = normals[first * 3 + 2]!
    const nz = 0 - normals[first * 3 + 1]!
    planes[plane * PLANE] = nx
    planes[plane * PLANE + 1] = ny
    planes[plane * PLANE + 2] = nz
    planes[plane * PLANE + 3] = nx * positions[first * 3]! + ny * positions[first * 3 + 1]! + nz * positions[first * 3 + 2]!
    planeNeeds[plane] = needs
    const box = number * 6
    for (let i = from; i < to; i++) {
      const v = indices[i]! * 3
      for (let a = 0; a < 3; a++) {
        const value = positions[v + a]!
        // A little wider than the corners, so that rounding cannot put a face outside its box.
        const pad = 1e-4 + Math.abs(value) * 1e-6
        if (value - pad < itemBoxes[box + a]!) itemBoxes[box + a] = value - pad
        if (value + pad > itemBoxes[box + 3 + a]!) itemBoxes[box + 3 + a] = value + pad
      }
    }
  })
  for (let m = 0; m < markers; m++) {
    for (let a = 0; a < 3; a++) {
      itemBoxes[(brushes + m) * 6 + a] = markerPositions[m * 3 + a]! - PICK_MARKER_RADIUS
      itemBoxes[(brushes + m) * 6 + 3 + a] = markerPositions[m * 3 + a]! + PICK_MARKER_RADIUS
    }
  }

  return { planeStart, planes, planeNeeds, brushEntity, itemBoxes, ...buildTree(itemBoxes, items) }
}

/** What the person has switched on, as far as picking cares. */
export interface PickView {
  /** Per entity: 1 for a layer or group that is switched off. */
  hidden: Uint8Array
  showTools: boolean
  showSky: boolean
  showMarkers: boolean
}

export interface PickFilter {
  /** Per entity: 1 when it, or a layer or group that holds it, is switched off. */
  hidden: Uint8Array
  showTools: boolean
  showSky: boolean
  showMarkers: boolean
}

/** Made when the view changes, not for each pick. */
export function pickFilter(scene: { parents: Int32Array }, view: PickView): PickFilter {
  const hidden = view.hidden.slice()
  inheritFlags(scene.parents, [hidden])
  return { hidden, showTools: view.showTools, showSky: view.showSky, showMarkers: view.showMarkers }
}

export interface PickRay {
  origin: readonly number[]
  /** Any length but zero. */
  direction: readonly number[]
  /** Distances along the ray between which things are drawn. */
  near?: number
  far?: number
  /** The ceiling cut's height (viewer y): nothing above it is drawn. Null or left out: no cut. */
  ceiling?: number | null
}

export interface PickHit {
  kind: 'brush' | 'marker'
  entity: number
  /** The brush's number in the pick data, or the marker's number. */
  index: number
  /** In viewer units. */
  distance: number
}

/** What one pick looked at, added to what is given. For tests and measurements. */
export interface PickStats {
  nodes: number
  brushes: number
  planes: number
  markers: number
}

/** Where the ray enters the box between `low` and `high`, or Infinity when it misses. */
function boxEntry(boxes: Float32Array, at: number, origin: readonly number[], direction: readonly number[], low: number, high: number): number {
  let near = low
  let far = high
  for (let a = 0; a < 3; a++) {
    const d = direction[a]!
    const o = origin[a]!
    if (d === 0) {
      if (o < boxes[at + a]! || o > boxes[at + 3 + a]!) return Infinity
      continue
    }
    let t1 = (boxes[at + a]! - o) / d
    let t2 = (boxes[at + 3 + a]! - o) / d
    if (t1 > t2) {
      const swap = t1
      t1 = t2
      t2 = swap
    }
    if (t1 > near) near = t1
    if (t2 < far) far = t2
    if (near > far) return Infinity
  }
  return near
}

/** The nearest thing drawn along the ray, or null. `markers` are the scene's, as the pick data was built. */
export function pickScene(scene: { pick: PickData; markers: { positions: Float32Array; entity: Uint32Array } }, ray: PickRay, filter: PickFilter, stats?: PickStats): PickHit | null {
  const { pick, markers } = scene
  const { planeStart, planes, planeNeeds, brushEntity, itemBoxes, order, nodeBox, nodeInfo } = pick
  const length = Math.hypot(ray.direction[0]!, ray.direction[1]!, ray.direction[2]!)
  const origin = ray.origin
  if (!(length > 0) || !Number.isFinite(length) || !origin.every(Number.isFinite) || nodeInfo.length === 0) return null
  const direction = [ray.direction[0]! / length, ray.direction[1]! / length, ray.direction[2]! / length]

  // The part of the ray where things are drawn.
  let low = Math.max(ray.near ?? 0, 0)
  let high = ray.far ?? Infinity
  if (ray.ceiling !== undefined && ray.ceiling !== null) {
    const rise = direction[1]!
    const crossing = (ray.ceiling - origin[1]!) / rise
    if (rise > 0) high = Math.min(high, crossing)
    else if (rise < 0) low = Math.max(low, crossing)
    else if (origin[1]! > ray.ceiling) return null
  }
  if (!(low <= high)) return null

  const brushes = brushEntity.length
  const shown = (filter.showTools ? NEEDS_TOOLS : 0) | (filter.showSky ? NEEDS_SKY : 0)
  let best = Infinity
  let kind: PickHit['kind'] = 'brush'
  let found = -1

  const testBrush = (brush: number): void => {
    if (filter.hidden[brushEntity[brush]!]) return
    if (stats) stats.brushes++
    let enter = -Infinity
    let leave = Infinity
    let face = -1
    const end = planeStart[brush + 1]!
    for (let p = planeStart[brush]!; p < end; p++) {
      if (stats) stats.planes++
      const at = p * PLANE
      const along = planes[at]! * direction[0]! + planes[at + 1]! * direction[1]! + planes[at + 2]! * direction[2]!
      const outside = planes[at]! * origin[0]! + planes[at + 1]! * origin[1]! + planes[at + 2]! * origin[2]! - planes[at + 3]!
      if (Math.abs(along) < 1e-12) {
        if (outside > 0) return
        continue
      }
      const t = -outside / along
      if (along < 0) {
        if (t > enter) {
          enter = t
          face = p
        }
      } else if (t < leave) leave = t
      if (enter > leave || enter > high || enter >= best || leave < low) return
    }
    // Entered before `low`: the face there is not drawn, and from inside nothing of the brush is.
    if (face < 0 || enter < low || (planeNeeds[face]! & ~shown) !== 0) return
    best = enter
    kind = 'brush'
    found = brush
  }

  const testMarker = (marker: number): void => {
    if (!filter.showMarkers || filter.hidden[markers.entity[marker]!]) return
    if (stats) stats.markers++
    const x = markers.positions[marker * 3]! - origin[0]!
    const y = markers.positions[marker * 3 + 1]! - origin[1]!
    const z = markers.positions[marker * 3 + 2]! - origin[2]!
    const along = x * direction[0]! + y * direction[1]! + z * direction[2]!
    // From the ball's centre to the ray: stable far away, where along^2 - |centre|^2 is not.
    const off = (x - along * direction[0]!) ** 2 + (y - along * direction[1]!) ** 2 + (z - along * direction[2]!) ** 2
    const half = PICK_MARKER_RADIUS ** 2 - off
    if (half < 0) return
    const t = along - Math.sqrt(half)
    if (t < low || t > high || t >= best) return
    best = t
    kind = 'marker'
    found = marker
  }

  // Nearer children are looked at first, so that what lies behind a hit is skipped.
  const nodes: number[] = []
  const entries: number[] = []
  const visit = (node: number, entry: number) => {
    nodes.push(node)
    entries.push(entry)
  }
  const rootEntry = boxEntry(nodeBox, 0, origin, direction, low, high)
  if (rootEntry !== Infinity) visit(0, rootEntry)
  while (nodes.length > 0) {
    const node = nodes.pop()!
    if (entries.pop()! >= best) continue
    if (stats) stats.nodes++
    const count = nodeInfo[node * 2 + 1]!
    if (count > 0) {
      const start = nodeInfo[node * 2]!
      for (let i = start; i < start + count; i++) {
        const item = order[i]!
        const entry = boxEntry(itemBoxes, item * 6, origin, direction, low, high)
        if (entry === Infinity || entry >= best) continue
        if (item < brushes) testBrush(item)
        else testMarker(item - brushes)
      }
      continue
    }
    const first = node + 1
    const second = nodeInfo[node * 2]!
    const a = boxEntry(nodeBox, first * 6, origin, direction, low, high)
    const b = boxEntry(nodeBox, second * 6, origin, direction, low, high)
    if (a <= b) {
      if (b !== Infinity) visit(second, b)
      if (a !== Infinity) visit(first, a)
    } else {
      if (a !== Infinity) visit(first, a)
      if (b !== Infinity) visit(second, b)
    }
  }

  if (found < 0) return null
  return { kind, entity: kind === 'brush' ? brushEntity[found]! : markers.entity[found]!, index: found, distance: best }
}
