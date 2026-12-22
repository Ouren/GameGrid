/**
 * The provider framework (docs/contracts/tasks-t2.md §2-3), read mode. Providers turn a remote tool
 * into RemoteItemData and never touch Payload; the sync engine (src/tasks/sync) never talks HTTP.
 *
 * The broker types mirror the Github Czar's src/github/broker.ts (agreed 2026-11-26, contract §2).
 * They are kept here until that module lands (step S4), then re-exported from it.
 */
import type { HeldWhy, HybridField } from '../sync/screenTypes'
import { MIRROR_BODY_MAX, type TrackerDescriptor, type TrackerKind } from './tracker'

export { MIRROR_BODY_MAX }
export type { RemoteRef, TrackerCapabilities, TrackerDescriptor, TrackerKind } from './tracker'

/** A signed-in account as main reports it. Never a token. */
export interface BrokerAccount {
  accountId: string
  kind: string
  /** '' until the account identity read has succeeded. */
  login: string
  label: string
  userId?: number | string
  /** Base URL for self-hosted services (GitLab, Forgejo, Gitea, etc.). */
  instanceUrl?: string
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
  /** An avatar image from the tracker's avatar host, with no token (src/desktop/githubAvatar.ts). */
  avatar?(accountId: string, avatarUrl: string): Promise<Uint8Array | null>
}

/**
 * A person as the tracker shows them, for the Assignees column: the login, a display name when the tracker
 * gives one, and the address of their avatar on the tracker's own avatar host. Never an email.
 */
