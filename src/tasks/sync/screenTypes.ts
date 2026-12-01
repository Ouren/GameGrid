/**
 * What the two-way sync screens read and post (docs/integrations/github-two-way-sync.md §2.3, §5.3,
 * §5.8; UX/UI's screens contract). Shared by the /runtime routes (Task Tracking) and the components
 * (UX/UI): types and fixed lists only, importing no server code, so client components can use it.
 *
 * Nothing that GitHub wrote is ever HTML here: text is plain text or Markdown, rendered as React text.
 */
import type { ChoiceReason, KeptReason, SyncState } from './fieldSync'

/** Outbox row states (the task-outbox collection uses this list). */
export const OUTBOX_STATES = ['waiting', 'held', 'sending', 'sent', 'not-applied', 'failed', 'unknown', 'superseded', 'discarded', 'untracked'] as const
export type RowState = (typeof OUTBOX_STATES)[number]
/** The states a screen shows a row in; finished rows speak through their target's state. */
export type LiveRowState = Exclude<RowState, 'superseded' | 'discarded' | 'untracked'>

/** Why a row is held (the task-outbox collection uses this list). */
export const HOLD_REASONS = [
  'not-approved',
  'changed-since-approval',
  'needs-confirmation',
  'confirmation-cancelled',
  'paused',
  'account-changed',
  'signed-out',
  'missing',
  'moved',
  'project-fields-changed',
  'label-gone',
  'bulk-review',
  'waits-for-issue',
  'issue-not-created',
  'review-to-send',
  'approval-expired',
] as const
export type HoldReason = (typeof HOLD_REASONS)[number]

/** Why a row failed: a fixed kind, never GitHub's text (the task-outbox collection uses this list). */
export const SEND_ERRORS = ['no-permission', 'not-approved-yet', 'locked', 'gone', 'rejected', 'rate-limited', 'network', 'moved', 'signed-out'] as const
export type SendError = (typeof SEND_ERRORS)[number]

/** Something on GitHub that may be what an unknown create or comment made (§5.3). */
export interface MatchCandidate {
  number: number
  title: string
  url: string
  at: string
}

/** One live outbox row, as the screens need it. */
export interface RowView {
  key: string
  state: LiveRowState
  holdReason?: HoldReason
  error?: SendError
  /** When a failed row will be tried again by itself (ISO). */
  retryAt?: string | null
  /** An unknown create or comment: what on GitHub looks like it. Several means "Choose which it is". */
  matches?: MatchCandidate[]
  /** A full pass ran since the unknown outcome and found nothing. */
  lookDone?: boolean
}

/** What a row would make on GitHub: an update can be settled by reading; a create or comment cannot. */
export type RowKind = 'update' | 'create' | 'comment'

/** The one vocabulary for the state of a field, a comment or a task (UX §0); see screenState.ts. */
export type ScreenState = 'missing' | 'moved' | 'choice' | 'check' | 'not-sent' | 'not-applied' | 'held' | 'sending' | 'waiting' | 'kept' | 'synced'

export type SyncedField = 'title' | 'body' | 'state' | 'milestone' | 'labels' | 'assignees' | 'priority' | 'dueDate' | 'projectStatus'

/** One side's value in a prompt. A label or assignee target is one element: present or not. */
export type SideValue =
  | { kind: 'text'; text: string }
  | { kind: 'present'; present: boolean }
  | { kind: 'state'; state: 'open' | 'closed'; stateReason: 'completed' | 'not_planned' | 'duplicate' | null }
  | { kind: 'milestone'; milestone: { number: number; title: string } | null }
  | { kind: 'option'; option: { id: string; name: string } | null }
  | { kind: 'date'; date: string | null }

/** One sync target: a field, or one label or assignee (`element`). Only targets not clean, or with a live row. */
export interface FieldSync {
  field: SyncedField
  /** One label name or login. */
  element?: string
  state: SyncState
  reason?: ChoiceReason | KeptReason
  /** The server's screenStateOf for this target, so lists, filters and the panel agree. */
  screen: ScreenState
  rows: RowView[]
  /**
   * For the conflict and choice prompts. `mine` and `github` are always filled for conflict,
   * choice-pending (not-applied included) and kept targets: nothing is replaced or sent unless both
   * are on screen. `before` is filled when known.
   */
  before?: SideValue
  mine?: SideValue
  github?: SideValue
  mineBy?: { profile: string; at: string }
  /** null: not known who changed it on GitHub. */
  githubBy?: { login: string; at: string } | null
}

