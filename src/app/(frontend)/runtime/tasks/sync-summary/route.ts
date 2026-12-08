import { getPayload, type Payload } from 'payload'

import config from '@/payload.config'
import { readProfileCookie } from '@/profiles'
import { HttpError, json, queryError } from '@/runtime/jsonRoute'

import { EMPTY_SYNC_SUMMARY, taskSyncSummary } from './summary'

export const dynamic = 'force-dynamic'

const ID = /^[1-9]\d{0,14}$/

const exists = async (payload: Payload, id: number): Promise<boolean> =>
  (await payload.find({ collection: 'projects', where: { id: { equals: id } }, limit: 1, depth: 0, select: {} as never })).docs.length > 0

/**
 * Without `project`: the profile's current project, else the first one. Read only: unlike the pages' own
 * lookup, it never creates a profile or a project.
 */
async function activeProject(payload: Payload, req: Request): Promise<number | null> {
  const wanted = readProfileCookie(req)
  if (wanted) {
    const profile = await payload.findByID({ collection: 'profiles', id: wanted, depth: 0 }).catch(() => null)
    const current = Number((profile?.preferences as { currentProject?: unknown } | null | undefined)?.currentProject)
    if (Number.isInteger(current) && current > 0 && (await exists(payload, current))) return current
  }
  const first = (await payload.find({ collection: 'projects', limit: 1, sort: 'id', depth: 0, select: { name: true } })).docs[0]
  return first ? Number(first.id) : null
}

/**
 * GET /runtime/tasks/sync-summary[?project=<id>]: the project's linked tasks by sync state, for the shell.
 * Local rows only: never a tracker call, never a write.
 */
export async function GET(req: Request) {
  return queryError('tasks', async () => {
    const payload = await getPayload({ config: await config })
    const raw = new URL(req.url).searchParams.get('project')
    let project: number | null
    if (raw) {
      if (!ID.test(raw)) throw new HttpError('project must be a project id')
      if (!(await exists(payload, Number(raw)))) throw new HttpError('no such project', 404)
      project = Number(raw)
    } else project = await activeProject(payload, req)
    if (project === null) return json({ project: null, ...EMPTY_SYNC_SUMMARY })
    return json({ project, ...(await taskSyncSummary(payload, project)) })
  })
}
