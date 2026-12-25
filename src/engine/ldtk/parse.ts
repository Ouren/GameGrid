/**
 * Clean-room bounded LDtk (`.ldtk` / `.ldtkl`) project & level parser.
 * Zero external dependencies; browser-safe and Node-safe.
 */

export const MAX_LDTK_BYTES = 32 * 1024 * 1024
export const MAX_LDTK_LEVELS = 256
export const MAX_LDTK_LAYERS = 64
export const MAX_LDTK_TILESETS = 64
export const MAX_LDTK_TILES_PER_LAYER = 200_000
export const MAX_LDTK_ENTITIES_PER_LAYER = 4096

export interface LdtkTilesetDef {
  uid: number
  identifier: string
  relPath?: string
  pxWid: number
  pxHei: number
  tileGridSize: number
  spacing: number
  padding: number
}

export interface LdtkEntityDef {
  identifier: string
  color: string
}

export interface LdtkTile {
  px: [number, number]
  src: [number, number]
  f: number // bit 0 = flipX, bit 1 = flipY
}

export interface LdtkEntityInstance {
  identifier: string
  px: [number, number]
  width: number
  height: number
  color?: string
}

export interface LdtkLayerInstance {
  identifier: string
  type: 'IntGrid' | 'Entities' | 'Tiles' | 'AutoLayer' | string
  cWid: number
  cHei: number
  gridSize: number
  opacity: number
  visible: boolean
  tilesetDefUid?: number
  intGridCsv?: Int32Array
  intGridColors?: Record<number, string>
  tiles: LdtkTile[]
  entities: LdtkEntityInstance[]
}

export interface LdtkLevel {
  identifier: string
  pxWid: number
  pxHei: number
  worldX: number
  worldY: number
  bgColor?: string
  externalRelPath?: string
  layers: LdtkLayerInstance[]
}

export interface ParsedLdtk {
  kind: 'project' | 'level'
  jsonVersion?: string
  worldLayout?: string
  defaultGridSize: number
  bgColor?: string
  tilesets: LdtkTilesetDef[]
  entityDefs: LdtkEntityDef[]
  enumCount: number
  levels: LdtkLevel[]
  externalLevelPaths: string[]
  tilesetPaths: string[]
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v.slice(0, 256) : undefined)

function safeRelativeRef(raw?: string): string | undefined {
  if (!raw) return undefined
  const norm = raw.replace(/\\/g, '/').trim()
  if (!norm || norm.includes('\0') || norm.includes('?') || norm.includes('#') || norm.length > 512) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(norm) || norm.startsWith('/')) return undefined
  return norm.replace(/^(?:\.\/)+/, '')
}

function parseLayerInstance(raw: Json, entityColorById: ReadonlyMap<string, string>, intGridColorMap: ReadonlyMap<string, Record<number, string>>): LdtkLayerInstance {
  const identifier = str(raw.__identifier) ?? 'Layer'
  const type = str(raw.__type) ?? 'Tiles'
  const cWid = Math.max(0, Math.min(10_000, Math.floor(num(raw.__cWid))))
  const cHei = Math.max(0, Math.min(10_000, Math.floor(num(raw.__cHei))))
  const gridSize = Math.max(1, Math.min(1024, Math.floor(num(raw.__gridSize, 16))))
  const opacity = Math.max(0, Math.min(1, num(raw.__opacity, 1)))
  const visible = raw.visible !== false
  const tilesetDefUid = typeof raw.__tilesetDefUid === 'number' && Number.isInteger(raw.__tilesetDefUid) ? raw.__tilesetDefUid : undefined

  const rawTiles = Array.isArray(raw.gridTiles) && raw.gridTiles.length > 0 ? raw.gridTiles : Array.isArray(raw.autoLayerTiles) ? raw.autoLayerTiles : []
  const tiles: LdtkTile[] = []
  for (let i = 0; i < rawTiles.length && tiles.length < MAX_LDTK_TILES_PER_LAYER; i++) {
    const t = rawTiles[i]
    if (!isObj(t) || !Array.isArray(t.px) || !Array.isArray(t.src)) continue
    tiles.push({
      px: [num(t.px[0]), num(t.px[1])],
      src: [num(t.src[0]), num(t.src[1])],
      f: Math.floor(num(t.f)),
    })
  }

  let intGridCsv: Int32Array | undefined
  if (Array.isArray(raw.intGridCsv) && raw.intGridCsv.length > 0) {
    const n = Math.min(raw.intGridCsv.length, MAX_LDTK_TILES_PER_LAYER)
    intGridCsv = new Int32Array(n)
    for (let i = 0; i < n; i++) intGridCsv[i] = Math.floor(num(raw.intGridCsv[i]))
  }

  const entities: LdtkEntityInstance[] = []
  if (Array.isArray(raw.entityInstances)) {
    for (let i = 0; i < raw.entityInstances.length && entities.length < MAX_LDTK_ENTITIES_PER_LAYER; i++) {
      const e = raw.entityInstances[i]
      if (!isObj(e)) continue
      const eid = str(e.__identifier) ?? 'Entity'
      const pxArr = Array.isArray(e.px) ? e.px : [0, 0]
      entities.push({
        identifier: eid,
        px: [num(pxArr[0]), num(pxArr[1])],
        width: Math.max(1, num(e.width, gridSize)),
        height: Math.max(1, num(e.height, gridSize)),
        color: entityColorById.get(eid) ?? '#74c0fc',
      })
    }
  }

  return {
    identifier,
    type,
    cWid,
    cHei,
    gridSize,
    opacity,
    visible,
    ...(tilesetDefUid !== undefined ? { tilesetDefUid } : {}),
    ...(intGridCsv ? { intGridCsv } : {}),
    ...(intGridColorMap.get(identifier) ? { intGridColors: intGridColorMap.get(identifier) } : {}),
    tiles,
    entities,
  }
}

