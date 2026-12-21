import type { GenericFactsView } from './blenderFacts'
import { cleanFactString, isRawRecord } from './sanitize'
import type { FactsRow } from './types'

/** Formats stored `usd` analyzer metadata into a readable, sanitized Facts Block view model. */
export function usdFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'usd' || !isRawRecord(data)) return null
  const rows: FactsRow[] = []
  const warnings: string[] = []

  const fmt = cleanFactString(data.format).toUpperCase() || 'USD'
  const ver = cleanFactString(data.version)
  rows.push({ label: 'Format', value: ver ? `${fmt} (v${ver})` : fmt })

  const defaultPrim = cleanFactString(data.defaultPrim)
  if (defaultPrim) rows.push({ label: 'Default prim', value: defaultPrim })
  if (data.upAxis === 'Y' || data.upAxis === 'Z') rows.push({ label: 'Up axis', value: data.upAxis })
  if (typeof data.metersPerUnit === 'number' && Number.isFinite(data.metersPerUnit)) {
    rows.push({ label: 'Meters per unit', value: String(data.metersPerUnit) })
  }
  if (typeof data.primCount === 'number' && data.primCount > 0) {
    rows.push({ label: 'Prims', value: String(data.primCount) })
  }
  if (isRawRecord(data.primCounts)) {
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
    rows.push({ label: 'Variant sets', value: data.variantSets.map((v) => cleanFactString(v)).filter(Boolean).join(', ') })
  }

  const items: string[] = []
  if (Array.isArray(data.subLayers)) {
    for (const s of data.subLayers) {
      const t = cleanFactString(s)
      if (t) items.push(`Sublayer: ${t}`)
    }
  }
  if (Array.isArray(data.payloads)) {
    for (const s of data.payloads) {
      const t = cleanFactString(s)
      if (t) items.push(`Payload: ${t}`)
    }
  }
  if (Array.isArray(data.references)) {
    for (const s of data.references) {
      const t = cleanFactString(s)
      if (t) items.push(`Reference: ${t}`)
    }
  }
  if (Array.isArray(data.usdzEntries)) {
    for (const s of data.usdzEntries) {
      const t = cleanFactString(s)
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
