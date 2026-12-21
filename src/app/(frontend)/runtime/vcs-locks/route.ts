/**
 * GET /runtime/vcs-locks?projectId=...&refresh=1 — returns active binary locks and checkouts
 * across Git LFS, Perforce, and Unity VCS (Plastic) for the project's folder sources.
 */
import { getAppPayload } from '@/lib/getAppPayload'
import { getProjectVcsLocks } from '@/model/vcsLocks'
import { json, queryError, resolveRuntimeProjectId } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  return queryError('vcs-locks', async () => {
    const refresh = new URL(req.url).searchParams.get('refresh') === '1'
    const payload = await getAppPayload()
    const projectId = await resolveRuntimeProjectId(req, payload)
    const snapshot = await getProjectVcsLocks(payload, projectId, { refresh })
    return json(snapshot, 200)
  })
}
