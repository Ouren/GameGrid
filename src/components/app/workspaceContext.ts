/**
 * Per-request React `cache()` helpers so RootLayout and SSR page components share a single
 * profile/project resolution per HTTP request instead of issuing redundant DB queries.
 */
import { cookies } from 'next/headers'
import type { Payload } from 'payload'
import { cache } from 'react'

import { DEFAULT_PREFS } from '@/prefs/constants'
import type { Prefs } from '@/prefs/schema'
import { PROFILE_COOKIE, getCurrentProfile, type Profile } from '@/profiles'

export interface RequestProfileContext {
  profile: Profile
  profileId: string
  prefs: Prefs
}

const getWantedProfileCookie = cache(async (): Promise<string | undefined> => {
  const jar = await cookies()
  return jar.get(PROFILE_COOKIE)?.value
})

/** Resolves the active profile and parsed preferences once per request. */
export const getRequestProfile = cache(async (payload: Payload): Promise<RequestProfileContext> => {
  const wanted = await getWantedProfileCookie()
  const headers = new Headers(wanted ? { cookie: `${PROFILE_COOKIE}=${encodeURIComponent(wanted)}` } : {})
  const profile = await getCurrentProfile({ headers }, payload)
  const rawPrefs = profile.preferences
  const isEmptyPrefs =
    rawPrefs == null ||
    (typeof rawPrefs === 'object' && !Array.isArray(rawPrefs) && Object.keys(rawPrefs as Record<string, unknown>).length === 0)
  return {
    profile,
    profileId: String(profile.id),
    prefs: isEmptyPrefs ? DEFAULT_PREFS : (await import('@/prefs/schema')).parsePrefs(rawPrefs),
  }
})

/** Resolves the current project `{ id, name }` once per request, reusing the cached profile prefs. */
export const getRequestProject = cache(async (payload: Payload): Promise<{ id: number; name: string }> => {
  try {
    const { prefs } = await getRequestProfile(payload)
    if (prefs.currentProject) {
      const found = await payload.findByID({ collection: 'projects', id: prefs.currentProject, depth: 0, select: { name: true } }).catch(() => null)
      if (found) return { id: Number(found.id), name: String(found.name ?? 'My project') }
    }
  } catch {
    // fall through to the first project
  }
  const first = (await payload.find({ collection: 'projects', limit: 1, sort: 'id', depth: 0, select: { name: true } })).docs[0]
  if (first) return { id: Number(first.id), name: String(first.name ?? 'My project') }
  const created = await payload.create({ collection: 'projects', data: { name: 'My project' }, depth: 0 })
  return { id: Number(created.id), name: String(created.name ?? 'My project') }
})

/** Whether any folder belongs to the project: without one, naming and audits have nothing to look at. */
export async function projectHasFolders(payload: Payload, projectId: number): Promise<boolean> {
  return (await payload.count({ collection: 'folder-sources', where: { project: { equals: projectId } } })).totalDocs > 0
}

/** Updates the current profile's `currentProject` preference without pulling heavy action helpers. */
export async function rememberProject(payload: Payload, projectId: number): Promise<boolean> {
  try {
    const wanted = await getWantedProfileCookie()
    const profile = await getCurrentProfile({ headers: new Headers(wanted ? { cookie: `${PROFILE_COOKIE}=${encodeURIComponent(wanted)}` } : {}) }, payload)
    const { parsePrefs } = await import('@/prefs/schema')
    const next = { ...parsePrefs(profile.preferences), currentProject: projectId }
    await payload.update({ collection: 'profiles', id: profile.id, data: { preferences: next as never }, depth: 0 })
    return true
  } catch {
    return false
  }
}
