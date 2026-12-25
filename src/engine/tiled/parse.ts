/**
 * Clean-room bounded Tiled map & tileset parser (`.tmx`, `.tmj`, `.tsj`).
 * Zero external XML/JSON dependencies (bounded attribute/tag scanning for XML — zero XXE risk).
 * Browser-safe and Node-safe.
 */

export const MAX_TILED_BYTES = 16 * 1024 * 1024
export const MAX_TILED_LAYERS = 128
export const MAX_TILED_TILESETS = 64
export const MAX_TILED_OBJECTS = 4096
export const MAX_TILED_CELLS = 1_000_000
export const TILED_FLIP_MASK = 0x1fffffff

export type TiledInflateFn = (compressed: Uint8Array, maxOutputBytes: number) => Uint8Array

export interface TiledTilesetRef {
  firstgid: number
  name?: string
  source?: string
  image?: string
  imageWidth?: number
  imageHeight?: number
  tileWidth?: number
  tileHeight?: number
  columns?: number
  tileCount?: number
  margin?: number
  spacing?: number
}

export interface TiledObject {
  id: number
  name?: string
  type?: string
  x: number
  y: number
  width: number
  height: number
}

export interface TiledLayer {
  id: number
  name: string
  type: 'tilelayer' | 'objectgroup' | 'imagelayer' | 'group'
  visible: boolean
  opacity: number
  width: number
  height: number
  data?: Uint32Array
  objects?: TiledObject[]
}

export interface ParsedTiled {
  kind: 'map' | 'tileset'
  format: 'tmx' | 'tmj' | 'tsj'
  orientation?: string
  width: number
  height: number
  tileWidth: number
  tileHeight: number
  backgroundColor?: string
  tilesets: TiledTilesetRef[]
  layers: TiledLayer[]
  objectCount: number
  tileLayerCount: number
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const optNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v.slice(0, 256) : undefined)

function safeRelativeRef(raw?: string): string | undefined {
  if (!raw) return undefined
  const norm = raw.replace(/\\/g, '/').trim()
  if (!norm || norm.includes('\0') || norm.includes('?') || norm.includes('#') || norm.length > 512) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(norm) || norm.startsWith('/')) return undefined
  return norm.replace(/^(?:\.\/)+/, '')
}

function decodeBase64(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, '')
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(clean, 'base64')
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
  }
  const bin = atob(clean)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function decodeTileDataBytes(raw: Uint8Array, expectedCells: number): Uint32Array {
  const count = Math.min(expectedCells, Math.floor(raw.byteLength / 4), MAX_TILED_CELLS)
  const out = new Uint32Array(count)
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  for (let i = 0; i < count; i++) out[i] = dv.getUint32(i * 4, true)
  return out
}

