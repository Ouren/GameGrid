/**
 * Pure, browser-worker-safe decoder for GameMaker GMRoom .yy files used by the interactive 2D Room
 * Viewer. Parses tolerant JSON, flattens nested layer folders in depth order, and safely decodes
 * both uncompressed `TileSerialiseData` and RLE-compressed `TileCompressedData` with strict caps.
 */
import { EngineParseError } from '../errors'
import { boolOf, finiteNum, isObj, nameOf, resourceTypeOf, strOf } from './helpers'
import { parseYy } from './yy'

export const MAX_ROOM_TILES = 4_000_000
export const MAX_ROOM_LAYERS = 512
export const MAX_ROOM_INSTANCES = 50_000
export const MAX_ROOM_ASSETS = 50_000

export interface DecodedTileCell {
  /** Lower 19 bits: 0 is an empty cell; >= 1 is the tile index inside the tileset. */
  index: number
  /** Bit 28: horizontal flip. */
  mirror: boolean
  /** Bit 29: vertical flip. */
  flip: boolean
  /** Bit 30: 90° clockwise rotation. */
  rotate: boolean
}

export function decodeTileCell(raw: number): DecodedTileCell {
  const u = raw >>> 0
  return {
    index: u & 0x7ffff,
    mirror: (u & 0x10000000) !== 0,
    flip: (u & 0x20000000) !== 0,
    rotate: (u & 0x40000000) !== 0,
  }
}

export interface DecodedBackgroundLayer {
  id: number
  kind: 'Background'
  name: string
  depth: number
  visible: boolean
  x: number
  y: number
  colour: number
  spritePath: string | null
  htiled: boolean
  vtiled: boolean
  stretch: boolean
}

export interface DecodedTileLayer {
  id: number
  kind: 'Tile'
  name: string
  depth: number
  visible: boolean
  x: number
  y: number
  tilesetPath: string | null
  cols: number
  rows: number
  /** Row-major tile cells (length = cols * rows, or 0 when empty). */
  data: Uint32Array
}

export interface DecodedAssetItem {
  name: string
  spritePath: string | null
  x: number
  y: number
  scaleX: number
  scaleY: number
  angle: number
  colour: number
}

export interface DecodedAssetLayer {
  id: number
  kind: 'Asset'
  name: string
  depth: number
  visible: boolean
  x: number
  y: number
  assets: DecodedAssetItem[]
}

export interface DecodedInstanceItem {
  name: string
  objectName: string
  objectPath: string | null
  x: number
  y: number
  scaleX: number
  scaleY: number
  rotation: number
  colour: number
  imageIndex: number
  hasCreationCode: boolean
}

export interface DecodedInstanceLayer {
  id: number
  kind: 'Instance'
  name: string
  depth: number
  visible: boolean
  x: number
  y: number
  instances: DecodedInstanceItem[]
}

export interface DecodedPathLayer {
  id: number
  kind: 'Path'
  name: string
  depth: number
  visible: boolean
  x: number
  y: number
  pathPath: string | null
  colour: number
}

export type DecodedRoomLayer =
  | DecodedBackgroundLayer
  | DecodedTileLayer
  | DecodedAssetLayer
  | DecodedInstanceLayer
  | DecodedPathLayer

export interface DecodedRoomView {
  visible: boolean
  xview: number
  yview: number
  wview: number
  hview: number
}

export interface DecodedGmRoom {
  name: string
  width: number
  height: number
  enableViews: boolean
  views: DecodedRoomView[]
  /** Sorted back-to-front (highest depth first, matching GameMaker draw order). */
  layers: DecodedRoomLayer[]
  truncated: boolean
}

/**
 * Decodes either `TileCompressedData` (GameMaker RLE) or `TileSerialiseData` (flat array) into a
 * bounded `Uint32Array` of size `cols * rows`. Refuses RLE/size bombs above `MAX_ROOM_TILES`.
 */
