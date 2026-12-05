/**
 * The browser's calls about local profiles: who is in use, the list, switching, making and renaming one. Shared by the
 * launch picker, the sidebar's name and Settings > Local Profiles.
 */
export interface ProfileRow {
  id: string | number
  name: string
}
export interface ProfilesState {
  current: ProfileRow | null
  profiles: ProfileRow[]
}

const json = { 'Content-Type': 'application/json' }

export async function loadProfiles(): Promise<ProfilesState | null> {
  try {
    const res = await fetch('/profiles/current', { cache: 'no-store' })
    if (!res.ok) return null
    const b = (await res.json()) as { profile?: ProfileRow | null; profiles?: ProfileRow[] } | null
    return { current: b?.profile ?? null, profiles: b?.profiles ?? [] }
  } catch {
    return null
  }
}

/** Flushes any debounced preference writes (panel widths, fly speed) to the CURRENT profile before switching or reloading. */
export async function flushPendingPrefs(): Promise<void> {
  if (typeof window === 'undefined') return
  const w = window as Window & { ggFlushPrefs?: () => Promise<void> }
  try {
    await w.ggFlushPrefs?.()
  } catch {
    // Switching profiles must still proceed even if a pending save failed.
  }
}

export async function switchProfile(id: string | number): Promise<boolean> {
  await flushPendingPrefs()
  const res = await fetch('/profiles/current', { method: 'POST', headers: json, body: JSON.stringify({ id }) }).catch(() => null)
  return !!res?.ok
}

export async function createProfile(name: string): Promise<ProfileRow | null> {
  const res = await fetch('/api/profiles', { method: 'POST', headers: json, body: JSON.stringify({ name }) }).catch(() => null)
  if (!res?.ok) return null
  const b = (await res.json()) as { doc?: ProfileRow }
  return b.doc ?? null
}

export async function renameProfile(id: string | number, name: string): Promise<boolean> {
  const res = await fetch(`/api/profiles/${encodeURIComponent(String(id))}`, { method: 'PATCH', headers: json, body: JSON.stringify({ name }) }).catch(() => null)
  return !!res?.ok
}

/** Deletes (marks) a profile through the same-origin route; the cookie follows when the one in use was deleted. */
export async function deleteProfile(id: string | number): Promise<{ ok: true } | { ok: false; error: string }> {
  const res = await fetch(`/profiles/${encodeURIComponent(String(id))}/delete`, { method: 'POST' }).catch(() => null)
  if (res?.ok) return { ok: true }
  const body = (await res?.json().catch(() => null)) as { error?: string } | null
  return { ok: false, error: typeof body?.error === 'string' && body.error.length < 200 ? body.error : 'Could not delete the profile.' }
}

const PICKED_KEY = 'gg.picked'

/** The launch picker has been answered for the rest of this launch. */
export function markPicked(): void {
  try {
    sessionStorage.setItem(PICKED_KEY, '1')
  } catch {
    /* private mode: the picker may show again on the next page load */
  }
}
export function alreadyPicked(): boolean {
  try {
    return sessionStorage.getItem(PICKED_KEY) === '1'
  } catch {
    return false
  }
}

const CHANGED = 'gg-profile-changed'
/** Tells the sidebar that the name of the profile in use may have changed. */
export function announceProfileChange(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGED))
}
export function onProfileChange(handler: () => void): () => void {
  window.addEventListener(CHANGED, handler)
  return () => window.removeEventListener(CHANGED, handler)
}
