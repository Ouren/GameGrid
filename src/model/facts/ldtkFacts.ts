/**
 * Facts Block formatter for LDtk (`.ldtk`, `.ldtkl`) projects and levels.
 */
import type { GenericFactsView } from './blenderFacts'
import { cleanFactText, factCount, formatFactNum, isRawRecord } from './sanitize'

export function ldtkFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'ldtk' || !isRawRecord(data)) return null
  const rows: { label: string; value: string }[] = []
  const version = cleanFactText(data.jsonVersion, 32)
  if (version) rows.push({ label: 'LDtk version', value: version })
  const layout = cleanFactText(data.worldLayout, 48)
  if (layout) rows.push({ label: 'World layout', value: layout })
  const grid = factCount(data.defaultGridSize)
  if (grid !== null && grid > 0) rows.push({ label: 'Grid size', value: `${formatFactNum(grid)} px` })
  const levelCount = factCount(data.levelCount)
  if (levelCount !== null) rows.push({ label: 'Levels', value: formatFactNum(levelCount) })
  const tilesetCount = factCount(data.tilesetCount)
  if (tilesetCount !== null) rows.push({ label: 'Tilesets', value: formatFactNum(tilesetCount) })
  const entityDefCount = factCount(data.entityDefCount)
  if (entityDefCount !== null) rows.push({ label: 'Entities', value: formatFactNum(entityDefCount) })
  const enumCount = factCount(data.enumCount)
  if (enumCount !== null && enumCount > 0) rows.push({ label: 'Enums', value: formatFactNum(enumCount) })

  const levelNames = Array.isArray(data.levelNames)
    ? data.levelNames.map((n) => cleanFactText(n, 80)).filter((n): n is string => n !== null).slice(0, 64)
    : []

  if (rows.length === 0) return null
  return {
    title: data.kind === 'level' ? 'LDtk level' : 'LDtk project',
    rows,
    ...(levelNames.length ? { listHeading: 'Levels', items: levelNames } : { items: [] }),
    warnings: [],
  }
}
