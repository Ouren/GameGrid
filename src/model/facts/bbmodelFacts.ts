/**
 * Facts Block formatter for Blockbench (`.bbmodel`) files.
 */
import type { GenericFactsView } from './blenderFacts'
import { cleanFactText, factCount, formatFactNum, isRawRecord } from './sanitize'

export function bbmodelFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'bbmodel' || !isRawRecord(data)) return null
  const rows: { label: string; value: string }[] = []
  const modelFormat = cleanFactText(data.modelFormat, 64)
  const formatVersion = cleanFactText(data.formatVersion, 32)
  if (modelFormat || formatVersion) {
    const parts = [modelFormat, formatVersion ? `v${formatVersion}` : null].filter(Boolean).join(', ')
    rows.push({ label: 'Format', value: `Blockbench (${parts})` })
  }
  const cubes = factCount(data.cubes) ?? 0
  const meshes = factCount(data.meshes) ?? 0
  const elements = factCount(data.elements)
  if (elements !== null) {
    const detail = cubes > 0 && meshes > 0 ? ` (${formatFactNum(cubes)} cubes, ${formatFactNum(meshes)} meshes)` : meshes > 0 ? ` (${formatFactNum(meshes)} meshes)` : cubes > 0 ? ` (${formatFactNum(cubes)} cubes)` : ''
    rows.push({ label: 'Elements', value: `${formatFactNum(elements)}${detail}` })
  }
  const groups = factCount(data.groups)
  if (groups !== null) rows.push({ label: 'Groups', value: formatFactNum(groups) })
  const textures = factCount(data.textures)
  const embedded = factCount(data.embeddedTextures)
  if (textures !== null) {
    rows.push({
      label: 'Textures',
      value: embedded !== null && embedded > 0 ? `${formatFactNum(textures)} (${formatFactNum(embedded)} embedded)` : formatFactNum(textures),
    })
  }
  if (isRawRecord(data.resolution)) {
    const w = factCount(data.resolution.width)
    const h = factCount(data.resolution.height)
    if (w !== null && h !== null) rows.push({ label: 'UV resolution', value: `${formatFactNum(w)} × ${formatFactNum(h)}` })
  }
  const animations = factCount(data.animations)
  if (animations !== null) rows.push({ label: 'Animations', value: formatFactNum(animations) })
  if (typeof data.boxUv === 'boolean') rows.push({ label: 'Box UV', value: data.boxUv ? 'Yes' : 'No' })

  const animNames = Array.isArray(data.animationNames)
    ? data.animationNames.map((n) => cleanFactText(n, 80)).filter((n): n is string => n !== null).slice(0, 64)
    : []

  if (rows.length === 0) return null
  return {
    title: 'Blockbench model',
    rows,
    ...(animNames.length ? { listHeading: 'Animations', items: animNames } : { items: [] }),
    warnings: [],
  }
}
