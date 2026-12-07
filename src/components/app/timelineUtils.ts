/**
 * Pure date-range and dependency-layout computation for `MilestoneTimeline`.
 */
import { isTaskBlocked } from '@/model/pipelineSchema'

export interface TimelineTaskInput {
  id: number
  ref?: number | null
  title: string
  status: string
  step?: string | null
  startDate?: string | null
  dueDate?: string | null
  blockedBy: number[]
  assetName?: string | null
}

export interface TimelineBarItem extends TimelineTaskInput {
  startPct: number
  widthPct: number
  rowIndex: number
  blocked: boolean
  openBlockers: number[]
}

export interface TimelineEdge {
  fromTaskId: number
  toTaskId: number
  fromRow: number
  toRow: number
  fromPct: number
  toPct: number
}

export interface TimelineLayout {
  minDay: string
  maxDay: string
  totalDays: number
  todayPct: number | null
  milestoneDuePct: number | null
  scheduled: TimelineBarItem[]
  unscheduled: (TimelineTaskInput & { blocked: boolean; openBlockers: number[] })[]
  edges: TimelineEdge[]
  ticks: { day: string; label: string; pct: number }[]
}

const MS_PER_DAY = 86_400_000
const dayToMs = (ymd: string): number => Date.parse(`${ymd}T00:00:00Z`)
const msToDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const isYmdStr = (v?: string | null): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

/** Computes bar positions (`0..100%`), vertical markers, and SVG dependency edges for a milestone timeline. */
export function computeTimelineLayout(input: {
  tasks: readonly TimelineTaskInput[]
  today: string
  milestoneDueOn?: string | null
}): TimelineLayout {
  const statusById = new Map(input.tasks.map((t) => [t.id, t.status]))
  const scheduledRaw: TimelineTaskInput[] = []
  const unscheduledRaw: TimelineTaskInput[] = []

  for (const t of input.tasks) {
    if (isYmdStr(t.startDate) || isYmdStr(t.dueDate)) scheduledRaw.push(t)
    else unscheduledRaw.push(t)
  }

  let minMs = dayToMs(isYmdStr(input.today) ? input.today : msToDay(Date.now()))
  let maxMs = minMs + 14 * MS_PER_DAY

  if (isYmdStr(input.milestoneDueOn)) {
    const mMs = dayToMs(input.milestoneDueOn)
    if (mMs < minMs) minMs = mMs
    if (mMs > maxMs) maxMs = mMs
  }

  for (const t of scheduledRaw) {
    const sMs = isYmdStr(t.startDate) ? dayToMs(t.startDate) : dayToMs(t.dueDate!) - 2 * MS_PER_DAY
    const eMs = isYmdStr(t.dueDate) ? dayToMs(t.dueDate) : dayToMs(t.startDate!) + 2 * MS_PER_DAY
    minMs = Math.min(minMs, sMs)
    maxMs = Math.max(maxMs, eMs)
  }

  // Pad boundaries slightly and ensure minimum 7-day span
  minMs -= MS_PER_DAY
  maxMs += MS_PER_DAY
  if (maxMs - minMs < 7 * MS_PER_DAY) maxMs = minMs + 7 * MS_PER_DAY

  const spanMs = Math.max(MS_PER_DAY, maxMs - minMs)
  const totalDays = Math.round(spanMs / MS_PER_DAY)
  const pctOf = (ms: number) => Math.max(0, Math.min(100, ((ms - minMs) / spanMs) * 100))

  const scheduled: TimelineBarItem[] = scheduledRaw.map((t, rowIndex) => {
    const rawStart = isYmdStr(t.startDate) ? dayToMs(t.startDate) : dayToMs(t.dueDate!) - MS_PER_DAY
    const rawEnd = isYmdStr(t.dueDate) ? dayToMs(t.dueDate) + MS_PER_DAY : rawStart + 2 * MS_PER_DAY
    const startMs = Math.min(rawStart, rawEnd - MS_PER_DAY)
    const endMs = Math.max(rawEnd, startMs + MS_PER_DAY)
    const startPct = pctOf(startMs)
    const endPct = pctOf(endMs)
    const blockInfo = isTaskBlocked(t.blockedBy, statusById)
    return {
      ...t,
      startPct,
      widthPct: Math.max(3, endPct - startPct),
      rowIndex,
      blocked: blockInfo.blocked,
      openBlockers: blockInfo.openBlockers,
    }
  })

  const barById = new Map(scheduled.map((s) => [s.id, s]))
  const edges: TimelineEdge[] = []
  for (const target of scheduled) {
    for (const blockerId of target.blockedBy) {
      const from = barById.get(blockerId)
      if (!from) continue
      edges.push({
        fromTaskId: from.id,
        toTaskId: target.id,
        fromRow: from.rowIndex,
        toRow: target.rowIndex,
        fromPct: Math.min(99, from.startPct + from.widthPct),
        toPct: target.startPct,
      })
    }
  }

  const unscheduled = unscheduledRaw.map((t) => {
    const b = isTaskBlocked(t.blockedBy, statusById)
    return { ...t, blocked: b.blocked, openBlockers: b.openBlockers }
  })

  const tickCount = Math.min(6, Math.max(3, Math.floor(totalDays / 4)))
  const ticks: { day: string; label: string; pct: number }[] = []
  for (let i = 0; i <= tickCount; i++) {
    const ms = minMs + Math.round((spanMs * i) / tickCount)
    const d = msToDay(ms)
    ticks.push({ day: d, label: d.slice(5), pct: (i / tickCount) * 100 })
  }

  const todayMs = isYmdStr(input.today) ? dayToMs(input.today) : null
  const dueMs = isYmdStr(input.milestoneDueOn) ? dayToMs(input.milestoneDueOn) : null

  return {
    minDay: msToDay(minMs),
    maxDay: msToDay(maxMs),
    totalDays,
    todayPct: todayMs !== null && todayMs >= minMs && todayMs <= maxMs ? pctOf(todayMs) : null,
    milestoneDuePct: dueMs !== null && dueMs >= minMs && dueMs <= maxMs ? pctOf(dueMs) : null,
    scheduled,
    unscheduled,
    edges,
    ticks,
  }
}