function parseLevel(raw: Json, entityColorById: ReadonlyMap<string, string>, intGridColorMap: ReadonlyMap<string, Record<number, string>>): LdtkLevel {
  const layers: LdtkLayerInstance[] = []
  if (Array.isArray(raw.layerInstances)) {
    for (const l of raw.layerInstances) {
      if (layers.length >= MAX_LDTK_LAYERS || !isObj(l)) continue
      layers.push(parseLayerInstance(l, entityColorById, intGridColorMap))
    }
  }
  return {
    identifier: str(raw.identifier) ?? 'Level',
    pxWid: Math.max(0, num(raw.pxWid)),
    pxHei: Math.max(0, num(raw.pxHei)),
    worldX: num(raw.worldX),
    worldY: num(raw.worldY),
    bgColor: str(raw.__bgColor ?? raw.bgColor),
    externalRelPath: safeRelativeRef(str(raw.externalRelPath)),
    layers,
  }
}

/** Parses an LDtk project (`.ldtk`) or external level (`.ldtkl`) buffer with strict bounds. */
export function parseLdtk(bytes: Uint8Array, ext = 'ldtk'): ParsedLdtk {
  if (bytes.byteLength === 0) throw new Error('LDtk file is empty')
  if (bytes.byteLength > MAX_LDTK_BYTES) {
    throw new Error('LDtk file exceeds the 32 MiB cap')
  }
  let root: unknown
  try {
    root = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Error('LDtk file is not valid UTF-8 JSON')
  }
  if (!isObj(root)) throw new Error('LDtk root must be a JSON object')

  const cleanExt = ext.toLowerCase().replace(/^\./, '')
  const isLevel = cleanExt === 'ldtkl' || (Array.isArray(root.layerInstances) && !Array.isArray(root.levels))

  const tilesets: LdtkTilesetDef[] = []
  const entityDefs: LdtkEntityDef[] = []
  const entityColorById = new Map<string, string>()
  const intGridColorMap = new Map<string, Record<number, string>>()
  let enumCount = 0

  if (isObj(root.defs)) {
    for (const rawTs of Array.isArray(root.defs.tilesets) ? root.defs.tilesets : []) {
      if (tilesets.length >= MAX_LDTK_TILESETS || !isObj(rawTs)) continue
      tilesets.push({
        uid: Math.floor(num(rawTs.uid)),
        identifier: str(rawTs.identifier) ?? `Tileset_${tilesets.length}`,
        relPath: safeRelativeRef(str(rawTs.relPath)),
        pxWid: Math.max(0, Math.floor(num(rawTs.pxWid))),
        pxHei: Math.max(0, Math.floor(num(rawTs.pxHei))),
        tileGridSize: Math.max(1, Math.floor(num(rawTs.tileGridSize, 16))),
        spacing: Math.max(0, Math.floor(num(rawTs.spacing))),
        padding: Math.max(0, Math.floor(num(rawTs.padding))),
      })
    }
    for (const rawEnt of Array.isArray(root.defs.entities) ? root.defs.entities : []) {
      if (!isObj(rawEnt)) continue
      const identifier = str(rawEnt.identifier)
      if (!identifier) continue
      const color = str(rawEnt.color) ?? '#74c0fc'
      entityDefs.push({ identifier, color })
      entityColorById.set(identifier, color)
    }
    for (const rawLayerDef of Array.isArray(root.defs.layers) ? root.defs.layers : []) {
      if (!isObj(rawLayerDef)) continue
      const lid = str(rawLayerDef.identifier)
      if (!lid || !Array.isArray(rawLayerDef.intGridValues)) continue
      const colors: Record<number, string> = {}
      for (const iv of rawLayerDef.intGridValues) {
        if (!isObj(iv)) continue
        const val = Math.floor(num(iv.value))
        const col = str(iv.color)
        if (col) colors[val] = col
      }
      if (Object.keys(colors).length > 0) intGridColorMap.set(lid, colors)
    }
    enumCount = Array.isArray(root.defs.enums) ? root.defs.enums.length : 0
  }

  const levels: LdtkLevel[] = []
  if (isLevel) {
    levels.push(parseLevel(root, entityColorById, intGridColorMap))
  } else if (Array.isArray(root.levels)) {
    for (const rawLvl of root.levels) {
      if (levels.length >= MAX_LDTK_LEVELS || !isObj(rawLvl)) continue
      levels.push(parseLevel(rawLvl, entityColorById, intGridColorMap))
    }
  } else {
    throw new Error('JSON file does not look like an LDtk project or level')
  }

  const externalLevelPaths = [...new Set(levels.map((l) => l.externalRelPath).filter((p): p is string => Boolean(p)))]
  const tilesetPaths = [...new Set(tilesets.map((t) => t.relPath).filter((p): p is string => Boolean(p)))]

  return {
    kind: isLevel ? 'level' : 'project',
    jsonVersion: str(root.jsonVersion),
    worldLayout: str(root.worldLayout),
    defaultGridSize: Math.max(1, Math.floor(num(root.defaultGridSize, 16))),
    bgColor: str(root.bgColor ?? root.__bgColor),
    tilesets,
    entityDefs,
    enumCount,
    levels,
    externalLevelPaths,
    tilesetPaths,
  }
}
