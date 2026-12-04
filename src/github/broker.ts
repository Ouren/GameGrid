/**
 * The only way the server reaches GitHub. The implementation lives in the Electron main process
 * (src/desktop/githubBroker.ts), which holds the tokens; the server talks to it over IPC
 * (src/desktop/ipcBroker.ts). Nothing in these shapes ever carries a token.
 */
import type { GitHubErrorKind } from './types'

export const DEFAULT_ACCOUNT_ID = 'github-app:default'

export interface GitHubAccount {
  accountId: string
  kind: 'github-app'
  /** '' until GET /user has succeeded. */
  login: string
  label: string
  state: 'signed-in' | 'needs-signin'
  /** GitHub's numeric user id. If it changes under one accountId, a different person signed in. */
  userId?: number
  /** When the current access token stops working. The broker renews it by itself. */
  expiresAt?: string
}

export interface BrokerRequest {
  accountId: string
  /** Read-only until two-way issue sync (T3). */
  method: 'GET'
  /** Starts with "/", relative to the API host; a query string is allowed. */
  path: string
  etag?: string
}

export interface BrokerResponse {
  status: number
  /** Lower-case, and only the names in RESPONSE_HEADERS; plus ACCEPTED_PERMISSIONS_HEADER on a 403 of the two Issue Field routes. */
  headers: Record<string, string>
  /** null for 204, 3xx, 304 and any other non-2xx. */
  json: unknown
  /** For a 3xx on the API host: where it moved. The broker never follows it. */
  movedTo?: string
  /** Set on a 403 or 429 that is a rate limit. */
  limited?: 'primary' | 'secondary'
}

/**
 * On a 403 from one of the two Issue Field routes, GitHub names the permissions the endpoint needs for an
 * App token in this header. It rides in `headers` beside the status, cleaned by cleanAcceptedPermissions,
 * and only for those two routes (src/desktop/githubBroker.ts). Never in RESPONSE_HEADERS: other routes don't get it.
 */
export const ACCEPTED_PERMISSIONS_HEADER = 'x-accepted-github-permissions'

/** At most this many names are kept, each at most this long. */
const MAX_PERMISSIONS = 10
const MAX_PERMISSION_NAME = 64

/**
 * The header as one short plain string: "name=level" or "name" entries, split at ";" or ",", each lower-case
 * letters, digits and underscores (a level is read, write or admin), joined by "; ". Anything else in the header
 * is dropped, so no GitHub text can ride along. undefined: nothing left.
 */
export function cleanAcceptedPermissions(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const kept: string[] = []
  for (const part of value.slice(0, 2048).split(/[;,]/)) {
    const entry = part.trim().toLowerCase()
    const m = /^([a-z][a-z0-9_]*)(?:=(read|write|admin))?$/.exec(entry)
    if (m && m[1]!.length <= MAX_PERMISSION_NAME && !kept.includes(entry)) kept.push(entry)
    if (kept.length >= MAX_PERMISSIONS) break
  }
  return kept.length ? kept.join('; ') : undefined
}

export const RESPONSE_HEADERS = [
  'etag',
  'link',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'x-ratelimit-resource',
  'x-ratelimit-used',
  'retry-after',
] as const

/** What the user needs to finish a sign-in. The device code stays in the main process. */
export interface SignInStart {
  userCode: string
  verificationUri: string
  expiresAt: string
  intervalSec: number
}

export type SignInPoll =
  | { status: 'pending'; intervalSec: number }
  | { status: 'authorized' }
  | { status: 'expired' | 'denied' | 'none' }
  | { status: 'error'; error: GitHubErrorKind }

export interface GitHubBroker {
  /** A client id is set. */
  isConfigured(): Promise<boolean>
  accounts(): Promise<GitHubAccount[]>
  startSignIn(accountId: string): Promise<SignInStart>
  pollSignIn(accountId: string): Promise<SignInPoll>
  /** Ends a sign-in that is waiting for its code. The saved account is left as it is. */
  cancelSignIn(accountId: string): Promise<void>
  signOut(accountId: string): Promise<void>
  /**
   * HTTP statuses are returned, except 401: the broker has already tried a refresh, so it throws
   * GitHubError('unauthorized'). Also throws not_configured, network, corrupt, refused,
   * too_large and store_unavailable.
   */
  request(request: BrokerRequest): Promise<BrokerResponse>
  /**
   * One person's avatar image, untrusted bytes, from the address GitHub gave in `avatar_url` (only GitHub's
   * avatar host: src/github/avatarUrl.ts). No token is sent; null while signed out, offline or on any refusal.
   */
  avatar?(accountId: string, avatarUrl: string): Promise<Uint8Array | null>
}
