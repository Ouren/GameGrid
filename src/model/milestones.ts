/** Server only: a project's milestones with how far along each is via a single grouped SQL read-model. */
import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'

import { rowReader } from '@/lib/pagedRows'
import { CHUNK, chunked } from '@/model/tx'

export interface MilestoneSummary {
  id: number
  title: string
  dueOn: string | null
  state: string
  done: number
  total: number
}

export async function countsFor(payload: Payload, milestoneId: number): Promise<{ done: number; total: number }> {
  const [total, done] = await Promise.all([
    payload.count({ collection: 'tasks', where: { milestone: { equals: milestoneId } } }),
    payload.count({ collection: 'tasks', where: { and: [{ milestone: { equals: milestoneId } }, { status: { equals: 'done' } }] } }),
  ])
  return { total: total.totalDocs, done: done.totalDocs }
}

/**
 * Loads all milestones for `projectId` and computes `total` & `done` task counts in batched grouped SQL
 * queries instead of 2*N per-milestone `payload.count` queries.
 */
export async function loadMilestones(payload: Payload, projectId: number): Promise<MilestoneSummary[]> {
  const found = await payload.find({
    collection: 'milestones',
    where: { project: { equals: projectId } },
    sort: ['-state', 'dueOn', 'title'],
    limit: 200,
    depth: 0,
  })
  if (found.docs.length === 0) return []

  const ids = found.docs.map((m) => Number(m.id)).filter((n) => Number.isSafeInteger(n) && n > 0)
  const countsById = new Map<number, { done: number; total: number }>()
  const db = rowReader(payload)

  for (const part of chunked(ids, CHUNK)) {
    const idSql = sql.join(
      part.map((id) => sql`${id}`),
      sql`, `,
    )
    const rows = await db.all<{ id: number; total: number; done: number }>(
      sql`SELECT milestone_id AS id, COUNT(*) AS total, SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done FROM tasks WHERE milestone_id IN (${idSql}) GROUP BY milestone_id`,
    )
    for (const r of rows) {
      countsById.set(Number(r.id), { total: Number(r.total ?? 0), done: Number(r.done ?? 0) })
    }
  }

  return found.docs.map((m) => {
    const id = Number(m.id)
    const counts = countsById.get(id) ?? { done: 0, total: 0 }
    return {
      id,
      title: String(m.title),
      dueOn: m.dueOn || null,
      state: String(m.state ?? 'open'),
      done: counts.done,
      total: counts.total,
    }
  })
}
