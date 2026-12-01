/**
 * The HTTP exchange for GitHub writes and main's own reads before them, apart from the read
 * broker's (docs/integrations/github-two-way-sync.md §7.6 B7). It says which phase a request
 * reached:
 *  - 'not_sent': only a cause on the allowlist, all from before a connection existed;
 *  - 'unknown': any other failure once fetch has started;
 *  - 'response': headers arrived, so the status decides. A body that is too large, stalls or breaks
 *    is just missing (`text` undefined).
 * Redirects are never followed. Nothing here logs or returns the original error.
 */

export const API = 'https://api.github.com'

/** DNS failure, connection refused, connect timeout. Nothing else proves a request never left. */
const NOT_SENT_CAUSES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'])

export type Exchange = { phase: 'not_sent' } | { phase: 'unknown' } | { phase: 'response'; status: number; headers: Headers; text: string | undefined }

export interface ExchangeDeps {
  fetch: typeof fetch
  timeoutMs: number
  maxBytes: number
  /** E2E only: the loopback mock that stands in for GitHub (./githubMockBase.ts). */
  mockBase?: string
}

function provenNotSent(error: unknown): boolean {
  const e = error as { code?: unknown; cause?: { code?: unknown; errors?: unknown } } | undefined
  const cause = e?.cause
  if (!cause) return false
  // Several addresses tried at once come as one error holding each: all of them must be on the list.
  if (Array.isArray(cause.errors)) return cause.errors.length > 0 && cause.errors.every((x: { code?: unknown }) => NOT_SENT_CAUSES.has(String(x?.code)))
  return typeof cause.code === 'string' && NOT_SENT_CAUSES.has(cause.code)
}

async function readBody(res: Response, maxBytes: number, expired: Promise<never>): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), expired])
      if (done) return Buffer.concat(chunks).toString('utf8')
      size += value.byteLength
      if (size > maxBytes) throw new Error('too large')
      chunks.push(value)
    }
  } catch (e) {
    void reader.cancel().catch(() => undefined)
    throw e
  }
}

/** One request, with a deadline that covers the body. fetch is called before this first awaits. */
export async function exchange(deps: ExchangeDeps, url: string, init: RequestInit): Promise<Exchange> {
  // Every check was made on the real GitHub URL; only the wire address changes.
  const target = deps.mockBase ? url.replace(/^https:\/\/(?:api\.)?github\.com(?=\/)/, deps.mockBase) : url
  const abort = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  // Raced as well as signalled, so the deadline holds even if the transport ignores the signal.
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      abort.abort()
      reject(new Error('timeout'))
    }, deps.timeoutMs)
  })
  expired.catch(() => undefined)
  try {
    let res: Response
    try {
      res = await Promise.race([deps.fetch(target, { ...init, redirect: 'manual', signal: abort.signal }), expired])
    } catch (e) {
      return { phase: provenNotSent(e) ? 'not_sent' : 'unknown' }
    }
    let text: string | undefined
    try {
      text = await readBody(res, deps.maxBytes, expired)
    } catch {
      text = undefined
    }
    return { phase: 'response', status: res.status, headers: res.headers, text }
  } finally {
    clearTimeout(timer)
  }
}

export function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined
  try {
    // A short-lived git credential that GitHub puts in some repository replies.
    return JSON.parse(text, (key, value) => (key === 'temp_clone_token' ? undefined : (value as unknown)))
  } catch {
    return undefined
  }
}

/**
 * Fills a constant route template. The parsed URL's path must equal the template filled with the
 * encoded values (§7.6 A3), so no value can add, remove or collapse a segment.
 */
export function fillRoute(template: string, values: Record<string, string | number>): URL {
  const filled = template.replace(/\{(\w+)\}/g, (_m, name: string) => {
    const value = String(values[name] ?? '')
    if (value === '' || value === '.' || value === '..') throw new Error('refused path')
    return encodeURIComponent(value)
  })
  const url = new URL(API + filled)
  if (url.origin !== API || url.pathname !== filled || url.search || url.hash) throw new Error('refused path')
  return url
}