export function decodeTileData(tiles: unknown): { cols: number; rows: number; data: Uint32Array } {
  if (!isObj(tiles)) return { cols: 0, rows: 0, data: new Uint32Array(0) }
  const cols = Math.max(0, Math.floor(finiteNum(tiles.SerialiseWidth) ?? 0))
  const rows = Math.max(0, Math.floor(finiteNum(tiles.SerialiseHeight) ?? 0))
  if (cols === 0 || rows === 0) return { cols: 0, rows: 0, data: new Uint32Array(0) }
  const expected = cols * rows
  if (!Number.isSafeInteger(expected) || expected > MAX_ROOM_TILES) {
    throw new EngineParseError('gamemaker', 'tile layer exceeds maximum tile count')
  }

  if (Array.isArray(tiles.TileCompressedData) && tiles.TileCompressedData.length > 0) {
    const src = tiles.TileCompressedData
    const out = new Uint32Array(expected)
    let pos = 0
    let i = 0
    while (i < src.length && pos < expected) {
      const header = finiteNum(src[i++])
      if (header === undefined || !Number.isInteger(header) || header === 0) {
        throw new EngineParseError('gamemaker', 'invalid compressed tile run')
      }
      if (header < 0) {
        // Negative count: repeat the next single tile value (-header) times.
        const count = -header
        if (count > expected - pos || i >= src.length) {
          throw new EngineParseError('gamemaker', 'compressed tile run exceeds layer bounds')
        }
        const val = (finiteNum(src[i++]) ?? 0) >>> 0
        out.fill(val, pos, pos + count)
        pos += count
      } else {
        // Positive count: read `header` literal tile values.
        const count = header
        if (count > expected - pos || i + count > src.length) {
          throw new EngineParseError('gamemaker', 'compressed tile literals exceed layer bounds')
        }
        for (let k = 0; k < count; k++) {
          out[pos++] = (finiteNum(src[i++]) ?? 0) >>> 0
        }
      }
    }
    return { cols, rows, data: out }
  }

  if (Array.isArray(tiles.TileSerialiseData) && tiles.TileSerialiseData.length > 0) {
    const src = tiles.TileSerialiseData
    const out = new Uint32Array(expected)
    const take = Math.min(expected, src.length)
    for (let i = 0; i < take; i++) {
      out[i] = (finiteNum(src[i]) ?? 0) >>> 0
    }
    return { cols, rows, data: out }
  }

  return { cols, rows, data: new Uint32Array(0) }
}

function refPathOf(ref: unknown): string | null {
  return isObj(ref) && typeof ref.path === 'string' && ref.path.length > 0 ? ref.path.replace(/\\/g, '/') : null
}

