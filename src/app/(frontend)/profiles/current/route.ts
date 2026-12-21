import { getAppPayload } from '@/lib/getAppPayload'
import { getCurrentProfile, listProfiles, profileCookie, readProfileCookie } from '@/profiles'
import { assertSameOrigin } from '@/runtime/http'
import { HttpError, NO_STORE_HEADERS, json, queryError, readBody } from '@/runtime/jsonRoute'

export const dynamic = 'force-dynamic'

const headersWith = (extra: Record<string, string>) => ({ ...NO_STORE_HEADERS, ...extra })

/** GET /profiles/current -> { profile, profiles: [{ id, name, color }] }. Pins the cookie only when missing or stale. */
export async function GET(req: Request) {
  return queryError('profiles-current', async () => {
    const payload = await getAppPayload()
    const profile = await getCurrentProfile(req, payload)
    const profiles = (await listProfiles(payload)).map((p) => ({ id: p.id, name: p.name, color: p.color }))
    const extra: Record<string, string> = readProfileCookie(req) === String(profile.id) ? {} : { 'Set-Cookie': profileCookie(profile.id) }
    return Response.json({ profile, profiles }, { headers: headersWith(extra) })
  })
}

/** POST /profiles/current { id } switches the current profile for this machine. */
export async function POST(req: Request) {
  // Another web page must not be able to switch the profile: same-origin requests only.
  const refused = assertSameOrigin(req)
  if (refused) return refused
  return queryError('profiles-current', async () => {
    let raw: unknown
    try {
      raw = await readBody(req)
    } catch (e) {
      if (e instanceof HttpError && e.status === 413) throw e
      throw new HttpError('expected JSON like { "id": 1 }', 400)
    }
    const id = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { id?: unknown }).id : undefined
    if ((typeof id !== 'number' && typeof id !== 'string') || !/^\d{1,15}$/.test(String(id))) {
      throw new HttpError('a profile id is required', 400)
    }
    const payload = await getAppPayload()
    try {
      const profile = await payload.findByID({ collection: 'profiles', id: String(id), depth: 0 })
      if (profile.deletedAt) return json({ error: 'no such profile' }, 404)
      return Response.json({ profile }, { headers: headersWith({ 'Set-Cookie': profileCookie(profile.id) }) })
    } catch {
      return json({ error: 'no such profile' }, 404)
    }
  })
}
