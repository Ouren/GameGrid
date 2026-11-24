/**
 * Cloud-ready git host interface and the token boundary. Tokens live only in the Electron main
 * process (safeStorage); the server reaches them through TokenStore, which the lead backs with
 * IPC. Nothing here writes a token to SQLite, a log or a file.
 */

export interface StoredTokens {
  accessToken: string
  /** Present only when the GitHub App has token expiry turned on. */
  refreshToken?: string
  /** ISO time the access token stops working, if it expires. */
  expiresAt?: string
}

/** What the server needs from the Electron main process. Single signed-in account in v1. */
export interface TokenStore {
  get(): Promise<StoredTokens | null>
  set(tokens: StoredTokens): Promise<void>
  clear(): Promise<void>
}

/** Test double. Never use outside tests. */
export class MemoryTokenStore implements TokenStore {
  private value: StoredTokens | null
  constructor(initial: StoredTokens | null = null) {
    this.value = initial
  }
  async get() {
    return this.value
  }
  async set(tokens: StoredTokens) {
    this.value = tokens
  }
  async clear() {
    this.value = null
  }
}

export type GitHubErrorKind =
  | 'not_configured' // no client id in settings
  | 'unauthorized' // 401, or no token: needs sign-in
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'
  | 'network'
  | 'corrupt' // a payload that doesn't match the expected shape
  | 'device_expired'
  | 'device_denied'

export class GitHubError extends Error {
  constructor(
    readonly kind: GitHubErrorKind,
    /** For rate_limited: when requests may resume. */
    readonly retryAt?: Date,
  ) {
    super(kind)
    this.name = 'GitHubError'
  }
}

/** A commit as the host API reports it. No email addresses. */
export interface RemoteCommit {
  oid: string
  message: string
  authorName: string
  authoredAt: string
  parents: string[]
}

export interface DeviceFlow {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresAt: Date
  intervalSec: number
}

export type DevicePollResult = { status: 'pending'; intervalSec: number } | { status: 'authorized' }

export interface CommitPage {
  /** True when the server answered 304 for our ETag: nothing new, nothing counted against the limit. */
  notModified: boolean
  commits: RemoteCommit[]
  etag?: string
  /** More pages exist beyond what was fetched (the page cap was hit). */
  more: boolean
  /** From X-RateLimit-Remaining / X-RateLimit-Reset on the last response; the poller waits when remaining is 0. */
  rateRemaining?: number
  rateResetAt?: Date
}

/** Implemented by githubAdapter now; GitLab and Gitea later (out of v1). */
export interface GitHostAdapter {
  readonly id: 'github'
  isConfigured(): Promise<boolean>
  startDeviceFlow(): Promise<DeviceFlow>
  /** One poll of the device flow. Throws device_expired / device_denied. */
  pollDeviceFlow(flow: DeviceFlow): Promise<DevicePollResult>
  /** Loops pollDeviceFlow until it finishes, expires, is denied or `signal` aborts. */
  completeDeviceFlow(flow: DeviceFlow, signal?: AbortSignal): Promise<void>
  signOut(): Promise<void>
  /** Newest-first commits of a repo's default branch, stopping at `untilOid` or the page cap. */
  listCommits(repo: string, opts?: { etag?: string; untilOid?: string; maxPages?: number }): Promise<CommitPage>
}