/** Parses a GMRoom `.yy` text into a render-ready scene description. Throws `EngineParseError` on invalid input. */
export function decodeRoomForRender(text: string): DecodedGmRoom {
  const root = parseYy(text)
  if (!isObj(root)) throw new EngineParseError('gamemaker', 'room is not an object')
  const rt = resourceTypeOf(root)
  if (rt !== 'GMRoom') throw new EngineParseError('gamemaker', 'file is not a GameMaker room')

  const settings = isObj(root.roomSettings) ? root.roomSettings : null
  const width = finiteNum(settings?.Width) ?? 0
  const height = finiteNum(settings?.Height) ?? 0
  if (width <= 0 || height <= 0) throw new EngineParseError('gamemaker', 'room has invalid dimensions')

  const enableViews = isObj(root.viewSettings) && root.viewSettings.enableViews === true
  const views: DecodedRoomView[] = []
  if (Array.isArray(root.views)) {
    for (const v of root.views.slice(0, 8)) {
      if (!isObj(v)) continue
      const wview = finiteNum(v.wview)
      const hview = finiteNum(v.hview)
      if (!wview || !hview || wview <= 0 || hview <= 0) continue
      views.push({
        visible: v.visible === true,
        xview: finiteNum(v.xview) ?? 0,
        yview: finiteNum(v.yview) ?? 0,
        wview,
        hview,
      })
    }
  }

  const layers: DecodedRoomLayer[] = []
  let truncated = false
  let nextId = 0
  let totalInstances = 0
  let totalAssets = 0

  const stack: { list: unknown[]; parentVisible: boolean; parentX: number; parentY: number }[] = [
    { list: Array.isArray(root.layers) ? root.layers : [], parentVisible: true, parentX: 0, parentY: 0 },
  ]

  while (stack.length > 0) {
    const frame = stack.pop()!
    for (let i = 0; i < frame.list.length; i++) {
      const l = frame.list[i]
      if (!isObj(l)) continue
      if (layers.length >= MAX_ROOM_LAYERS) {
        truncated = true
        break
      }
      const lrt = resourceTypeOf(l)
      const visible = frame.parentVisible && boolOf(l.visible) !== false
      const x = frame.parentX + (finiteNum(l.x) ?? 0)
      const y = frame.parentY + (finiteNum(l.y) ?? 0)
      const depth = finiteNum(l.depth) ?? 0
      const lname = nameOf(l) ?? `layer_${nextId}`

      if (Array.isArray(l.layers) && l.layers.length > 0) {
        stack.push({ list: l.layers, parentVisible: visible, parentX: x, parentY: y })
      }

      if (lrt === 'GMRBackgroundLayer') {
        layers.push({
          id: nextId++,
          kind: 'Background',
          name: lname,
          depth,
          visible,
          x,
          y,
          colour: finiteNum(l.colour) ?? 0xff000000,
          spritePath: refPathOf(l.spriteId),
          htiled: l.htiled === true,
          vtiled: l.vtiled === true,
          stretch: l.stretch === true,
        })
      } else if (lrt === 'GMRTileLayer') {
        const decoded = decodeTileData(l.tiles)
        layers.push({
          id: nextId++,
          kind: 'Tile',
          name: lname,
          depth,
          visible,
          x,
          y,
          tilesetPath: refPathOf(l.tilesetId),
          cols: decoded.cols,
          rows: decoded.rows,
          data: decoded.data,
        })
      } else if (lrt === 'GMRAssetLayer') {
        const assets: DecodedAssetItem[] = []
        if (Array.isArray(l.assets)) {
          for (const a of l.assets) {
            if (!isObj(a)) continue
            if (totalAssets >= MAX_ROOM_ASSETS) {
              truncated = true
              break
            }
            const art = resourceTypeOf(a)
            if (art && art !== 'GMRSpriteGraphic' && !a.spriteId) continue
            const spritePath = refPathOf(a.spriteId)
            if (!spritePath) continue
            totalAssets++
            assets.push({
              name: nameOf(a) ?? 'graphic',
              spritePath,
              x: finiteNum(a.x) ?? 0,
              y: finiteNum(a.y) ?? 0,
              scaleX: finiteNum(a.scaleX) ?? 1,
              scaleY: finiteNum(a.scaleY) ?? 1,
              angle: finiteNum(a.angle) ?? 0,
              colour: finiteNum(a.colour) ?? 0xffffffff,
            })
          }
        }
        layers.push({ id: nextId++, kind: 'Asset', name: lname, depth, visible, x, y, assets })
      } else if (lrt === 'GMRInstanceLayer') {
        const instances: DecodedInstanceItem[] = []
        if (Array.isArray(l.instances)) {
          for (const inst of l.instances) {
            if (!isObj(inst)) continue
            if (totalInstances >= MAX_ROOM_INSTANCES) {
              truncated = true
              break
            }
            const objRef = isObj(inst.objectId) ? inst.objectId : null
            const objectName = strOf(objRef?.name) ?? '(unknown)'
            totalInstances++
            instances.push({
              name: nameOf(inst) ?? `inst_${totalInstances}`,
              objectName,
              objectPath: refPathOf(objRef),
              x: finiteNum(inst.x) ?? 0,
              y: finiteNum(inst.y) ?? 0,
              scaleX: finiteNum(inst.scaleX) ?? 1,
              scaleY: finiteNum(inst.scaleY) ?? 1,
              rotation: finiteNum(inst.rotation) ?? 0,
              colour: finiteNum(inst.colour) ?? 0xffffffff,
              imageIndex: finiteNum(inst.imageIndex) ?? 0,
              hasCreationCode: typeof inst.creationCodeFile === 'string' && inst.creationCodeFile.trim().length > 0,
            })
          }
        }
        layers.push({ id: nextId++, kind: 'Instance', name: lname, depth, visible, x, y, instances })
      } else if (lrt === 'GMRPathLayer') {
        layers.push({
          id: nextId++,
          kind: 'Path',
          name: lname,
          depth,
          visible,
          x,
          y,
          pathPath: refPathOf(l.pathId),
          colour: finiteNum(l.colour) ?? 0xffff8000,
        })
      }
    }
  }

  // GameMaker draws higher depths first (behind) and lower depths last (in front).
  layers.sort((a, b) => b.depth - a.depth || a.id - b.id)

  return {
    name: nameOf(root) ?? 'room',
    width,
    height,
    enableViews,
    views,
    layers,
    truncated,
  }
}
