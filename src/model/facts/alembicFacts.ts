/**
 * Facts Block formatter for Alembic (`.abc`) cache headers.
 */
import type { GenericFactsView } from './blenderFacts'
import { cleanFactText, factCount, formatFactNum, isRawRecord } from './sanitize'

export function alembicFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'alembic' || !isRawRecord(data)) return null
  const container = cleanFactText(data.container, 24)
  const rows: { label: string; value: string }[] = []
  if (container) {
    rows.push({
      label: 'Container',
      value: container === 'ogawa' ? 'Ogawa' : container === 'hdf5' ? 'HDF5' : 'Unknown',
    })
  }
  const formatVersion = factCount(data.formatVersion)
  if (formatVersion !== null) rows.push({ label: 'Format version', value: String(formatVersion) })
  const rootChildren = factCount(data.rootChildren)
  if (rootChildren !== null) rows.push({ label: 'Root objects', value: formatFactNum(rootChildren) })
  if (typeof data.frozen === 'boolean') rows.push({ label: 'Closed cleanly', value: data.frozen ? 'Yes' : 'No' })
  const abcVersion = cleanFactText(data.abcVersion, 64)
  if (abcVersion) rows.push({ label: 'Alembic version', value: abcVersion })
  const application = cleanFactText(data.application, 96)
  if (application) rows.push({ label: 'Application', value: application })
  const dateWritten = cleanFactText(data.dateWritten, 64)
  if (dateWritten) rows.push({ label: 'Written', value: dateWritten })
  const description = cleanFactText(data.description, 120)
  if (description) rows.push({ label: 'Description', value: description })

  const items = Array.isArray(data.schemaTypes)
    ? data.schemaTypes.map((x) => cleanFactText(x, 48)).filter((x): x is string => x !== null).slice(0, 16)
    : []
  const warnings = Array.isArray(data.warnings)
    ? data.warnings.map((w) => cleanFactText(w, 160)).filter((w): w is string => w !== null).slice(0, 8)
    : []
  if (data.truncated === true) warnings.push('Only the first 2 MiB header region was scanned.')

  return {
    title: 'Alembic cache',
    rows,
    ...(items.length ? { listHeading: 'Detected schema types', items } : { items: [] }),
    warnings,
  }
}
