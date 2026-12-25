/**
 * Facts Block formatter for MagicaVoxel (`.vox`) files.
 */
import type { GenericFactsView } from './blenderFacts'
import { factCount, formatFactNum, isRawRecord } from './sanitize'

export function voxFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'vox' || !isRawRecord(data)) return null
  const rows: { label: string; value: string }[] = []
  const version = factCount(data.version)
  if (version !== null) rows.push({ label: 'Format', value: `MagicaVoxel v${version}` })
  const models = factCount(data.models)
  if (models !== null) rows.push({ label: 'Models', value: formatFactNum(models) })
  const voxels = factCount(data.voxels)
  if (voxels !== null) rows.push({ label: 'Voxels', value: formatFactNum(voxels) })
  if (isRawRecord(data.dimensions)) {
    const x = factCount(data.dimensions.x)
    const y = factCount(data.dimensions.y)
    const z = factCount(data.dimensions.z)
    if (x !== null && y !== null && z !== null) {
      rows.push({ label: 'Dimensions', value: `${formatFactNum(x)} × ${formatFactNum(y)} × ${formatFactNum(z)}` })
    }
  }
  const paletteColors = factCount(data.paletteColors)
  if (typeof data.customPalette === 'boolean') {
    const label = data.customPalette ? 'Custom' : 'Default'
    rows.push({
      label: 'Palette',
      value: paletteColors !== null ? `${label} (${formatFactNum(paletteColors)} used)` : label,
    })
  }
  const sceneNodes = factCount(data.sceneNodes)
  if (sceneNodes !== null && sceneNodes > 0) rows.push({ label: 'Scene nodes', value: formatFactNum(sceneNodes) })
  const layers = factCount(data.layers)
  if (layers !== null && layers > 0) rows.push({ label: 'Layers', value: formatFactNum(layers) })

  if (rows.length === 0) return null
  return { title: 'MagicaVoxel model', rows, items: [], warnings: [] }
}
