/**
 * Facts Block formatter for Photoshop (`.psd`/`.psb`) and Aseprite (`.ase`/`.aseprite`) files
 * when layer or animation tag details were decoded. Returns null for standard raster images.
 */
import type { GenericFactsView } from './blenderFacts'
import { cleanFactText, factCount, formatFactNum, isRawRecord } from './sanitize'

export function productionImageFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'image' || !isRawRecord(data)) return null
  const fmt = cleanFactText(data.format, 16)
  if (fmt !== 'psd' && fmt !== 'psb' && fmt !== 'aseprite') return null

  const layerNames = Array.isArray(data.layerNames)
    ? data.layerNames.map((n) => cleanFactText(n, 80)).filter((n): n is string => n !== null).slice(0, 64)
    : []
  const tagNames = Array.isArray(data.tagNames)
    ? data.tagNames.map((n) => cleanFactText(n, 80)).filter((n): n is string => n !== null).slice(0, 64)
    : []

  if (layerNames.length === 0 && tagNames.length === 0) return null

  const rows: { label: string; value: string }[] = []
  const w = factCount(data.width)
  const h = factCount(data.height)
  if (w !== null && h !== null) rows.push({ label: 'Size', value: `${formatFactNum(w)} × ${formatFactNum(h)}` })
  const colorMode = cleanFactText(data.colorMode, 32)
  if (colorMode) rows.push({ label: 'Color mode', value: colorMode })
  const layerCount = factCount(data.layerCount)
  if (layerCount !== null) rows.push({ label: 'Layers', value: formatFactNum(layerCount) })
  const frames = factCount(data.frames)
  if (frames !== null && frames > 1) rows.push({ label: 'Frames', value: formatFactNum(frames) })

  if (fmt === 'aseprite') {
    if (tagNames.length > 0) {
      return { title: 'Aseprite sprite', rows, listHeading: 'Animation tags', items: tagNames, warnings: [] }
    }
    return { title: 'Aseprite sprite', rows, listHeading: 'Layers', items: layerNames, warnings: [] }
  }
  return { title: fmt === 'psb' ? 'Photoshop PSB' : 'Photoshop PSD', rows, listHeading: 'Layers', items: layerNames, warnings: [] }
}
