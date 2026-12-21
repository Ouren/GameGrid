import type { GenericFactsView } from './blenderFacts'
import { cleanFactString, isRawRecord } from './sanitize'
import type { FactsRow } from './types'

/** Formats stored `audio-middleware` metadata into a readable, sanitized Facts Block view model. */
export function audioMiddlewareFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'audio-middleware' || !isRawRecord(data)) return null
  const rows: FactsRow[] = []
  const warnings: string[] = []
  const items: string[] = []

  const mw = data.middleware === 'fmod' ? 'FMOD' : 'Wwise'
  const kind = cleanFactString(data.kind)
  rows.push({ label: 'Middleware', value: kind ? `${mw} (${kind})` : mw })

  const workUnitType = cleanFactString(data.workUnitType)
  if (workUnitType) rows.push({ label: 'Work unit type', value: workUnitType })
  const schemaVersion = cleanFactString(data.schemaVersion)
  if (schemaVersion) rows.push({ label: 'Schema version', value: schemaVersion })
  const serializationModel = cleanFactString(data.serializationModel)
  if (serializationModel) rows.push({ label: 'Serialization model', value: serializationModel })
  if (typeof data.bankVersion === 'number') rows.push({ label: 'Bank version', value: String(data.bankVersion) })
  if (typeof data.soundbankId === 'number') rows.push({ label: 'SoundBank ID', value: `0x${(data.soundbankId >>> 0).toString(16)}` })
  if (typeof data.embeddedWems === 'number') rows.push({ label: 'Embedded WEMs', value: String(data.embeddedWems) })
  if (typeof data.hircObjects === 'number') rows.push({ label: 'HIRC objects', value: String(data.hircObjects) })
  if (typeof data.sampleCount === 'number') rows.push({ label: 'Samples', value: String(data.sampleCount) })
  const codec = cleanFactString(data.codec)
  if (codec) rows.push({ label: 'Codec', value: codec })
  if (typeof data.fsbVersion === 'number') rows.push({ label: 'FSB version', value: `FSB${data.fsbVersion}` })

  if (isRawRecord(data.counts)) {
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
        const s = cleanFactString(v)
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
