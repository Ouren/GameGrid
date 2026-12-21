/**
 * GET /runtime/vcs-locks?projectId=...&refresh=1 — returns active binary locks and checkouts
 * across Git LFS, Perforce, and Unity VCS (Plastic) for the project's folder sources.
 */
import { getRequestProject } from '@/components/app/workspaceContext'
import { getAppPayload } from '@/lib/getAppPayload'
import { getProjectVcsLocks } from '@/model/vcsLocksService'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

export async function GET(req: Request) {
  const url = new URL(req.url)
  const rawPid = url.searchParams.get('projectId')
  const refresh = url.searchParams.get('refresh') === '1'
  const payload = await getAppPayload()

  let projectId: number
  if (rawPid !== null && rawPid.trim() !== '') {
    if (!/^\d{1,15}$/.test(rawPid.trim())) {
      return Response.json({ error: 'Invalid projectId.' }, { status: 400, headers: NO_STORE })
    }
    projectId = Number(rawPid.trim())
  } else {
    const project = await getRequestProject(payload)
    projectId = Number(project.id)
  }

  const snapshot = await getProjectVcsLocks(payload, projectId, { refresh })
  return Response.json(snapshot, { status: 200, headers: NO_STORE })
}