export type ConnectionBanner = 'signed-out' | 'access-removed' | 'app-cannot-write' | 'paused' | 'grant-missing' | 'visibility-changed' | 'offline'

/** GET /runtime/tasks/:id/sync */
export interface TwoWayTask {
  mode: 'read' | 'two-way'
  repo: { fullName: string; visibility: 'public' | 'internal' | 'private'; pushAccess: boolean } | null
  accountLogin: string | null
  /** The linked issue; missing or moved outranks every field (screenStateOf). */
  link: { number: number; url: string; missing?: boolean; moved?: boolean } | null
  banner: ConnectionBanner | null
  checkedAt: string | null
  /** The worst of `fields` and `create` (worstState). */
  screen: ScreenState
  fields: FieldSync[]
  /** A queued, held or unknown new issue. */
  create: RowView | null
  bodyEditable: { ok: true } | { ok: false; why: 'does-not-round-trip' | 'cut' | 'not-read-yet' }
}

/** Every POST answers with the new TwoWayTask, or one of our fixed sentences. */
export type SyncAnswer = TwoWayTask | { error: string }

/** POST /runtime/tasks/:id/sync/choose. `seenGithub` is what the prompt showed: a newer GitHub value is refused ("GitHub changed again"). */
export interface ChooseBody {
  field: SyncedField
  element?: string
  choice: 'keep-mine' | 'take-github' | 'decide-later' | 'keep-local' | 'sync-again'
  seenGithub: SideValue | null
}

/**
 * POST /runtime/tasks/:id/sync/rows/:key. 'cancel' may answer "too late" (the row already went).
 *  - 'link-match': an unknown create is one of its matches (`match`).
 *  - 'keep-local': an issue-not-created create: the task stays in GameGrid only; the create and its
 *    dependants are discarded.
 *  - 'link-issue': an issue-not-created create: link the task to an existing issue in the same repo
 *    (`issue`) instead, through the usual Link compare; the dependants then target it.
 */
export interface RowActionBody {
  action: 'cancel' | 'retry' | 'discard-keep' | 'discard-revert' | 'review' | 'look' | 'send-again' | 'stop-tracking' | 'link-match' | 'keep-local' | 'link-issue'
  /** For 'link-match': the candidate's issue number. */
  match?: number
  /** For 'link-issue': the issue number in the task's repo. */
  issue?: number
}

/**
 * The task save, two-way part (T3): `began` is the value each synced field had when the edit began
 * (as the panel showed it); `send` says whether the change goes to GitHub or stays here. Fields GitHub
 * changed since `began` are not saved, and come back in `stale`.
 */
export interface SyncedSave {
  began: Partial<Record<SyncedField, SideValue>>
  send: 'send' | 'here'
}
export interface SyncedSaveAnswer {
  stale: { field: SyncedField; element?: string; github: SideValue }[]
}

/** POST /runtime/tasks/:id/sync/review (a dry run). needsMain: the button reads "Continue to confirm…" and opens main's window. */
export interface ReviewAnswer {
  items: { field: SyncedField; element?: string; op: string; from: SideValue | null; to: SideValue | null }[]
  needsMain: boolean
  /** Kinds of write this account has never approved before. */
  firstOfKind: string[]
}

/** GET /runtime/task-connections/:id/assignable?repo= */
export interface AssignableAnswer {
  people: { login: string; profile?: { id: number; name: string } }[]
  fetchedAt: string
  /** GitHub's list was longer than GameGrid reads. */
  capped: boolean
}

/** GET /runtime/outbox?project=&view= and the nav count. */
export type OutboxView = 'needs-you' | 'waiting' | 'sent'
export interface OutboxItem {
  task: { id: number; title: string }
  field: SyncedField | 'create' | 'comment'
  element?: string
  screen: ScreenState
  row: RowView
}
export interface OutboxAnswer {
  items: OutboxItem[]
  counts: { needsYou: number; waiting: number }
}
