/**
 * Cloud-ready git host interface. GitHub tokens never reach the server: they live in the Electron
 * main process, and the server calls GitHub through GitHubBroker (./broker.ts).
 */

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
  | 'moved' // a renamed or transferred repository (a 3xx, never followed)
  | 'refused' // the broker doesn't allow that request
  | 'too_large'
  | 'store_unavailable' // the OS can't encrypt, or the token file can't be read or written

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
  /** Newest-first commits of a repo's default branch, stopping at `untilOid` or the page cap. */
  listCommits(repo: string, opts?: { etag?: string; untilOid?: string; maxPages?: number }): Promise<CommitPage>
}
