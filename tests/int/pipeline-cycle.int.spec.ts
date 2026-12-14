/**
 * `checkTaskBlockedByCycle` reads only the part of the project's task graph that the new `blockedBy` list
 * reaches (a recursive query), so there is no cap on how many tasks the project has.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { checkTaskBlockedByCycle } from '@/model/pipeline'

import { bootPayload } from '../helpers/indexMatchesDisk'

let payload: Payload
let close: () => Promise<void>
beforeAll(async () => {
  ;({ payload, close } = await bootPayload())
})
afterAll(async () => {
  await close?.()
})

const db = () => (payload.db as unknown as { drizzle: { run(q: unknown): Promise<unknown>; all<T>(q: unknown): Promise<T[]> } }).drizzle
const project = async (name: string) => Number((await payload.create({ collection: 'projects', data: { name: `${name}-${Date.now()}` } })).id)
const task = async (projectId: number, title: string, blockedBy: number[] = []) =>
  Number((await payload.create({ collection: 'tasks', data: { project: projectId, title, blockedBy } as never, depth: 0 })).id)

describe('checkTaskBlockedByCycle', () => {
  it('finds a transitive cycle and ignores an acyclic dependency', async () => {
    const p = await project('cycle-basic')
    const a = await task(p, 'A')
    const b = await task(p, 'B', [a])
    const c = await task(p, 'C', [b])
    const free = await task(p, 'free')

    expect(await checkTaskBlockedByCycle(payload, undefined, a, p, [c])).toEqual([a, c, b, a])
    expect(await checkTaskBlockedByCycle(payload, undefined, a, p, [a])).toEqual([a, a])
    expect(await checkTaskBlockedByCycle(payload, undefined, free, p, [c])).toBeNull()
    expect(await checkTaskBlockedByCycle(payload, undefined, c, p, [a])).toBeNull()
    expect(await checkTaskBlockedByCycle(payload, undefined, null, p, [a])).toBeNull()
  })

  it('is not capped at 2000 tasks per project', async () => {
    const p = await project('cycle-long')
    const N = 2100
    await db().run(sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${N})
      INSERT INTO tasks (project_id, title) SELECT ${p}, 'chain ' || i FROM n`)
    const ids = (await db().all<{ id: number }>(sql`SELECT id FROM tasks WHERE project_id = ${p} ORDER BY id`)).map((r) => Number(r.id))
    expect(ids).toHaveLength(N)
    // ids[k] is blocked by ids[k - 1]: one long chain.
    await db().run(sql`INSERT INTO tasks_rels (parent_id, path, tasks_id, "order")
      SELECT b.id, 'blockedBy', a.id, 1 FROM tasks a JOIN tasks b ON b.id = a.id + 1 WHERE a.project_id = ${p} AND b.project_id = ${p}`)

    const head = ids[0]!
    const tail = ids[N - 1]!
    const cycle = await checkTaskBlockedByCycle(payload, undefined, head, p, [tail])
    expect(cycle).not.toBeNull()
    expect(cycle![0]).toBe(head)
    expect(cycle![cycle!.length - 1]).toBe(head)
    expect(cycle).toHaveLength(N + 1)
    expect(await checkTaskBlockedByCycle(payload, undefined, tail, p, [head])).toBeNull()
  }, 60_000)
})
