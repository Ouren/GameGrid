/**
 * Saving preferences. The profile document on the server (`profiles.preferences`, File IO) is the
 * only source of truth: the layout reads it on the server before the first paint. There is no
 * browser-side cache, because the local server gets a new port (so a new origin) at every launch.
 * Client-side only. A failed save returns false; it never throws.
 */
import type { Prefs } from './constants'

/** PATCH replaces the whole preferences object, so always send the full document. */
export async function savePrefs(profileId: string, prefs: Prefs): Promise<boolean> {
  try {
    const res = await fetch(`/api/profiles/${encodeURIComponent(profileId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferences: prefs }),
      // Lets the request finish if the window closes right after a change.
      keepalive: true,
    })
    return res.ok
  } catch {
    return false
  }
}
