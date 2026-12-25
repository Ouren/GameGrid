/**
 * Facts Block formatter for Spine 2D (`.json`, `.skel`) skeletons.
 */
import type { GenericFactsView } from './blenderFacts'
import { cleanFactText, factCount, formatFactNum, isRawRecord } from './sanitize'

export function spineFacts(analyzer: string, data: unknown): GenericFactsView | null {
  if (analyzer !== 'spine' || !isRawRecord(data)) return null
  const rows: { label: string; value: string }[] = []
  const version = cleanFactText(data.version, 32)
  if (version) rows.push({ label: 'Runtime version', value: `${version}${data.binary === true ? ' (binary)' : ''}` })

  const w = typeof data.width === 'number' && Number.isFinite(data.width) ? Math.round(data.width) : 0
  const h = typeof data.height === 'number' && Number.isFinite(data.height) ? Math.round(data.height) : 0
  if (w > 0 && h > 0) rows.push({ label: 'Bounds', value: `${formatFactNum(w)} × ${formatFactNum(h)} px` })

  const bones = factCount(data.boneCount)
  if (bones !== null && (bones > 0 || data.binary !== true)) rows.push({ label: 'Bones', value: formatFactNum(bones) })
  const slots = factCount(data.slotCount)
  if (slots !== null && (slots > 0 || data.binary !== true)) rows.push({ label: 'Slots', value: formatFactNum(slots) })
  const skins = factCount(data.skinCount)
  if (skins !== null && (skins > 0 || data.binary !== true)) rows.push({ label: 'Skins', value: formatFactNum(skins) })

  const ik = factCount(data.ikConstraints) ?? 0
  const tr = factCount(data.transformConstraints) ?? 0
  const pa = factCount(data.pathConstraints) ?? 0
  if (ik + tr + pa > 0) {
    const parts: string[] = []
    if (ik > 0) parts.push(`${formatFactNum(ik)} IK`)
    if (tr > 0) parts.push(`${formatFactNum(tr)} transform`)
    if (pa > 0) parts.push(`${formatFactNum(pa)} path`)
    rows.push({ label: 'Constraints', value: parts.join(', ') })
  }

  const animNames = Array.isArray(data.animationNames)
    ? data.animationNames.map((n) => cleanFactText(n, 80)).filter((n): n is string => n !== null).slice(0, 128)
    : []

  if (rows.length === 0) return null
  return {
    title: 'Spine skeleton',
    rows,
    ...(animNames.length ? { listHeading: 'Animations', items: animNames } : { items: [] }),
    warnings: [],
  }
}
