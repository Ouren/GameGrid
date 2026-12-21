/**
 * Shared HTTP client contract and normalization helpers for multi-tracker `TaskProvider` adapters
 * (GitLab, Gitea/Forgejo, Linear, Jira). Keeps adapters pure, injectable, and free of direct network
 * globals so Electron main brokers or mock runners control transport and tokens.
 */
import { MIRROR_BODY_MAX, ProviderError, type BrokerResponse } from './types'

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

const CONTROL_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
const BIDI_CHARS_RE = /[\u202a-\u202e\u2066-\u2069\u200e\u200f]/g

export function cleanRemoteString(raw: unknown, maxLen = 500): string {
  const s = String(raw ?? '')
    .replace(CONTROL_CHARS_RE, ' ')
    .replace(BIDI_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > maxLen ? s.slice(0, maxLen) : s
}

export function capBody(raw: unknown, maxLen = MIRROR_BODY_MAX): { body: string; truncated: boolean } {
  const s = String(raw ?? '').replace(BIDI_CHARS_RE, '')
  if (s.length <= maxLen) return { body: s, truncated: false }
  return { body: s.slice(0, maxLen), truncated: true }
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

export function parseLinkNext(linkHeader: string | undefined): string | null {
  if (!linkHeader) return null
  for (const part of linkHeader.split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="next"/i.exec(part)
    if (m && m[1]) return m[1]
  }
  return null
}

export function safeHttpsUrl(raw: unknown): string {
  const s = String(raw ?? '').trim()
  return /^https?:\/\//i.test(s) ? s.slice(0, 500) : ''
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
