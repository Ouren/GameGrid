/**
 * Reads the license notices for Settings > Credits from the app's own route. Only a 200 with text
 * is shown; the route's error body never is. 'missing' (404): this copy has no notices file.
 */
export const NOTICES_URL = '/runtime/third-party-notices'

export type Notices = { kind: 'ok'; text: string } | { kind: 'missing' } | { kind: 'failed' }

export async function loadNotices(get: typeof fetch, signal?: AbortSignal): Promise<Notices> {
  try {
    const res = await get(NOTICES_URL, { cache: 'no-store', signal })
    if (res.status !== 200) return { kind: res.status === 404 ? 'missing' : 'failed' }
    const text = await res.text()
    return text.trim() ? { kind: 'ok', text } : { kind: 'failed' }
  } catch {
    return { kind: 'failed' }
  }
}
