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
  /** Lower-case, and only the names in RESPONSE_HEADERS. */
  headers: Record<string, string>
  /** null for 204, 3xx, 304 and any other non-2xx. */
  json: unknown
  /** For a 3xx on the API host: where it moved. The broker never follows it. */
  movedTo?: string
  /** Set on a 403 or 429 that is a rate limit. */
  limited?: 'primary' | 'secondary'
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
}
