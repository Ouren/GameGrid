import type { GenericFactsView } from './FactsCard'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const cleanText = (v: unknown) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').trim() : '')

/** Formats stored `usd` analyzer metadata into a readable facts view model. */
export function usdFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'usd' || !isObj(data)) return null
  const rows: { label: string; value: string }[] = []
  const warnings: string[] = []

  const fmt = cleanText(data.format).toUpperCase() || 'USD'
  const ver = cleanText(data.version)
  rows.push({ label: 'Format', value: ver ? `${fmt} (v${ver})` : fmt })

  if (cleanText(data.defaultPrim)) rows.push({ label: 'Default prim', value: cleanText(data.defaultPrim) })
  if (data.upAxis === 'Y' || data.upAxis === 'Z') rows.push({ label: 'Up axis', value: data.upAxis })
  if (typeof data.metersPerUnit === 'number' && Number.isFinite(data.metersPerUnit)) {
    rows.push({ label: 'Meters per unit', value: String(data.metersPerUnit) })
  }
  if (typeof data.primCount === 'number' && data.primCount > 0) {
    rows.push({ label: 'Prims', value: String(data.primCount) })
  }
  if (isObj(data.primCounts)) {
    const c = data.primCounts
    const parts = [
      ['Mesh', c.mesh],
      ['Xform', c.xform],
      ['Material', c.material],
      ['Shader', c.shader],
      ['Camera', c.camera],
      ['Skeleton', c.skeleton],
      ['Light', c.light],
    ]
      .filter(([, n]) => typeof n === 'number' && n > 0)
      .map(([k, n]) => `${k}: ${n}`)
    if (parts.length) rows.push({ label: 'Prim types', value: parts.join(', ') })
  }
  if (typeof data.startTimeCode === 'number' && typeof data.endTimeCode === 'number') {
    const fps = typeof data.fps === 'number' ? ` @ ${data.fps} fps` : ''
    rows.push({ label: 'Timecodes', value: `${data.startTimeCode}..${data.endTimeCode}${fps}` })
  }
  if (Array.isArray(data.variantSets) && data.variantSets.length) {
    rows.push({ label: 'Variant sets', value: data.variantSets.map(cleanText).filter(Boolean).join(', ') })
  }

  const items: string[] = []
  if (Array.isArray(data.subLayers)) {
    for (const s of data.subLayers) {
      const t = cleanText(s)
      if (t) items.push(`Sublayer: ${t}`)
    }
  }
  if (Array.isArray(data.payloads)) {
    for (const s of data.payloads) {
      const t = cleanText(s)
      if (t) items.push(`Payload: ${t}`)
    }
  }
  if (Array.isArray(data.references)) {
    for (const s of data.references) {
      const t = cleanText(s)
      if (t) items.push(`Reference: ${t}`)
    }
  }
  if (Array.isArray(data.usdzEntries)) {
    for (const s of data.usdzEntries) {
      const t = cleanText(s)
      if (t) items.push(`Package entry: ${t}`)
    }
  }

  if (typeof data.usdzCompressedEntries === 'number' && data.usdzCompressedEntries > 0) {
    warnings.push(`${data.usdzCompressedEntries} USDZ archive entries are compressed; stored layers were inspected without ZIP decompression.`)
  }
  if (data.truncated === true) {
    warnings.push('File exceeded inspection cap; summary may be partial.')
  }

  return {
    title: 'OpenUSD',
    rows,
    ...(items.length ? { listHeading: 'Layers and package contents' } : {}),
    items,
    warnings,
  }
}