function parseTiledJson(text: string, format: 'tmj' | 'tsj', inflate?: TiledInflateFn): ParsedTiled | null {
  let root: unknown
  try {
    root = JSON.parse(text)
  } catch {
    return null
  }
  if (!isObj(root)) return null

  const isTileset = format === 'tsj' || root.type === 'tileset' || (typeof root.tilewidth === 'number' && !Array.isArray(root.layers) && typeof root.image === 'string')
  const isMap = root.type === 'map' || (Array.isArray(root.layers) && typeof root.tilewidth === 'number' && typeof root.tileheight === 'number')
  if (!isTileset && !isMap) return null

  if (isTileset && !isMap) {
    const ts: TiledTilesetRef = {
      firstgid: 1,
      name: str(root.name),
      image: safeRelativeRef(str(root.image)),
      imageWidth: optNum(root.imagewidth),
      imageHeight: optNum(root.imageheight),
      tileWidth: optNum(root.tilewidth),
      tileHeight: optNum(root.tileheight),
      columns: optNum(root.columns),
      tileCount: optNum(root.tilecount),
      margin: optNum(root.margin),
      spacing: optNum(root.spacing),
    }
    return {
      kind: 'tileset',
      format: 'tsj',
      width: ts.columns ?? 0,
      height: ts.columns && ts.tileCount ? Math.ceil(ts.tileCount / ts.columns) : 0,
      tileWidth: ts.tileWidth ?? 0,
      tileHeight: ts.tileHeight ?? 0,
      tilesets: [ts],
      layers: [],
      objectCount: 0,
      tileLayerCount: 0,
    }
  }

  const mapW = Math.max(0, Math.min(100_000, Math.floor(num(root.width))))
  const mapH = Math.max(0, Math.min(100_000, Math.floor(num(root.height))))
  const tileW = Math.max(0, Math.min(4096, Math.floor(num(root.tilewidth))))
  const tileH = Math.max(0, Math.min(4096, Math.floor(num(root.tileheight))))

  const tilesets: TiledTilesetRef[] = []
  for (const rawTs of Array.isArray(root.tilesets) ? root.tilesets : []) {
    if (tilesets.length >= MAX_TILED_TILESETS || !isObj(rawTs)) continue
    tilesets.push({
      firstgid: Math.max(1, Math.floor(num(rawTs.firstgid, 1))),
      name: str(rawTs.name),
      source: safeRelativeRef(str(rawTs.source)),
      image: safeRelativeRef(str(rawTs.image)),
      imageWidth: optNum(rawTs.imagewidth),
      imageHeight: optNum(rawTs.imageheight),
      tileWidth: optNum(rawTs.tilewidth),
      tileHeight: optNum(rawTs.tileheight),
      columns: optNum(rawTs.columns),
      tileCount: optNum(rawTs.tilecount),
      margin: optNum(rawTs.margin),
      spacing: optNum(rawTs.spacing),
    })
  }

  const layers: TiledLayer[] = []
  let objectCount = 0
  let tileLayerCount = 0

  const visitLayers = (rawList: unknown, depth: number, parentVisible: boolean, parentOpacity: number) => {
    if (!Array.isArray(rawList) || depth > 16) return
    for (const raw of rawList) {
      if (layers.length >= MAX_TILED_LAYERS || !isObj(raw)) continue
      const type = raw.type === 'objectgroup' || raw.type === 'imagelayer' || raw.type === 'group' ? raw.type : 'tilelayer'
      const w = Math.max(0, Math.min(100_000, Math.floor(num(raw.width, mapW))))
      const h = Math.max(0, Math.min(100_000, Math.floor(num(raw.height, mapH))))
      const effectiveVisible = parentVisible && raw.visible !== false
      const effectiveOpacity = parentOpacity * Math.max(0, Math.min(1, num(raw.opacity, 1)))
      if (type === 'group') {
        visitLayers(raw.layers, depth + 1, effectiveVisible, effectiveOpacity)
        continue
      }
      const layer: TiledLayer = {
        id: Math.floor(num(raw.id, layers.length + 1)),
        name: str(raw.name) ?? `Layer ${layers.length + 1}`,
        type,
        visible: effectiveVisible,
        opacity: effectiveOpacity,
        width: w,
        height: h,
      }
      if (type === 'tilelayer') {
        tileLayerCount++
        const cells = Math.min(w * h, MAX_TILED_CELLS)
        if (Array.isArray(raw.data)) {
          const n = Math.min(raw.data.length, cells)
          const arr = new Uint32Array(n)
          for (let i = 0; i < n; i++) arr[i] = Math.floor(num(raw.data[i])) >>> 0
          layer.data = arr
        } else if (typeof raw.data === 'string' && raw.encoding === 'base64') {
          let bytes = decodeBase64(raw.data)
          if (raw.compression === 'zlib' && inflate) {
            bytes = inflate(bytes, cells * 4)
          }
          if (!raw.compression || (raw.compression === 'zlib' && inflate)) {
            layer.data = decodeTileDataBytes(bytes, cells)
          }
        }
      } else if (type === 'objectgroup' && Array.isArray(raw.objects)) {
        const objs: TiledObject[] = []
        for (const o of raw.objects) {
          if (objectCount >= MAX_TILED_OBJECTS || !isObj(o)) continue
          objectCount++
          objs.push({
            id: Math.floor(num(o.id)),
            name: str(o.name),
            type: str(o.type ?? o.class),
            x: num(o.x),
            y: num(o.y),
            width: num(o.width),
            height: num(o.height),
          })
        }
        layer.objects = objs
      }
      layers.push(layer)
    }
  }
  visitLayers(root.layers, 0, true, 1)

  return {
    kind: 'map',
    format: 'tmj',
    orientation: str(root.orientation),
    width: mapW,
    height: mapH,
    tileWidth: tileW,
    tileHeight: tileH,
    backgroundColor: str(root.backgroundcolor),
    tilesets,
    layers,
    objectCount,
    tileLayerCount,
  }
}

