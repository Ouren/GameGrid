/**
 * Thin HTTP adapter for the Team Production Ledger module (`src/model/teamLedger.ts`).
 */
import { z } from 'zod'

import { getAppPayload } from '@/lib/getAppPayload'
import { createTeamLedger, type LedgerErrorCode, type LedgerResult } from '@/model/teamLedger'
import { readProfileCookie } from '@/profiles'
import { assertSameOrigin } from '@/runtime/http'
import { HttpError, json, NO_STORE_HEADERS, parseJsonBody, queryError } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

const MAX_LEDGER_BODY_BYTES = 4 * 1024 * 1024

function statusFor(code: LedgerErrorCode): number {
  if (code === 'no-ledger-branch') return 404
  if (code === 'internal') return 500
  return 400
}

function respond<T extends Record<string, unknown>>(result: LedgerResult<T>): Response {
  if (!result.ok) {
    return json({ error: result.error }, statusFor(result.code))
  }
  return json(result, 200)
}

function parseOptionalProjectId(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === '') return undefined
  if (!/^\d{1,15}$/.test(raw.trim())) throw new HttpError('Invalid projectId.', 400)
  const n = Number(raw.trim())
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError('Invalid projectId.', 400)
  return n
}

/** GET /runtime/ledger : return current ledger counts & git `gamegrid-state` status, or download JSON with `?download=1`. */
export async function GET(req: Request) {
  return queryError('ledger', async () => {
    const url = new URL(req.url)
    const pid = parseOptionalProjectId(url.searchParams.get('projectId'))
    const ledger = createTeamLedger({ payload: await getAppPayload() })

    if (url.searchParams.get('download') === '1') {
      const res = await ledger.exportJson(pid)
      if (!res.ok) return json({ error: res.error }, statusFor(res.code))
      return new Response(res.json, {
        status: 200,
        headers: {
          ...NO_STORE_HEADERS,
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="${res.fileName}"`,
        },
      })
    }

    const res = await ledger.inspectStatus(pid)
    if (!res.ok) return json({ error: res.error }, statusFor(res.code))
    return json({ project: res.project, localCounts: res.localCounts, repos: res.repos }, 200)
  })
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

  return queryError('ledger', async () => {
    const body = await parseJsonBody(req, postSchema, {
      maxBytes: MAX_LEDGER_BODY_BYTES,
      errorMessage: 'Invalid ledger request payload.',
    })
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
  })
}