export interface TrackerPerson {
  login: string
  name?: string
  avatarUrl?: string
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
    /** The HTTP status, where the tracker answered and the reader keeps it. */
    readonly status?: number,
    /** The permission names the tracker said the read needs (names only, cleaned by the broker). */
    readonly needs?: string,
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
  /** The built-in status's name and category: null when the item has none, left out when this read didn't say. */
  statusName?: string | null
  statusCategory?: string | null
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
  /** Optional in-flight pagination cursor for multi-pass descending feeds (cleared when `!more`). */
  pageCursor?: string
  /** Highest `remoteUpdatedAt` seen while a multi-pass `pageCursor` sweep is in progress. */
  pendingSince?: string
  commentsEtag?: string
  commentsSince?: string
  /** The last error kind for this repo alone (one failing repo never stops the others). */
  error?: string
  errorAt?: string
  /** The engine's own: when this repo was last read without an error (a page, or "nothing changed"). */
  readAt?: string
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
/** One of the tracker's milestones. Text fields are UNTRUSTED (cleaned and capped). */
export interface RemoteMilestone {
  number: number
  title: string
  description: string | null
  /** A calendar day, YYYY-MM-DD. */
  dueOn: string | null
  state: 'open' | 'closed'
  counts: { open: number; closed: number } | null
}

/** An Issue Field the tracker defines (GitHub Issue Fields, on the repository's owner). */
export interface IssueFieldDef {
  id: number
  name: string
  type: 'text' | 'date' | 'single_select' | 'multi_select' | 'number'
  /** Option names of a select field, in the tracker's order. */
  options: string[]
}

/** One Issue Field's value on an issue: text, a number, a date (YYYY-MM-DD) or an option name. */
export interface IssueFieldValue {
  name: string
  type: IssueFieldDef['type']
  value: string | number | null
}

export interface RawIssueFields {
  title: string
  body: string
  state: 'open' | 'closed'
  stateReason: string | null
  labels: string[]
  assignees: string[]
  /** The milestone's title, or null. */
  milestone?: string | null
  /** The built-in status's name, or null; left out when the read didn't say. */
  status?: string | null
  /** Issue Field values by field id, as read with the issue (when read). */
  fields?: Record<string, string | number | null>
}

export type GetResult = { item: RemoteItemData; raw?: RawIssueFields } | { missing: true; reason: 'not_found' | 'gone' | 'moved' }

/** One remote issue comment as the provider reads it. Text fields are UNTRUSTED. */
export interface RemoteCommentData {
  /** Tracker's comment id (stringified numeric id for GitHub). */
  remoteId: string
  /** Container (repo) the comment belongs to. */
  repo: string
  /** Issue number the comment belongs to. */
  issueNumber: number
  /** Cleaned login of the comment author (or '' for deleted/ghost accounts). */
  author: string
  /** Raw Markdown body (capped at MIRROR_BODY_MAX). */
  bodyMarkdown: string
  /** True when the remote body exceeded MIRROR_BODY_MAX and was stored cut. */
  bodyTruncated: boolean
  /** Raw uncleaned body as returned by the tracker (for pre-write expected checks). */
  rawBody?: string
  createdAt: string
  updatedAt: string
  /** True when the comment belongs to a pull request (excluded from issue comments sync). */
  isPullRequest?: boolean
}

export interface CommentsPage {
  notModified: boolean
  comments: RemoteCommentData[]
  cursor: { etag?: string; since?: string }
  more: boolean
}

export type CommentGetResult =
  | { comment: RemoteCommentData }
  | { missing: true; reason: 'not_found' | 'gone' }

/** One read-only issue history event from the tracker (capped at newest 200 per issue). */
export interface RemoteIssueEvent {
  id: string
  event: string
  actor: string | null
  at: string
  detail: string | null
}

export interface IssueEventsResult {
  notModified: boolean
  events: RemoteIssueEvent[]
  etag?: string
}

export type CommentOutcome =
  | { kind: 'saved'; commentId: string; body?: string; author?: string; createdAt?: string; updatedAt?: string; deleted?: boolean }
  | { kind: 'conflict'; currentBody: string }
  | { kind: 'not_sent'; reason: TrackerNotSentReason; retryAt?: string }
  | { kind: 'unknown'; currentBody?: string }

export interface MilestoneCreateInput {
  title: string
  description?: string | null
  dueOn?: string | null
  state?: 'open' | 'closed'
}

export interface MilestoneUpdateInput {
  number: number
  title?: string
  description?: string | null
  dueOn?: string | null
  state?: 'open' | 'closed'
}

export interface MilestoneExpected {
  title?: string
  description?: string | null
  dueOn?: string | null
  state?: 'open' | 'closed'
}

export type MilestoneOutcome =
  | {
      kind: 'saved'
      number: number
      title?: string
      description?: string | null
      dueOn?: string | null
      state?: 'open' | 'closed'
      deleted?: boolean
    }
  | { kind: 'conflict'; current: MilestoneExpected }
  | { kind: 'not_sent'; reason: TrackerNotSentReason; retryAt?: string }
  | { kind: 'unknown'; current?: MilestoneExpected }

export interface RemoteRepo {
  fullName: string
  repoId: number
}

/** movedToId: GitHub's redirect for a renamed repo names its id (/repositories/{id}), not its new name. */
export type RepoResolution = { repo: RemoteRepo } | { movedTo: string } | { movedToId: number } | { missing: true }

// ---- writes: tracker-neutral (docs/integrations/adding-a-tracker.md) -------------------------------------

/** What a write targets: the account, the container (a repo) and, for an update, the item. */
export interface WriteTarget {
  accountId: string
  repo: string
  repoId: number
  number?: number
}

/** Why a write was not sent: one closed list, the same for every tracker. */
export const TRACKER_NOT_SENT = [
  'offline',
  'signed-out',
  'stopped',
  'no-grant',
  'no-permission',
  'not-found',
  'moved',
  'locked',
  'label-gone',
  'invalid',
  'nothing',
  'cancelled',
  'expired',
  'busy',
  'no-input',
  'cooling-down',
  'rate-limited',
  // GameGrid's own refusal, never main's: the tracker's description is longer than the mirror keeps whole.
  'too-long',
  // GameGrid's own too: main could not be asked which repositories it may write to.
  'grant-unknown',
] as const
export type TrackerNotSentReason = (typeof TRACKER_NOT_SENT)[number]

/**
 * A write's outcome. `current` is the tracker's value in the edit's own terms: text for a title or
 * description, { state, stateReason } for a state, present or not for one label or assignee. `before`
 * is the tracker's replaced value as it gave it, kept opaque for the change log.
 */
/**
 * Every unsent change of one linked item, sent together in one confirmation (the hybrid task's Send,
 * docs/integrations/github-hybrid-tasks.md). Sets go as adds and removes; a milestone is one the
 * tracker already has (`id`), or none.
 */
export interface TrackerChanges {
  title?: string
  body?: import('../../model/noteBody').NoteDoc | null
  state?: { value: 'open' | 'closed'; reason?: 'completed' | 'not_planned' }
  milestone?: { title: string; id: number } | null
  /** The step of open work, as the tracker's built-in status names it. */
  step?: import('../sync/hybrid').StepName
  labelsAdd: string[]
  labelsRemove: string[]
  assigneesAdd: string[]
  assigneesRemove: string[]
  /** Custom field values (GitHub Issue Fields): an option name, a date, text or a number; null clears it. */
  fields?: { fieldId: number; value: string | number | null }[]
}

export type TrackerOutcome =
  | { kind: 'saved'; before: unknown; number?: number; stepUnsent?: boolean; /** A create's custom field values didn't land (or couldn't be read back). */ fieldsUnsent?: boolean }
  | { kind: 'conflict'; current: unknown }
  | { kind: 'not_sent'; reason: TrackerNotSentReason; retryAt?: string }
  | { kind: 'unknown'; current?: unknown }

/**
 * Writes to a tracker. Each call waits for the person's confirmation in Electron main's window, and is
 * never resent by itself. `raw` is the item as the tracker returned it just before (TaskProvider.get):
 * the write carries the changed fields' values from it, so a change since is refused as a conflict.
 */
export interface TaskWriter {
  /**
   * Whether `send` and `create` may carry custom field values. Off until the tracker's writes of them
   * are proven: those fields are then held, never sent by surprise.
   */
  readonly customFields: boolean
  /**
   * Every unsent change of one item, in one confirmation. `raw` is the tracker's read the changes were worked
   * out from. `held`: the changed fields that stay behind, for the confirmation to say so; never sent.
   */
  send(target: WriteTarget, changes: TrackerChanges, raw: RawIssueFields, held?: readonly { field: HybridField; why: HeldWhy }[]): Promise<TrackerOutcome>
  create(
    target: WriteTarget,
    fields: { title: string; body: import('../../model/noteBody').NoteDoc | null; assignees: string[]; labels?: string[]; custom?: { fieldId: number; value: string | number | null }[]; step?: import('../sync/hybrid').StepName },
  ): Promise<TrackerOutcome>
  requestGrant(accountId: string, repoIds: number[]): Promise<{ granted: boolean }>
  revoke(accountId: string, repoId?: number): Promise<void>
  /** What main holds now for the account: whether writing is stopped, and the repos granted. Throws when it can't be read. */
  grants(accountId: string): Promise<{ stopped: boolean; repoIds: number[] }>
  /** A link to an item, or to the container's list of items (for "this may already exist"). */
  issueUrl(repo: string, number?: number): string
  /** Comment writes through main's confirmation window (optional; supported when descriptor.capabilities.comments is true). */
  createComment?(target: WriteTarget, body: string): Promise<CommentOutcome>
  updateComment?(target: WriteTarget, commentId: string, body: string, expectedBody: string): Promise<CommentOutcome>
  deleteComment?(target: WriteTarget, commentId: string, expectedBody: string): Promise<CommentOutcome>
  /** Milestone writes through main's confirmation window (optional; supported when descriptor.capabilities.milestones is true). */
  createMilestone?(target: WriteTarget, input: MilestoneCreateInput): Promise<MilestoneOutcome>
  updateMilestone?(target: WriteTarget, input: MilestoneUpdateInput, expected: MilestoneExpected): Promise<MilestoneOutcome>
  deleteMilestone?(target: WriteTarget, number: number, expectedTitle: string): Promise<MilestoneOutcome>
}

export interface RepoLabel {
  name: string
  /** Six-character hex color without leading '#' (e.g. 'd73a4a'). */
  color: string
}

export type PullLifecycleState = 'open' | 'draft' | 'merged' | 'closed'
export type PullReviewState = 'none' | 'approved' | 'changes' | 'pending'
export type PullChecksState = 'none' | 'pass' | 'fail' | 'running'

export interface PullStateCacheEntry {
  updatedAt: string
  etag?: string
  state: PullLifecycleState
  review: PullReviewState
  checks: PullChecksState
}

export type PullStateResult =
  | {
      state: PullLifecycleState
      review: PullReviewState
      checks: PullChecksState
      updatedAt?: string
      etag?: string
      notModified?: boolean
    }
  | { unavailable: true }
  | { waitingUntil: string }

/** A read-mode task provider (contract §3). Writes arrive through TaskWriter. */
export interface TaskProvider {
  readonly id: TrackerKind
  /** Describes the tracker's display nouns, ref syntax, URLs and capabilities. */
  describe?(): TrackerDescriptor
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
  /** The people who can be assigned in a repo, with their avatar addresses, at most `max`. */
  people?(accountId: string, fullName: string, max: number): Promise<TrackerPerson[]>
  /** The signed-in person: who "me" is on this tracker. null when signed out. */
  me?(accountId: string): Promise<TrackerPerson | null>
  /** A person's avatar image (untrusted bytes) from an address `people` or `me` gave; null when it can't be had. */
  avatar?(accountId: string, avatarUrl: string): Promise<Uint8Array | null>
  /** The repo's milestones (open and closed), for sending a task's milestone by title. */
  milestones?(accountId: string, fullName: string): Promise<{ id: number; title: string }[]>
  /** The repo's milestones with their values. `complete`: every page was read, so one that isn't here is gone. */
  milestoneList?(accountId: string, fullName: string): Promise<{ items: RemoteMilestone[]; complete: boolean }>
  /**
   * Issue Field definitions for a personal account or an organization owner (`owner` optional for org repos).
   * Throws as other reads do, with the HTTP status: an unreadable list is never an empty one.
   */
  issueFieldDefs?(accountId: string, owner?: { login: string; type?: 'User' | 'Organization' }): Promise<IssueFieldDef[]>
  /** One issue's Issue Field values, by field id. Throws as other reads do. */
  issueFieldValues?(accountId: string, fullName: string, number: number): Promise<Record<string, IssueFieldValue>>
  /** Whether the GitHub App may write issues (Issues: read and write) in any installation; null when it can't be read. */
  appCanWriteIssues?(accountId: string): Promise<boolean | null>
  /** Live PR lifecycle, review decision, and check-runs summary for a pull request (Plan 3, Task 1). Never throws. */
  pullState?(accountId: string, repo: string, number: number, opts?: { etag?: string; cached?: PullStateCacheEntry }): Promise<PullStateResult>
  /** Repository labels (name + hex color), ETag-cached per repo (Plan 3, Task 3). */
  labels?(accountId: string, repo: string, opts?: { refresh?: boolean }): Promise<RepoLabel[]>
  /** Repo-wide issue comments changed since `cursor`, oldest first, excluding pull request comments. */
  comments?(accountId: string, repo: string, cursor: { etag?: string; since?: string }): Promise<CommentsPage>
  /** Comments on one specific issue (for initial link / refresh). */
  issueComments?(accountId: string, repo: string, number: number): Promise<RemoteCommentData[]>
  /** Single comment lookup for 404/410 reconcile and pre-write checks. */
  comment?(accountId: string, repo: string, commentId: string): Promise<CommentGetResult>
  /** Read-only issue history events, capped at newest 200 per issue. */
  history?(accountId: string, repo: string, number: number, opts?: { etag?: string }): Promise<IssueEventsResult>
}
