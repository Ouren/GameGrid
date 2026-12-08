import { getAppPayload } from '@/lib/getAppPayload'
import { getCurrentProfile, listProfiles, profileCookie, readProfileCookie } from '@/profiles'
import { assertSameOrigin } from '@/runtime/http'

export const dynamic = 'force-dynamic'

const headers = (extra: Record<string, string> = {}) => ({ 'Cache-Control': 'no-store', ...extra })

/** GET /profiles/current -> { profile, profiles: [{ id, name, color }] }. Pins the cookie only when missing or stale. */
export async function GET(req: Request) {
  const payload = await getAppPayload()
  const profile = await getCurrentProfile(req, payload)
  const profiles = (await listProfiles(payload)).map((p) => ({ id: p.id, name: p.name, color: p.color }))
  const extra: Record<string, string> = readProfileCookie(req) === String(profile.id) ? {} : { 'Set-Cookie': profileCookie(profile.id) }
  return Response.json({ profile, profiles }, { headers: headers(extra) })
}

/** POST /profiles/current { id } switches the current profile for this machine. */
export async function POST(req: Request) {
  // Another web page must not be able to switch the profile: same-origin requests only.
  const refused = assertSameOrigin(req)
  if (refused) return refused
  let id: unknown
  try {
    id = ((await req.json()) as { id?: unknown }).id
  } catch {
    return Response.json({ error: 'expected JSON like { "id": 1 }' }, { status: 400, headers: headers() })
  }
  if ((typeof id !== 'number' && typeof id !== 'string') || !/^\d{1,15}$/.test(String(id))) {
    return Response.json({ error: 'a profile id is required' }, { status: 400, headers: headers() })
  }
  const payload = await getAppPayload()
  try {
    const profile = await payload.findByID({ collection: 'profiles', id: String(id), depth: 0 })
    if (profile.deletedAt) throw new Error('deleted')
    return Response.json({ profile }, { headers: headers({ 'Set-Cookie': profileCookie(profile.id) }) })
  } catch {
    return Response.json({ error: 'no such profile' }, { status: 404, headers: headers() })
  }
}
