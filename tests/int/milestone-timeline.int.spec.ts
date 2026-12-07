/**
 * Tests Wave 4A/4B-1 Grouped `loadMilestones` read-model and `computeTimelineLayout`.
 */
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { loadMilestones } from '@/components/app/loadMilestones'
import { computeTimelineLayout } from '@/components/app/timelineUtils'

import { boot, countFinds, tempDb } from '../helpers/reviewFixtures'

describe('computeTimelineLayout', () => {
  it('computes scheduled bar positions, dependency edges, and separates unscheduled tasks', () => {
    const layout = computeTimelineLayout({
      today: '2026-12-06',
      milestoneDueOn: '2026-12-20',
      tasks: [
        {
          id: 1,
          ref: 1,
          title: 'Blockout',
          status: 'done',
          step: 'blockout',
          startDate: '2026-12-01',
          dueDate: '2026-12-05',
          blockedBy: [],
        },
        {
          id: 2,
          ref: 2,
          title: 'Texture',
          status: 'in-progress',
          step: 'texture',
          startDate: '2026-12-06',
          dueDate: '2026-12-12',
          blockedBy: [1],
        },
        {
          id: 3,
          ref: 3,
          title: 'Engine Integration',
          status: 'todo',
          step: 'engine',
          startDate: '2026-12-12',
          dueDate: '2026-12-18',
          blockedBy: [2],
        },
        {
          id: 4,
          ref: 4,
          title: 'Polish Notes',
          status: 'todo',
          blockedBy: [2],
        },
      ],
    })

    expect(layout.scheduled).toHaveLength(3)
    expect(layout.unscheduled).toHaveLength(1)
    expect(layout.unscheduled[0]!.blocked).toBe(true)
    expect(layout.scheduled[1]!.blocked).toBe(false) // blocker #1 is done
    expect(layout.scheduled[2]!.blocked).toBe(true) // blocker #2 is in-progress
    expect(layout.edges).toHaveLength(2)
    expect(layout.todayPct).not.toBeNull()
    expect(layout.milestoneDuePct).not.toBeNull()
  })
})

tempDb('gg-milestone-timeline-')
let payload: Payload

beforeAll(async () => {
  payload = await boot()
})

afterAll(async () => {
  await payload?.destroy?.()
})

describe('Grouped loadMilestones read-model (Payload SQLite)', () => {
  it('computes done/total counts across multiple milestones without per-milestone count queries', async () => {
    const proj = await payload.create({ collection: 'projects', data: { name: 'MilestoneProj' } })
    const m1 = await payload.create({ collection: 'milestones', data: { project: proj.id, title: 'Alpha' } as never })
    const m2 = await payload.create({ collection: 'milestones', data: { project: proj.id, title: 'Beta' } as never })
    const mEmpty = await payload.create({ collection: 'milestones', data: { project: proj.id, title: 'Empty' } as never })

    await payload.create({ collection: 'tasks', data: { project: proj.id, title: 'A1', milestone: m1.id, status: 'done', priority: 'none' } })
    await payload.create({ collection: 'tasks', data: { project: proj.id, title: 'A2', milestone: m1.id, status: 'done', priority: 'none' } })
    await payload.create({ collection: 'tasks', data: { project: proj.id, title: 'A3', milestone: m1.id, status: 'todo', priority: 'none' } })
    await payload.create({ collection: 'tasks', data: { project: proj.id, title: 'B1', milestone: m2.id, status: 'in-progress', priority: 'none' } })

    const { result, finds } = await countFinds(payload, () => loadMilestones(payload, Number(proj.id)))
    expect(finds['tasks'] ?? 0).toBe(0)

    const byId = new Map(result.map((r) => [r.id, r]))
    expect(byId.get(Number(m1.id))).toMatchObject({ total: 3, done: 2 })
    expect(byId.get(Number(m2.id))).toMatchObject({ total: 1, done: 0 })
    expect(byId.get(Number(mEmpty.id))).toMatchObject({ total: 0, done: 0 })
  })
})
