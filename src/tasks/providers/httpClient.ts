/**
 * Shared HTTP client contract, sanitization (delegating to `../remoteText`), pagination/ETag,
 * GraphQL error handling, URL/path safety, and entity normalization helpers for multi-tracker
 * `TaskProvider` adapters (GitLab, Gitea/Forgejo, Linear, Jira).
 */
import { capUtf8, cleanOneLine, cleanText } from '../remoteText'
import {
  MIRROR_BODY_MAX,
  ProviderError,
  type BrokerResponse,
  type RemoteCommentData,
  type RemoteItemData,
  type RemoteMilestone,
  type RepoCursor,
  type RepoLabel,
  type RepoPage,
} from './types'

export interface TrackerHttpRequest {
  accountId: string
  method: 'GET' | 'POST'
  path: string
  etag?: string
  body?: unknown
  headers?: Record<string, string>
}

export interface TrackerHttpClient {
  request(req: TrackerHttpRequest): Promise<BrokerResponse>
}

const HEX_COLOR_RE = /^[0-9a-f]{6}$/i
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export const DEFAULT_MAX_PAGES = 5
export const DEFAULT_PER_PAGE = 50

/** One-line untrusted remote text sanitization backed by `remoteText.ts` (C0/C1/bidi/ALM/lone surrogates). */
export function cleanRemoteString(raw: unknown, maxLen = 500): string {
  return cleanOneLine(String(raw ?? ''), maxLen)
}

/** Multi-line body sanitization and UTF-8 byte capping backed by `remoteText.ts`. */
export function capBody(raw: unknown, maxBytes = MIRROR_BODY_MAX): { body: string; truncated: boolean } {
  const rawStr = String(raw ?? '')
  const cleaned = cleanText(rawStr, rawStr.length)
  const capped = capUtf8(cleaned, maxBytes)
  return { body: capped, truncated: capped.length < cleaned.length }
}

export function mapHttpError(res: BrokerResponse): never {
  const status = res.status
  if (status === 401) throw new ProviderError('unauthorized', undefined, status)
  if (status === 403) throw new ProviderError('forbidden', undefined, status)
  if (status === 404 || status === 410) throw new ProviderError('not_found', undefined, status)
  if (status === 429) {
    const retryAfter = Number(res.headers['retry-after'])
    const retryAt = Number.isFinite(retryAfter) && retryAfter > 0 ? new Date(Date.now() + retryAfter * 1000) : undefined
    throw new ProviderError('rate_limited', retryAt, status)
  }
  if (status >= 500 || status === 0) throw new ProviderError('network', undefined, status)
  throw new ProviderError('corrupt', undefined, status)
}

/** Validates that `raw` is a syntactically valid `http:` or `https:` URL. */
export function safeHttpsUrl(raw: unknown): string {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return ''
    return u.toString().slice(0, 500)
  } catch {
    return ''
  }
}

export function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

export function numericId(raw: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.floor(raw))
  const s = String(raw ?? '')
  const m = /(\d+)$/.exec(s)
  return m ? Number(m[1]) : 0
}

/** Encodes `owner/repo` path segments safely for REST URL interpolation (strictly 2 non-empty segments). */
export function encodeOwnerRepo(repo: string): string {
  const parts = String(repo ?? '').split('/')
  if (parts.length !== 2 || parts.some((p) => !p || p === '.' || p === '..')) {
    throw new ProviderError('corrupt')
  }
  return parts.map((p) => encodeURIComponent(p)).join('/')
}

