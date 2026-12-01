/**
 * The provider framework (docs/contracts/tasks-t2.md §2-3), read mode. Providers turn a remote tool
 * into RemoteItemData and never touch Payload; the sync engine (src/tasks/sync) never talks HTTP.
 *
 * The broker types mirror the Github Czar's src/github/broker.ts (agreed 2026-11-26, contract §2).
 * They are kept here until that module lands (step S4), then re-exported from it.
 */

/** A signed-in account as main reports it. Never a token. */
export interface BrokerAccount {
  accountId: string
  kind: 'github-app'
  /** '' until GET /user has succeeded. */
  login: string
  label: string
  userId?: number
  state: 'signed-in' | 'needs-signin'
  expiresAt?: string
}

export interface BrokerRequest {
  accountId: string
  method: 'GET'
  /** Starts with '/', relative to https://api.github.com, query string allowed. */
  path: string
  etag?: string
}

export interface BrokerResponse {
  status: number
  /** Lower-case: etag, link, x-ratelimit-limit, -remaining, -reset, -resource, retry-after. */
  headers: Record<string, string>
  /** null for 204, 3xx, 304 and any non-2xx. */
  json: unknown | null
  /** For a 3xx: the API path it points to. Never followed. */
  movedTo?: string
  limited?: 'primary' | 'secondary'
}

/** What the sync engine needs from main (contract §2). */
export interface GithubBrokerLike {
  accounts(): Promise<BrokerAccount[]>
  request(r: BrokerRequest): Promise<BrokerResponse>
}

/** The broker's error kinds, plus the provider's own. */
export type ProviderErrorKind =
  | 'unauthorized'
  | 'not_configured'
  | 'network'
  | 'corrupt'
  | 'refused'
  | 'too_large'
  | 'store_unavailable'
  | 'forbidden'
  | 'not_found'
  | 'rate_limited'

export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    /** For rate_limited: when calls may resume. */
    readonly retryAt?: Date,
  ) {
    super(kind)
    this.name = 'ProviderError'
  }
}

/** One issue or PR as the mirror (`remote-items`) stores it. Text fields are UNTRUSTED. */
export interface RemoteItemData {
  remoteId: string
  /** 'owner/name', as the remote spells it. */
  repo: string
  number: number
  kind: 'issue' | 'pull'
  state: 'open' | 'closed'
  stateReason: string | null
  title: string
  bodyMarkdown: string
  /** The body was longer than GitHub's 65,536 characters and is stored cut: never edited from GameGrid (two-way design §2.4). */
  bodyTruncated?: boolean
  labels: string[]
  assignees: string[]
  milestone: string | null
  url: string
  remoteUpdatedAt: string
}

/** Per-repo position in the change feed. Opaque to the engine. */
export interface RepoCursor {
  etag?: string
  since?: string
  /** The last error kind for this repo alone (one failing repo never stops the others). */
  error?: string
  errorAt?: string
  /** Issues of this repo that could not be read or stored, each by itself; the rest carried on. */
  itemErrors?: ItemError[]
}

export interface ItemError {
  /** The issue number; 0 when even that could not be read. */
  number: number
  error: string
  at: string
}

export interface RepoPage {
  notModified: boolean
  items: RemoteItemData[]
  /** Issue numbers (0: unknown) the page held in a shape that could not be read. */
  unreadable?: number[]
  cursor: RepoCursor
  /** The page cap was hit: the next pass carries on from `cursor`. */
  more: boolean
}

/**
 * An issue's fields exactly as GitHub returned them: not cleaned or cut (a null body is ''). Only
 * for a write's `expected`, which main compares with its own raw read (design §4). Never
 * stored and never shown.
 */
export interface RawIssueFields {
  title: string
  body: string
  state: 'open' | 'closed'
  stateReason: string | null
  labels: string[]
  assignees: string[]
}

export type GetResult = { item: RemoteItemData; raw?: RawIssueFields } | { missing: true; reason: 'not_found' | 'gone' | 'moved' }

export interface RemoteRepo {
  fullName: string
  repoId: number
}

/** movedToId: GitHub's redirect for a renamed repo names its id (/repositories/{id}), not its new name. */
export type RepoResolution = { repo: RemoteRepo } | { movedTo: string } | { movedToId: number } | { missing: true }

/** A read-mode task provider (contract §3). Writes arrive in T3. */
export interface TaskProvider {
  readonly id: 'github'
  /** Everything in one repo changed since `cursor`, oldest first, in pages. */
  changes(accountId: string, repo: string, cursor: RepoCursor): Promise<RepoPage>
  /** One item, for link and the daily reconcile. */
  get(accountId: string, repo: string, number: number): Promise<GetResult>
  /** The repos the account's installations can reach, for the repo picker. */
  listRepos(accountId: string): Promise<RemoteRepo[]>
  /** A repo by name: detects renames (a 301/307 points elsewhere). */
  resolveRepo(accountId: string, fullName: string): Promise<RepoResolution>
  /** Issue writes (design revision 7, §2): who can see the repo, and whether the signed-in person can push. */
  repoInfo?(accountId: string, fullName: string): Promise<{ visibility: 'public' | 'internal' | 'private'; push: boolean } | null>
  /** The people GitHub lets be assigned in a repo (§1, T3c): logins only, at most `max`. */
  assignees?(accountId: string, fullName: string, max: number): Promise<{ logins: string[]; capped: boolean }>
  /** Whether the GitHub App may write issues (Issues: read and write) in any installation; null when it can't be read. */
  appCanWriteIssues?(accountId: string): Promise<boolean | null>
}
