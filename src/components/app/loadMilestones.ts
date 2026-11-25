/** Server only: a project's milestones with how far along each is. */
import type { Payload } from 'payload'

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

export async function loadMilestones(payload: Payload, projectId: number): Promise<MilestoneSummary[]> {
  const found = await payload.find({ collection: 'milestones', where: { project: { equals: projectId } }, sort: ['-state', 'dueOn', 'title'], limit: 200, depth: 0 })
  // Milestones are few; two counts each keep this simple.
  return Promise.all(found.docs.map(async (m) => ({ id: Number(m.id), title: String(m.title), dueOn: m.dueOn || null, state: String(m.state ?? 'open'), ...(await countsFor(payload, Number(m.id))) })))
}
