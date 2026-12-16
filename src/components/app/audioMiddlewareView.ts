import type { GenericFactsView } from './FactsCard'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const cleanText = (v: unknown) => (typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, '').trim() : '')

/** Formats stored `audio-middleware` metadata into a readable facts view model. */
export function audioMiddlewareFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'audio-middleware' || !isObj(data)) return null
  const rows: { label: string; value: string }[] = []
  const warnings: string[] = []
  const items: string[] = []

  const mw = data.middleware === 'fmod' ? 'FMOD' : 'Wwise'
  const kind = cleanText(data.kind)
  rows.push({ label: 'Middleware', value: kind ? `${mw} (${kind})` : mw })

  if (cleanText(data.workUnitType)) rows.push({ label: 'Work unit type', value: cleanText(data.workUnitType) })
  if (cleanText(data.schemaVersion)) rows.push({ label: 'Schema version', value: cleanText(data.schemaVersion) })
  if (cleanText(data.serializationModel)) rows.push({ label: 'Serialization model', value: cleanText(data.serializationModel) })
  if (typeof data.bankVersion === 'number') rows.push({ label: 'Bank version', value: String(data.bankVersion) })
  if (typeof data.soundbankId === 'number') rows.push({ label: 'SoundBank ID', value: `0x${(data.soundbankId >>> 0).toString(16)}` })
  if (typeof data.embeddedWems === 'number') rows.push({ label: 'Embedded WEMs', value: String(data.embeddedWems) })
  if (typeof data.hircObjects === 'number') rows.push({ label: 'HIRC objects', value: String(data.hircObjects) })
  if (typeof data.sampleCount === 'number') rows.push({ label: 'Samples', value: String(data.sampleCount) })
  if (cleanText(data.codec)) rows.push({ label: 'Codec', value: cleanText(data.codec) })
  if (typeof data.fsbVersion === 'number') rows.push({ label: 'FSB version', value: `FSB${data.fsbVersion}` })

  if (isObj(data.counts)) {
    const c = data.counts
    const parts = [
      ['Events', c.events],
      ['SoundBanks', c.soundBanks ?? c.banks],
      ['Sounds', c.sounds],
      ['Containers', c.containers],
      ['Streaming', c.streamingSounds],
      ['Audio files', c.audioFiles],
    ]
      .filter(([, n]) => typeof n === 'number' && n > 0)
      .map(([k, n]) => `${k}: ${n}`)
    if (parts.length) rows.push({ label: 'Contents', value: parts.join(', ') })
  }

  for (const key of ['eventNames', 'bankNames', 'sampleNames', 'audioFiles'] as const) {
    if (Array.isArray(data[key])) {
      for (const v of data[key]) {
        const s = cleanText(v)
        if (s) items.push(s)
      }
    }
  }

  if (data.truncated === true) warnings.push('File exceeded inspection cap; list may be truncated.')

  return {
    title: `${mw} Audio`,
    rows,
    ...(items.length ? { listHeading: 'Referenced items' } : {}),
    items: items.slice(0, 64),
    warnings,
  }
}
