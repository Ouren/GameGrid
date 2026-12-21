/**
 * Single request-scoped workspace context seam (`React.cache()`-deduplicated).
 * Shared by `RootLayout`, SSR pages, server actions, Team Ledger, and runtime routes so every HTTP
 * request resolves the active profile, preferences, project, and folder presence once.
 */
import { cookies } from 'next/headers'
import type { Payload } from 'payload'
import { cache } from 'react'

import { DEFAULT_PREFS, mergeInitialPrefs, type Prefs } from '@/prefs/constants'
import { PROFILE_COOKIE, getCurrentProfile, type Profile } from '@/profiles'

export interface RequestProfileContext {
  profile: Profile
  profileId: string
  prefs: Prefs
}

const getWantedProfileCookie = cache(async (): Promise<string | undefined> => {
  try {
    const jar = await cookies()
    return jar.get(PROFILE_COOKIE)?.value
  } catch {
    // Called outside a Next.js request context (e.g. integration tests or scripts).
    return undefined
  }
})

function hasNonEmptyArray(v: unknown): boolean {
  return Array.isArray(v) && v.length > 0
}

function needsZodParse(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const r = raw as Record<string, unknown>
  if (hasNonEmptyArray(r.highlights)) return true
  if (r.naming && typeof r.naming === 'object' && !Array.isArray(r.naming)) {
    if (hasNonEmptyArray((r.naming as Record<string, unknown>).presets)) return true
  }
  if (r.fileBrowser && typeof r.fileBrowser === 'object' && !Array.isArray(r.fileBrowser)) {
    if (hasNonEmptyArray((r.fileBrowser as Record<string, unknown>).savedViews)) return true
  }
  return false
}

async function resolvePrefs(rawPrefs: unknown): Promise<Prefs> {
  if (
    rawPrefs == null ||
    (typeof rawPrefs === 'object' && !Array.isArray(rawPrefs) && Object.keys(rawPrefs as Record<string, unknown>).length === 0)
  ) {
    return DEFAULT_PREFS
  }
  if (needsZodParse(rawPrefs)) {
    return (await import('@/prefs/schema')).parsePrefs(rawPrefs)
  }
  return mergeInitialPrefs(rawPrefs)
}

/** Resolves the active profile and parsed preferences once per request. */
export const getRequestProfile = cache(async (payload: Payload): Promise<RequestProfileContext> => {
  const wanted = await getWantedProfileCookie()
  const headers = new Headers(wanted ? { cookie: `${PROFILE_COOKIE}=${encodeURIComponent(wanted)}` } : {})
  const profile = await getCurrentProfile({ headers }, payload)
  return {
    profile,
    profileId: String(profile.id),
    prefs: await resolvePrefs(profile.preferences),
  }
})

/** The current profile's numeric id from the cached request profile, or null if unavailable. */
export async function getRequestProfileId(payload: Payload): Promise<number | null> {
  try {
    const { profile } = await getRequestProfile(payload)
    const id = Number(profile.id)
    return Number.isFinite(id) ? id : null
  } catch {
    return null
  }
}

/** The current profile's preferences from the cached request profile (defaults on error). */
export async function getRequestPrefs(payload: Payload): Promise<Prefs> {
  try {
    return (await getRequestProfile(payload)).prefs
  } catch {
    return DEFAULT_PREFS
  }
}

/** Resolves the current project `{ id, name }` once per request, reusing the cached profile prefs. */
export const getRequestProject = cache(async (payload: Payload): Promise<{ id: number; name: string }> => {
  try {
    const { prefs } = await getRequestProfile(payload)
    if (prefs.currentProject) {
      const found = await payload
        .findByID({ collection: 'projects', id: prefs.currentProject, depth: 0, select: { name: true } })
        .catch(() => null)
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

/** Convenience wrapper returning just the request-cached current project id. */
export async function getRequestProjectId(payload: Payload): Promise<number> {
  return (await getRequestProject(payload)).id
}

/** Whether any folder belongs to the project: cached per request so layout/pages share one count. */
export const projectHasFolders = cache(async (payload: Payload, projectId: number): Promise<boolean> => {
  return (await payload.count({ collection: 'folder-sources', where: { project: { equals: projectId } } })).totalDocs > 0
})

/** Updates the current profile's `currentProject` preference without pulling heavy action helpers. */
export async function rememberProject(payload: Payload, projectId: number): Promise<boolean> {
  try {
    const wanted = await getWantedProfileCookie()
    const profile = await getCurrentProfile({ headers: new Headers(wanted ? { cookie: `${PROFILE_COOKIE}=${encodeURIComponent(wanted)}` } : {}) }, payload)
    const next = { ...(await resolvePrefs(profile.preferences)), currentProject: projectId }
    await payload.update({ collection: 'profiles', id: profile.id, data: { preferences: next as never }, depth: 0 })
    return true
  } catch {
    return false
  }
}
