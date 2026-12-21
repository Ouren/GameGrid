/**
 * Facts Block formatter for Localization files (`.po`, `.pot`, `.locres`).
 */
import type { GenericFactsView } from './blenderFacts'
import { cleanFactText, factCount, formatFactNum, isRawRecord } from './sanitize'

export function localizationFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'localization' || !isRawRecord(data)) return null
  const fmt = cleanFactText(data.format, 16) ?? 'loc'
  const rows: { label: string; value: string }[] = []
  rows.push({
    label: 'Format',
    value: fmt === 'locres' ? 'Unreal .locres' : fmt === 'pot' ? 'Gettext template (.pot)' : 'Gettext catalog (.po)',
  })
  const language = cleanFactText(data.language, 32)
  if (language) rows.push({ label: 'Language', value: language })
  const version = factCount(data.version)
  if (version !== null) rows.push({ label: 'Binary version', value: String(version) })
  const total = factCount(data.totalKeys) ?? 0
  const translated = factCount(data.translatedKeys) ?? 0
  const missing = factCount(data.missingKeys) ?? 0
  const fuzzy = factCount(data.fuzzyKeys) ?? 0
  const placeholders = factCount(data.placeholderMismatches) ?? 0
  const overflows = factCount(data.lengthOverflows) ?? 0
  const namespaces = factCount(data.namespaceCount)
  if (namespaces !== null) rows.push({ label: 'Namespaces', value: formatFactNum(namespaces) })
  rows.push({ label: 'Entries', value: formatFactNum(total) })
  rows.push({
    label: 'Translated',
    value: total > 0 ? `${formatFactNum(translated)} (${Math.round((translated / total) * 100)}%)` : '0',
  })
  if (missing > 0) rows.push({ label: 'Missing', value: formatFactNum(missing) })
  if (fuzzy > 0) rows.push({ label: 'Fuzzy', value: formatFactNum(fuzzy) })
  if (placeholders > 0) rows.push({ label: 'Placeholder mismatches', value: formatFactNum(placeholders) })
  if (overflows > 0) rows.push({ label: 'Length warnings', value: formatFactNum(overflows) })
  const longest = factCount(data.longestValueLength)
  if (longest !== null && longest > 0) rows.push({ label: 'Longest string', value: `${formatFactNum(longest)} chars` })

  const issues = Array.isArray(data.sampleIssues)
    ? data.sampleIssues
        .filter(isRawRecord)
        .map((it) => {
          const kind = cleanFactText(it.kind, 32) ?? 'issue'
          const key = cleanFactText(it.key, 64) ?? ''
          const detail = cleanFactText(it.detail, 96) ?? ''
          return `${kind}: ${key}${detail ? ` — ${detail}` : ''}`
        })
        .slice(0, 12)
    : []

  const keys = Array.isArray(data.sampleKeys)
    ? data.sampleKeys.map((k) => cleanFactText(k, 64)).filter((k): k is string => k !== null).slice(0, 12)
    : []

  const warnings = Array.isArray(data.warnings)
    ? data.warnings.map((w) => cleanFactText(w, 160)).filter((w): w is string => w !== null).slice(0, 8)
    : []

  const items = issues.length ? issues : keys
  return {
    title: 'Localization',
    rows,
    ...(items.length ? { listHeading: issues.length ? 'Sample issues' : 'Sample keys', items } : { items: [] }),
    warnings,
  }
}
