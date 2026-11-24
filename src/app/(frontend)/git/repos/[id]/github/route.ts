import { getPayload } from 'payload'

import config from '@/payload.config'
import { linkGithubRepo } from '@/git'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'no-store' }

/**
 * POST /git/repos/<id>/github  body {githubRepo: "owner/name" | null}
 * Records the owner/name the user confirmed for a local repo (null unlinks).
 * 200 {id, githubRepo}; 403 cross-origin or no Origin header; 400 {error: 'bad body' | 'not owner/name'}; 404 {error: 'no such repo'}.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const { id } = await params
  const body = (await req.json().catch(() => null)) as { githubRepo?: unknown } | null
  const value = body?.githubRepo
  if (!body || !('githubRepo' in body) || (value !== null && typeof value !== 'string')) {
    return Response.json({ error: 'bad body' }, { status: 400, headers })
  }
  const payload = await getPayload({ config: await config })
  const found = await payload.find({ collection: 'git-repos', where: { id: { equals: id } }, limit: 1, depth: 0 })
  if (!found.docs[0]) return Response.json({ error: 'no such repo' }, { status: 404, headers })
  try {
    await linkGithubRepo(payload, id, value as string | null)
  } catch {
    return Response.json({ error: 'not owner/name' }, { status: 400, headers })
  }
  return Response.json({ id, githubRepo: value }, { headers })
}