// ------------------------------------------------------------------ Bounded XML scanner (.tmx)

function parseAttrs(attrText: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  let m: RegExpExecArray | null
  let count = 0
  while ((m = re.exec(attrText)) && ++count <= 64) {
    out[m[1]!] = (m[2] ?? m[3] ?? '').slice(0, 512)
  }
  return out
}

const intAttr = (a: Record<string, string>, k: string, fallback = 0): number => {
  const v = Number(a[k])
  return Number.isFinite(v) ? Math.floor(v) : fallback
}
const numAttr = (a: Record<string, string>, k: string, fallback = 0): number => {
  const v = Number(a[k])
  return Number.isFinite(v) ? v : fallback
}

function parseTmxXml(text: string, inflate?: TiledInflateFn): ParsedTiled | null {
  const mapMatch = /<map\b([^>]*)>/i.exec(text)
  if (!mapMatch) return null
  const ma = parseAttrs(mapMatch[1]!)
  const mapW = Math.max(0, Math.min(100_000, intAttr(ma, 'width')))
  const mapH = Math.max(0, Math.min(100_000, intAttr(ma, 'height')))
  const tileW = Math.max(0, Math.min(4096, intAttr(ma, 'tilewidth')))
  const tileH = Math.max(0, Math.min(4096, intAttr(ma, 'tileheight')))

  const tilesets: TiledTilesetRef[] = []
  const tsRe = /<tileset\b([^>]*?)(?:\/>|>([\s\S]*?)<\/tileset>)/gi
  let tm: RegExpExecArray | null
  while ((tm = tsRe.exec(text)) && tilesets.length < MAX_TILED_TILESETS) {
    const ta = parseAttrs(tm[1]!)
    const inner = tm[2] ?? ''
    const imgMatch = /<image\b([^>]*)\/?\s*>/i.exec(inner)
    const ia = imgMatch ? parseAttrs(imgMatch[1]!) : {}
    tilesets.push({
      firstgid: Math.max(1, intAttr(ta, 'firstgid', 1)),
      name: str(ta.name),
      source: safeRelativeRef(ta.source),
      image: safeRelativeRef(ia.source),
      imageWidth: ia.width ? intAttr(ia, 'width') : undefined,
      imageHeight: ia.height ? intAttr(ia, 'height') : undefined,
      tileWidth: ta.tilewidth ? intAttr(ta, 'tilewidth') : undefined,
      tileHeight: ta.tileheight ? intAttr(ta, 'tileheight') : undefined,
      columns: ta.columns ? intAttr(ta, 'columns') : undefined,
      tileCount: ta.tilecount ? intAttr(ta, 'tilecount') : undefined,
      margin: ta.margin ? intAttr(ta, 'margin') : undefined,
      spacing: ta.spacing ? intAttr(ta, 'spacing') : undefined,
    })
  }

  const layers: TiledLayer[] = []
  let tileLayerCount = 0
  let objectCount = 0

  const layerRe = /<layer\b([^>]*)>([\s\S]*?)<\/layer>/gi
  let lm: RegExpExecArray | null
  while ((lm = layerRe.exec(text)) && layers.length < MAX_TILED_LAYERS) {
    const la = parseAttrs(lm[1]!)
    const inner = lm[2] ?? ''
    const w = Math.max(0, Math.min(100_000, intAttr(la, 'width', mapW)))
    const h = Math.max(0, Math.min(100_000, intAttr(la, 'height', mapH)))
    const cells = Math.min(w * h, MAX_TILED_CELLS)
    let data: Uint32Array | undefined
    const dm = /<data\b([^>]*)>([\s\S]*?)<\/data>/i.exec(inner)
    if (dm) {
      const da = parseAttrs(dm[1]!)
      const body = dm[2]!.trim()
      if (da.encoding === 'csv') {
        const parts = body.split(',')
        const n = Math.min(parts.length, cells)
        data = new Uint32Array(n)
        for (let i = 0; i < n; i++) data[i] = (Number(parts[i]) || 0) >>> 0
      } else if (da.encoding === 'base64') {
        let bytes = decodeBase64(body)
        if (da.compression === 'zlib' && inflate) bytes = inflate(bytes, cells * 4)
        if (!da.compression || (da.compression === 'zlib' && inflate)) {
          data = decodeTileDataBytes(bytes, cells)
        }
      }
    }
    tileLayerCount++
    layers.push({
      id: intAttr(la, 'id', layers.length + 1),
      name: la.name || `Layer ${layers.length + 1}`,
      type: 'tilelayer',
      visible: la.visible !== '0',
      opacity: Math.max(0, Math.min(1, numAttr(la, 'opacity', 1))),
      width: w,
      height: h,
      ...(data ? { data } : {}),
    })
  }

  const ogRe = /<objectgroup\b([^>]*)>([\s\S]*?)<\/objectgroup>/gi
  let om: RegExpExecArray | null
  while ((om = ogRe.exec(text)) && layers.length < MAX_TILED_LAYERS) {
    const oa = parseAttrs(om[1]!)
    const inner = om[2] ?? ''
    const objs: TiledObject[] = []
    const objRe = /<object\b([^>]*?)(?:\/>|>)/gi
    let bm: RegExpExecArray | null
    while ((bm = objRe.exec(inner)) && objectCount < MAX_TILED_OBJECTS) {
      const ba = parseAttrs(bm[1]!)
      objectCount++
      objs.push({
        id: intAttr(ba, 'id'),
        name: str(ba.name),
        type: str(ba.type ?? ba.class),
        x: numAttr(ba, 'x'),
        y: numAttr(ba, 'y'),
        width: numAttr(ba, 'width'),
        height: numAttr(ba, 'height'),
      })
    }
    layers.push({
      id: intAttr(oa, 'id', layers.length + 1),
      name: oa.name || `Objects ${layers.length + 1}`,
      type: 'objectgroup',
      visible: oa.visible !== '0',
      opacity: Math.max(0, Math.min(1, numAttr(oa, 'opacity', 1))),
      width: mapW,
      height: mapH,
      objects: objs,
    })
  }

  return {
    kind: 'map',
    format: 'tmx',
    orientation: str(ma.orientation),
    width: mapW,
    height: mapH,
    tileWidth: tileW,
    tileHeight: tileH,
    backgroundColor: str(ma.backgroundcolor),
    tilesets,
    layers,
    objectCount,
    tileLayerCount,
  }
}

/** Parses a Tiled `.tmx`, `.tmj`, or `.tsj` buffer with strict size/count bounds. Returns `null` if unrecognized. */
export function parseTiled(bytes: Uint8Array, ext: string, inflate?: TiledInflateFn): ParsedTiled | null {
  if (bytes.byteLength === 0) throw new Error('Tiled file is empty')
  if (bytes.byteLength > MAX_TILED_BYTES) {
    throw new Error('Tiled file exceeds the 16 MiB cap')
  }
  const clean = ext.toLowerCase().replace(/^\./, '')
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  if (clean === 'tmx') return parseTmxXml(text, inflate)
  if (clean === 'tmj' || clean === 'tsj') return parseTiledJson(text, clean, inflate)
  return null
}
