/**
 * Reads the license notices for Settings > Credits from the app's own route. Any answer but a 200
 * with text means they are not available; the route's error body is never shown.
 */
export const NOTICES_URL = '/runtime/third-party-notices'

export async function loadNotices(get: typeof fetch, signal?: AbortSignal): Promise<string | null> {
  try {
    const res = await get(NOTICES_URL, { cache: 'no-store', signal })
    if (res.status !== 200) return null
    const text = await res.text()
    return text.trim() ? text : null
  } catch {
    return null
  }
}
