/**
 * Thin HTTP adapter for the Team Production Ledger module (`src/model/teamLedger.ts`).
 */
import { z } from 'zod'

import { getAppPayload } from '@/lib/getAppPayload'
import { createTeamLedger, type LedgerErrorCode, type LedgerResult } from '@/model/teamLedger'
import { readProfileCookie } from '@/profiles'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

function statusFor(code: LedgerErrorCode): number {
  if (code === 'no-ledger-branch') return 404
  if (code === 'internal') return 500
  return 400
}

function respond<T extends Record<string, unknown>>(result: LedgerResult<T>): Response {
  if (!result.ok) {
    return Response.json({ error: result.error }, { status: statusFor(result.code), headers: NO_STORE })
  }
  return Response.json(result, { status: 200, headers: NO_STORE })
}

/** GET /runtime/ledger : return current ledger counts & git `gamegrid-state` status, or download JSON with `?download=1`. */
export async function GET(req: Request) {
  const url = new URL(req.url)
  const rawPid = url.searchParams.get('projectId')
  const pid = rawPid && /^\d{1,15}$/.test(rawPid) ? Number(rawPid) : undefined
  const ledger = createTeamLedger({ payload: await getAppPayload() })

  if (url.searchParams.get('download') === '1') {
    const res = await ledger.exportJson(pid)
    if (!res.ok) return Response.json({ error: res.error }, { status: statusFor(res.code), headers: NO_STORE })
    return new Response(res.json, {
      status: 200,
      headers: {
        ...NO_STORE,
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${res.fileName}"`,
      },
    })
  }

  const res = await ledger.inspectStatus(pid)
  if (!res.ok) return Response.json({ error: res.error }, { status: statusFor(res.code), headers: NO_STORE })
  return Response.json(
    { project: res.project, localCounts: res.localCounts, repos: res.repos },
    { status: 200, headers: NO_STORE },
  )
}

const postSchema = z.object({
  action: z.enum(['commit-git', 'pull-git-preview', 'pull-git-apply', 'preview-json', 'apply-json']),
  projectId: z.number().int().positive().optional(),
  sourceId: z.string().max(64).optional(),
  strategy: z.enum(['keep-local', 'prefer-incoming']).optional(),
  ledger: z.unknown().optional(),
})

/** POST /runtime/ledger : commit, diff, or import a team production ledger snapshot. */
export async function POST(req: Request) {
  const denied = assertSameOrigin(req)
  if (denied) return denied

  let body: z.infer<typeof postSchema>
  try {
    const parsed = postSchema.safeParse((await req.json()) as unknown)
    if (!parsed.success) {
      return Response.json({ error: 'Invalid ledger request payload.' }, { status: 400, headers: NO_STORE })
    }
    body = parsed.data
  } catch {
    return Response.json({ error: 'Invalid JSON request body.' }, { status: 400, headers: NO_STORE })
  }

  const rawCookie = readProfileCookie(req)
  const profileId = rawCookie && /^\d{1,15}$/.test(rawCookie) ? Number(rawCookie) : null
  const strategy = body.strategy ?? 'keep-local'
  const ledger = createTeamLedger({ payload: await getAppPayload() })

  switch (body.action) {
    case 'preview-json':
      return respond(await ledger.previewJsonImport(body.projectId, body.ledger))
    case 'apply-json':
      return respond(await ledger.applyJsonImport(body.projectId, body.ledger, { strategy, profileId }))
    case 'commit-git':
      return respond(await ledger.commitToGit(body.projectId, body.sourceId))
    case 'pull-git-preview':
      return respond(await ledger.previewGitPull(body.projectId, body.sourceId))
    case 'pull-git-apply':
      return respond(await ledger.applyGitPull(body.projectId, { sourceId: body.sourceId, strategy, profileId }))
  }
}
