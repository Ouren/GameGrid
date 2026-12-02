/** The delete route's answers. Same-origin only: another page must not be able to delete a profile. */
import type { Payload } from 'payload'

import { assertSameOrigin } from '../runtime/http'
import { json } from '../runtime/jsonRoute'
import { profileCookie, type Profile } from '.'
import { removeProfile } from './remove'

export async function handleRemoveProfile(payload: Payload, rawId: string, req: Request, current: (req: Request, payload: Payload) => Promise<Profile>): Promise<Response> {
  const refused = assertSameOrigin(req)
  if (refused) return refused
  if (!/^\d{1,15}$/.test(rawId)) return json({ error: 'a profile id is required' }, 400)
  const before = await current(req, payload)
  const done = await removeProfile(payload, Number(rawId), Number(before.id))
  if (!done.ok) return done.why === 'last' ? json({ error: 'The last profile cannot be deleted.' }, 409) : json({ error: 'no such profile' }, 404)
  // The one in use may be the one deleted: the cookie follows.
  const profile = await current(req, payload)
  const res = json({ ok: true, profile: { id: profile.id, name: profile.name, color: profile.color } })
  res.headers.set('Set-Cookie', profileCookie(profile.id))
  return res
}
