import { linkGithubRepo } from '@/git'
import { getAppPayload } from '@/lib/getAppPayload'
import { assertSameOrigin } from '@/runtime/http'
import { HttpError, json, queryError, readBody } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

/**
 * POST /git/repos/<id>/github  body {githubRepo: "owner/name" | null}
 * Records the owner/name the user confirmed for a local repo (null unlinks).
 * 200 {id, githubRepo}; 403 cross-origin or no Origin header; 400 {error: 'bad body' | 'not owner/name'}; 404 {error: 'no such repo'}.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  const { id } = await params
  return queryError('git-repo-github', async () => {
    let raw: unknown
    try {
      raw = await readBody(req)
    } catch (e) {
      if (e instanceof HttpError && e.status === 413) throw e
      throw new HttpError('bad body', 400)
    }
    const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { githubRepo?: unknown }) : null
    const value = body?.githubRepo
    if (!body || !('githubRepo' in body) || (value !== null && typeof value !== 'string')) {
      throw new HttpError('bad body', 400)
    }
    const payload = await getAppPayload()
    const found = await payload.find({ collection: 'git-repos', where: { id: { equals: id } }, limit: 1, depth: 0 })
    if (!found.docs[0]) throw new HttpError('no such repo', 404)
    try {
      await linkGithubRepo(payload, id, value as string | null)
    } catch {
      throw new HttpError('not owner/name', 400)
    }
    return json({ id, githubRepo: value })
  })
}
