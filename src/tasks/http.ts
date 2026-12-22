/**
 * The task routes (docs/contracts/tasks-t1.md §3, decision B), all under /runtime. Writes check the
 * origin. Server only.
 */
import type { Payload } from 'payload'
import { ZodError } from 'zod'

import { getCurrentProfile } from '../profiles'
import { assertSameOrigin } from '../runtime/http'
import { HttpError, json, queryError, readBody } from '../runtime/jsonRoute'
import { MoveError, moveTask, parseMove } from './actions'
import { localYmd } from './dates'
import { MAX_QUERY_LIMIT, TASK_GROUPS, TASK_SORTS, decodeCursor, milestoneProgress, myTasks, queryTasks, type TaskGroupBy, type TaskSort } from './query'
import { peopleForRows } from './people'
import { getDefaultTrackerRuntime } from './sync/runtime'
import { TaskFilterLimitError, parseTaskFilter } from './taskFilter'

const ID = /^[1-9]\d{0,14}$/
const query = (req: Request) => new URL(req.url).searchParams

async function projectParam(payload: Payload, raw: string | null): Promise<number> {
  if (!raw || !ID.test(raw)) throw new HttpError('project must be a project id')
  const found = await payload.find({ collection: 'projects', where: { id: { equals: Number(raw) } }, limit: 1, depth: 0, select: {} as never })
  if (!found.docs.length) throw new HttpError('no such project', 404)
  return Number(raw)
}

/** GET /runtime/tasks/query?project=<id>|all&filter=<json>&group=&sort=[-]key&cursor=&limit=&quick=1 */
export function handleQueryTasks(payload: Payload, req: Request): Promise<Response> {
  return queryError('tasks', async () => {
    const q = query(req)
    // `all`: every project (My tasks); the project's name comes on each row.
    const project = q.get('project') === 'all' ? null : await projectParam(payload, q.get('project'))
    const quick = q.get('quick')
    if (quick !== null && quick !== '1') throw new HttpError('quick must be 1')
    let filter
    try {
      filter = parseTaskFilter(q.get('filter') ? JSON.parse(q.get('filter') as string) : { mode: 'all', clauses: [] })
    } catch (e) {
      if (e instanceof TaskFilterLimitError) throw new HttpError(e.message)
      if (e instanceof ZodError) throw new HttpError(`the filter is not valid: ${e.issues[0]?.message ?? 'bad shape'}`)
      throw new HttpError('the filter must be JSON')
    }
    const rawSort = q.get('sort') ?? '-updated'
    const desc = rawSort.startsWith('-')
    const sort = (desc ? rawSort.slice(1) : rawSort) as TaskSort
    if (!(TASK_SORTS as readonly string[]).includes(sort)) throw new HttpError(`sort must be one of ${TASK_SORTS.join(', ')} (with - for descending)`)
    const group = q.get('group') || undefined
    if (group && !(TASK_GROUPS as readonly string[]).includes(group)) throw new HttpError(`group must be one of ${TASK_GROUPS.join(', ')}`)
    const rawLimit = q.get('limit') ?? '50'
    if (!/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > MAX_QUERY_LIMIT) throw new HttpError(`limit must be 1 to ${MAX_QUERY_LIMIT}`)
    const rawCursor = q.get('cursor')
    const cursor = rawCursor ? decodeCursor(rawCursor) : null
    if (rawCursor && !cursor) throw new HttpError('cursor is not valid')
    const me = Number((await getCurrentProfile(req, payload)).id)
    const result = await queryTasks(payload, {
      project,
      filter,
      ctx: { today: localYmd(new Date()), me },
      sort,
      desc,
      cursor,
      limit: Number(rawLimit),
      group: group as TaskGroupBy | undefined,
      quick: quick === '1',
    })
    // The Assignees column: profiles, the linked item's assignees, and "me" as the signed-in tracker account.
    const people = await peopleForRows(payload, result.rows, me, () => getDefaultTrackerRuntime().allAccounts())
    return json({ ...result, rows: result.rows.map((r) => ({ ...r, people: people.get(r.id) ?? [] })) })
  })
}

/** POST /runtime/tasks/:id/move { field, from?, value, expectedUpdatedAt? } */
export function handleMoveTask(payload: Payload, id: string, req: Request): Promise<Response> {
  return queryError('tasks', async () => {
    const refused = assertSameOrigin(req)
    if (refused) return refused
    if (!ID.test(id)) return json({ error: 'no such task' }, 404)
    const body = await readBody(req)
    try {
      const parsed = parseMove(body)
      const profile = await getCurrentProfile(req, payload)
      const doc = await moveTask(payload, Number(id), parsed, Number(profile.id))
      return json({ doc })
    } catch (e) {
      if (e instanceof MoveError) return json({ error: e.message, ...(e.current ? { current: e.current } : {}) }, e.status)
      throw e
    }
  })
}

/** GET /runtime/tasks/mine[?project=] — the current profile's buckets. */
export function handleMyTasks(payload: Payload, req: Request): Promise<Response> {
  return queryError('tasks', async () => {
    const raw = query(req).get('project')
    const project = raw ? await projectParam(payload, raw) : null
    const me = Number((await getCurrentProfile(req, payload)).id)
    return json(await myTasks(payload, me, localYmd(new Date()), project))
  })
}

/** GET /runtime/milestones/:id/progress */
export function handleMilestoneProgress(payload: Payload, id: string): Promise<Response> {
  return queryError('tasks', async () => {
    if (!ID.test(id)) return json({ error: 'no such milestone' }, 404)
    const progress = await milestoneProgress(payload, Number(id), localYmd(new Date()))
    return progress ? json(progress) : json({ error: 'no such milestone' }, 404)
  })
}
