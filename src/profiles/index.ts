/**
 * Current profile (backlog B2). The profile id lives in an HttpOnly cookie, per machine. A missing
 * or stale cookie falls back to the first profile; with none at all, a "Default" profile is made
 * (first run). No passwords: profiles are not a security boundary.
 */
import type { Payload } from 'payload'

import type { Profile } from '../payload-types'

export const PROFILE_COOKIE = 'gg_profile'
export const FIRST_PROFILE_NAME = 'Default'
const ONE_YEAR = 60 * 60 * 24 * 365

export type { Profile }

async function payloadFor(payload?: Payload): Promise<Payload> {
  if (payload) return payload
  const [{ getPayload }, { default: config }] = await Promise.all([import('payload'), import('../payload.config')])
  return getPayload({ config: await config })
}

export function readProfileCookie(req: Pick<Request, 'headers'>): string | null {
  const header = req.headers.get('cookie') ?? ''
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === PROFILE_COOKIE) {
      const val = decodeURIComponent(v.join('='))
      return /^\d{1,15}$/.test(val) ? val : null
    }
  }
  return null
}

export function profileCookie(id: string | number): string {
  return `${PROFILE_COOKIE}=${id}; Path=/; Max-Age=${ONE_YEAR}; SameSite=Lax; HttpOnly`
}

/** Profiles that are not deleted (src/profiles/remove.ts). */
export const IN_USE = { deletedAt: { exists: false } }

/** The profiles in use. */
export async function listProfiles(payload: Payload): Promise<Profile[]> {
  return (await payload.find({ collection: 'profiles', where: IN_USE, limit: 0, pagination: false, sort: 'id', depth: 0 })).docs
}

/** The profile this request is for: the cookie's, else the first, else a new "Default". */
export async function getCurrentProfile(req: Pick<Request, 'headers'>, payload?: Payload): Promise<Profile> {
  const p = await payloadFor(payload)
  const wanted = readProfileCookie(req)
  if (wanted) {
    try {
      const profile = await p.findByID({ collection: 'profiles', id: wanted, depth: 0 })
      if (!profile.deletedAt) return profile
    } catch {
      // a stale cookie: fall through to the first profile
    }
  }
  const first = (await p.find({ collection: 'profiles', where: IN_USE, limit: 1, sort: 'id', depth: 0 })).docs[0]
  if (first) return first
  return ensureFirstProfile(p)
}

const G = globalThis as unknown as { __ggFirstProfile?: Promise<Profile> }

/** Creates "Default" once, even when several requests arrive together on first run. */
function ensureFirstProfile(p: Payload): Promise<Profile> {
  G.__ggFirstProfile ??= (async () => {
    try {
      const again = (await p.find({ collection: 'profiles', where: IN_USE, limit: 1, sort: 'id', depth: 0 })).docs[0]
      return again ?? (await p.create({ collection: 'profiles', data: { name: FIRST_PROFILE_NAME } }))
    } finally {
      G.__ggFirstProfile = undefined
    }
  })()
  return G.__ggFirstProfile
}
