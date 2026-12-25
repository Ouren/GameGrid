/**
 * Facts Block formatter for Tiled (`.tmx`, `.tmj`, `.tsj`) maps and tilesets.
 */
import type { GenericFactsView } from './blenderFacts'
import { cleanFactText, factCount, formatFactNum, isRawRecord } from './sanitize'

export function tiledFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'tiled' || !isRawRecord(data)) return null
  const rows: { label: string; value: string }[] = []
  const kind = data.kind === 'tileset' ? 'tileset' : 'map'
  const format = cleanFactText(data.format, 16)
  if (format) rows.push({ label: 'Format', value: `Tiled ${kind} (.${format.toLowerCase()})` })
  const orientation = cleanFactText(data.orientation, 32)
  if (orientation) rows.push({ label: 'Orientation', value: orientation })

  const width = factCount(data.width)
  const height = factCount(data.height)
  const tileW = factCount(data.tileWidth)
  const tileH = factCount(data.tileHeight)
  if (width !== null && height !== null && width > 0 && height > 0) {
    const px = tileW && tileH ? ` (${formatFactNum(width * tileW)} × ${formatFactNum(height * tileH)} px)` : ''
    rows.push({ label: kind === 'tileset' ? 'Grid size' : 'Map size', value: `${formatFactNum(width)} × ${formatFactNum(height)} tiles${px}` })
  }
  if (tileW !== null && tileH !== null && tileW > 0 && tileH > 0) {
    rows.push({ label: 'Tile size', value: `${formatFactNum(tileW)} × ${formatFactNum(tileH)} px` })
  }
  const tileLayers = factCount(data.tileLayerCount)
  if (tileLayers !== null && kind === 'map') rows.push({ label: 'Tile layers', value: formatFactNum(tileLayers) })
  const tilesets = factCount(data.tilesetCount)
  if (tilesets !== null) rows.push({ label: 'Tilesets', value: formatFactNum(tilesets) })
  const objects = factCount(data.objectCount)
  if (objects !== null && kind === 'map') rows.push({ label: 'Objects', value: formatFactNum(objects) })

  const layerNames = Array.isArray(data.layerNames)
    ? data.layerNames.map((n) => cleanFactText(n, 80)).filter((n): n is string => n !== null).slice(0, 64)
    : []

  if (rows.length === 0) return null
  return {
    title: kind === 'tileset' ? 'Tiled tileset' : 'Tiled map',
    rows,
    ...(layerNames.length ? { listHeading: 'Layers', items: layerNames } : { items: [] }),
    warnings: [],
  }
}
