import type { GenericFactsView } from './FactsCard'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const cleanText = (v: unknown) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').trim() : '')

/** Formats stored `blender` analyzer metadata into a readable facts view model. */
export function blenderFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'blender' || !isObj(data)) return null
  const rows: { label: string; value: string }[] = []
  const warnings: string[] = []

  const version = cleanText(data.version)
  if (version) rows.push({ label: 'Blender version', value: version })

  const bits = data.pointerSize === 4 ? '32-bit' : '64-bit'
  const endian = data.endian === 'big' ? 'big-endian' : 'little-endian'
  const comp = data.compressed ? `, ${cleanText(data.compression) || 'compressed'}` : ''
  rows.push({ label: 'Format', value: `${bits}, ${endian}${comp}` })

  if (isObj(data.counts)) {
    const c = data.counts
    const pairs: [string, unknown][] = [
      ['Scenes', c.scenes],
      ['Objects', c.objects],
      ['Meshes', c.meshes],
      ['Materials', c.materials],
      ['Armatures', c.armatures],
      ['Actions', c.actions],
      ['Collections', c.collections],
      ['Libraries', c.libraries],
      ['Node trees', c.nodeTrees],
    ]
    const nonZero = pairs
      .filter(([, n]) => typeof n === 'number' && n > 0)
      .map(([lbl, n]) => `${lbl}: ${n}`)
    if (nonZero.length) rows.push({ label: 'Datablocks', value: nonZero.join(', ') })
  }

  if (typeof data.packedImages === 'number' && data.packedImages > 0) {
    rows.push({ label: 'Packed images', value: String(data.packedImages) })
  }
  const scenes = Array.isArray(data.scenes) ? data.scenes.map(cleanText).filter(Boolean) : []
  if (scenes.length) rows.push({ label: 'Scenes', value: scenes.join(', ') })

  const items: string[] = []
  if (Array.isArray(data.libraries)) {
    for (const lib of data.libraries) {
      const s = cleanText(lib)
      if (s) items.push(`Library: ${s}`)
    }
  }
  if (Array.isArray(data.externalImages)) {
    for (const img of data.externalImages) {
      const s = cleanText(img)
      if (s) items.push(`Image: ${s}`)
    }
  }

  if (data.compression === 'zstd') {
    warnings.push('Zstandard-compressed .blend files require Node zstd support or uncompressed saves for full BHead inspection.')
  } else if (data.truncated === true) {
    warnings.push('File exceeded inspection cap; summary may be partial.')
  }

  return {
    title: 'Blender',
    rows,
    ...(items.length ? { listHeading: 'External libraries and images' } : {}),
    items,
    warnings,
  }
}