/** Normalizes remote labels with strict 6-digit hex color validation (falling back to `888888`). */
export function normalizeLabels(rawList: unknown): RepoLabel[] {
  if (!Array.isArray(rawList)) return []
  return (rawList as { name?: unknown; color?: unknown }[])
    .map((l) => {
      const hex = String(l?.color ?? '').trim().replace(/^#/, '').toLowerCase()
      return {
        name: cleanRemoteString(l?.name, 64),
        color: HEX_COLOR_RE.test(hex) ? hex : '888888',
      }
    })
    .filter((l) => Boolean(l.name))
}

/** Normalizes a remote milestone / cycle record. */
export function normalizeMilestone(raw: {
  number: unknown
  title: unknown
  description?: unknown
  dueOn?: unknown
  closed?: boolean
}): RemoteMilestone | null {
  const num = numericId(raw.number)
  const title = cleanRemoteString(raw.title, 120)
  if (!num || !title) return null
  const dueSlice = typeof raw.dueOn === 'string' && raw.dueOn.length >= 10 ? raw.dueOn.slice(0, 10) : null
  return {
    number: num,
    title,
    description: raw.description ? cleanRemoteString(raw.description, 2000) : null,
    dueOn: dueSlice && ISO_DATE_RE.test(dueSlice) ? dueSlice : null,
    state: raw.closed ? 'closed' : 'open',
    counts: null,
  }
}

/** Normalizes a remote issue comment / note record. */
export function normalizeComment(raw: {
  remoteId: unknown
  repo: string
  issueNumber: number
  author: unknown
  body: unknown
  createdAt: unknown
  updatedAt: unknown
}): RemoteCommentData {
  const { body, truncated } = capBody(raw.body)
  return {
    remoteId: String(raw.remoteId ?? ''),
    repo: raw.repo,
    issueNumber: raw.issueNumber,
    author: cleanRemoteString(raw.author, 64),
    bodyMarkdown: body,
    bodyTruncated: truncated,
    createdAt: cleanRemoteString(raw.createdAt, 40) || new Date(0).toISOString(),
    updatedAt: cleanRemoteString(raw.updatedAt, 40) || new Date(0).toISOString(),
  }
}

function headerEtag(headers: Record<string, string> | undefined): string | undefined {
  if (!headers) return undefined
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === 'etag' && v && v.trim()) return v.trim()
  }
  return undefined
}

/**
 * Shared paginated `changes()` fetcher for REST issue trackers.
 * Sends page-1 `If-None-Match`, handles `304`, and **persists the response `ETag`** into `cursor`.
 */
export async function fetchPagedChanges<Raw>(
  client: TrackerHttpClient,
  opts: {
    accountId: string
    cursor: RepoCursor
    maxPages?: number
    perPage?: number
    buildPath: (page: number, perPage: number) => string
    toItem: (raw: Raw) => RemoteItemData | null
    rawNumber: (raw: Raw) => unknown
  },
): Promise<RepoPage> {
  const maxPages = opts.maxPages ?? DEFAULT_MAX_PAGES
  const perPage = opts.perPage ?? DEFAULT_PER_PAGE
  const items: RemoteItemData[] = []
  const unreadable: number[] = []
  const prevSince = opts.cursor.since ?? ''
  let maxUpdated = prevSince
  let nextEtag: string | undefined
  let more = false

  for (let page = 1; page <= maxPages; page++) {
    const res = await client.request({
      accountId: opts.accountId,
      method: 'GET',
      path: opts.buildPath(page, perPage),
      etag: page === 1 ? opts.cursor.etag : undefined,
    })
    if (res.status === 304 && page === 1) {
      return { notModified: true, items: [], cursor: opts.cursor, more: false }
    }
    if (res.status < 200 || res.status >= 300) mapHttpError(res)
    if (page === 1) {
      nextEtag = headerEtag(res.headers)
    }
    if (!Array.isArray(res.json)) break

    for (const raw of res.json as Raw[]) {
      const item = opts.toItem(raw)
      if (!item) {
        unreadable.push(numericId(opts.rawNumber(raw)))
        continue
      }
      items.push(item)
      if (item.remoteUpdatedAt > maxUpdated) maxUpdated = item.remoteUpdatedAt
    }

    if (res.json.length < perPage) break
    if (page === maxPages) {
      more = true
      break
    }
  }

  const { etag: _prevEtag, ...restCursor } = opts.cursor
  const keepEtag = !more && maxUpdated === prevSince && Boolean(nextEtag)

  return {
    notModified: false,
    items,
    ...(unreadable.length ? { unreadable } : {}),
    cursor: {
      ...restCursor,
      ...(maxUpdated ? { since: maxUpdated } : {}),
      ...(keepEtag ? { etag: nextEtag } : {}),
      readAt: new Date().toISOString(),
    },
    more,
  }
}

/** Issues a GraphQL POST and throws `ProviderError('corrupt')` when HTTP 200 contains `errors`. */
export async function requestGraphQl(
  client: TrackerHttpClient,
  accountId: string,
  path: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await client.request({
    accountId,
    method: 'POST',
    path,
    body: { query, variables },
  })
  if (res.status < 200 || res.status >= 300) mapHttpError(res)
  const root = res.json as { data?: Record<string, unknown>; errors?: unknown[] } | null
  if (!root || typeof root !== 'object') return {}
  if (Array.isArray(root.errors) && root.errors.length > 0) {
    throw new ProviderError('corrupt', undefined, res.status)
  }
  return root.data ?? {}
}
