/**
 * What the GitHub issue-write screens read and post (docs/integrations/github-two-way-sync.md,
 * revision 7). Shared by the /runtime routes (Task Tracking) and the components (UX/UI): types only,
 * importing no server code, so client components can use them. Nothing GitHub wrote is ever HTML here.
 */
import type { TrackerCapabilities, TrackerKind } from '../providers/tracker'
import type { TrackerNotSentReason } from '../providers/types'

/** Why a write was not sent: one closed list, the same for every tracker. */
export type NotSentReason = TrackerNotSentReason

/** The fields a linked task writes to its issue. */
export type SyncedField = 'title' | 'body' | 'state' | 'labels' | 'assignees'

/** One side's value in a prompt. A label or assignee change is one element: present or not. */
export type SideValue =
  | { kind: 'text'; text: string }
  | { kind: 'present'; present: boolean }
  | { kind: 'state'; state: 'open' | 'closed'; stateReason: 'completed' | 'not_planned' | 'duplicate' | null }

/** GET /runtime/tasks/:id/github: what the task's GitHub section shows. */
export interface TaskGithubView {
  /** The linked issue, or null for an unlinked task (which may be created on GitHub). */
  link: { repo: string; number: number; url: string } | null
  repo: { fullName: string; visibility: 'public' | 'internal' | 'private' } | null
  /** Whether edits can go to GitHub now, and if not, why (the same reasons a save would give). */
  canWrite: { ok: true } | { ok: false; why: NotSentReason }
  bodyEditable: { ok: true } | { ok: false; why: 'does-not-round-trip' | 'cut' | 'not-read-yet' }
  /**
   * A create was started and never answered (the app stopped mid-create): "This issue may already exist".
   * With `number`, the issue was created and only its link is left: "Link it".
   */
  createPending: { repo: string; at: string; issuesUrl: string; number?: number; issueUrl?: string } | null
}

/**
 * The answer to a save of a synced field (or a create), after main's window. The task is changed
 * only on 'saved' (to what GitHub holds), and on 'unknown' for an update (to what GitHub holds now,
 * with the person's value kept in the form and the change log).
 */
export type SaveAnswer =
  | { kind: 'saved'; github: Partial<Record<SyncedField, SideValue>>; issue?: { number: number; url: string }; partly?: SyncedField[] }
  | { kind: 'conflict'; field: SyncedField; element?: string; mine: SideValue; github: SideValue; githubBy?: { login: string; at: string } | null }
  | { kind: 'not-sent'; reason: NotSentReason; retryAt?: string }
  | { kind: 'unknown'; github?: SideValue; create?: { issuesUrl: string } }

/** POST /runtime/tasks/:id/github/conflict: the person's answer to the conflict prompt. */
export interface ConflictChoice {
  field: SyncedField
  element?: string
  choice: 'send-mine' | 'use-github' | 'cancel'
  /** The GitHub value the prompt showed: Send mine goes with it as the value edited from. */
  seenGithub: SideValue
}

/** GET /runtime/task-connections/:id/assignable?repo= */
export interface AssignableAnswer {
  people: { login: string; profile?: { id: number; name: string } }[]
  fetchedAt: string
  /** GitHub's list was longer than GameGrid reads. */
  capped: boolean
}

// ---- one task, one issue (docs/integrations/github-hybrid-tasks.md) -------------------------------------

/** A task field kept in step with its issue. */
export type HybridField = 'title' | 'description' | 'status' | 'assignees' | 'labels' | 'milestone' | 'priority' | 'startDate' | 'dueDate' | 'effort' | 'asset' | 'version' | 'artReview'
/** Fields the tracker never changes here: its value is shown and agreed, never taken (Art Review is the version's). No Undo: the change is made where the value lives. */
export const ONE_WAY_FIELDS: ReadonlySet<HybridField> = new Set<HybridField>(['artReview'])

/**
 * Why a field can't be kept in step or sent: 'conflict' (choose first), 'only-here' (a milestone the
 * repository lacks), 'no-status' (the tracker's built-in status isn't
 * offered or wasn't taken), 'no-field' (the tracker has no custom field of that name), 'fields-not-read' (the
 * tracker's fields could not be read, so GameGrid doesn't know), 'wrong-type' (its field has a type
 * GameGrid can't use: `fieldType`), 'not-read' (its values
 * weren't read yet), 'no-option' (the field has no option for the task's value), 'not-yet' (this copy
 * of GameGrid doesn't send custom field values yet: kept for a later Send), or why the description
 * can't be sent ('does-not-round-trip', 'cut', 'not-read-yet').
 */
export type HeldWhy = 'conflict' | 'only-here' | 'no-status' | 'no-field' | 'fields-not-read' | 'wrong-type' | 'not-read' | 'no-option' | 'not-yet' | 'does-not-round-trip' | 'cut' | 'not-read-yet'

/**
 * One field on the page. `local` is the task's value, `remote` the issue's as last read (null when it
 * has none). Values: title text; description Markdown text; status 'backlog' | 'todo' | 'in-progress' | 'in-review' | 'blocked' |
 * 'done' | 'cancelled' (the remote one may also be 'open', with no step); assignees `[{ profile, name,
 * login | null }]` vs logins; labels `[{ id, name }]` vs names; milestone `{ id, title } | null` vs a
 * title; priority 'none'…'urgent' vs an option name; startDate and dueDate 'YYYY-MM-DD'; effort text;
 * asset `{ id, name } | null` vs text (only the asset's name is ever sent).
 */
export interface HybridFieldView {
  local: unknown
  remote: unknown
  state: 'same' | 'changed' | 'conflict' | 'local-only'
  note?: HeldWhy
  /** For 'wrong-type': the tracker's field, the type it is and the type GameGrid needs. */
  fieldType?: { name: string; is: string; needs: string }
  /** On status: the task's own label named blocked stays in GameGrid, since the tracker's is the status's. */
  labelStays?: true
  /** A select field's options, from the tracker's definitions. */
  options?: string[]
}

/** The tracker metadata shown on a task sync view. */
export interface TaskSyncTracker {
  kind: TrackerKind
  name: string
  itemNoun: string
  containerNoun: string
  capabilities: TrackerCapabilities
  /** True when the connection's provider is not currently registered (e.g. disabled/removed plugin). */
  unavailable?: boolean
  label: string
  repo: string
  number: number
  url: string
}

/** GET /runtime/tasks/:id/tracker `sync`: one field set, and what the Send button needs. */
export interface TaskSyncView {
  /** The linked item; null for a task not linked yet (Send creates it). */
  tracker: TaskSyncTracker | null
  /** When GameGrid last read the issue. */
  lastRead: string | null
  /** false when the last read failed for the network; null when not known. */
  reachable: boolean | null
  fields: Partial<Record<HybridField, HybridFieldView>>
  /** Fields changed here and not sent yet (state 'changed'). */
  pending: HybridField[]
  /**
   * Of `pending`, those a Send would hold back now, with why (the field's own note): what Send sends is
   * `pending` minus these. A milestone the repository lacks is only known on Send (its answer's `held`).
   * Empty for a task not linked yet, whose `pending` is already what Create sends.
   */
  held: { field: HybridField; why: HeldWhy }[]
  /** Fields changed on both sides (state 'conflict'). */
  conflicts: HybridField[]
  canSend: { ok: true } | { ok: false; why: NotSentReason }
  /** True when an offline Send for this task is persisted in pendingSends and will be offered when back online. */
  queuedResend?: boolean
  /** ISO timestamp when tracker rate budget is exhausted (show "Waiting for <tracker> until <time>"). */
  waitingUntil?: string
  /** For a task not linked yet: the repositories it can be created in, and a create left unanswered or queued offline. */
  create?: { repos: string[]; pending: { repo: string; at: string; issuesUrl: string; number?: number; issueUrl?: string; queued?: true } | null }
  /** Per-note comment sync views when the tracker supports comments. */
  comments?: TaskCommentSyncItem[]
  /** Number of comments ready to send on the next Send (capped at 10 per Send). */
  pendingComments?: number
  /** Number of opted-in/changed comments held back (over cap, too long, other author, etc.). */
  heldComments?: number
  /** Read-only issue history events from the tracker (capped at newest 200; cleared on unlink). */
  history?: TaskHistoryEvent[]
  /** When the task uses a milestone that only exists in GameGrid, offers to send it to the tracker first. */
  localOnlyMilestone?: LocalOnlyMilestoneHint
}

/** Shown on a linked task when its milestone exists only in GameGrid and can be sent first. */
export interface LocalOnlyMilestoneHint {
  id: number
  title: string
  repo: string
  canSend: boolean
}

export type MilestoneWriteField = 'title' | 'description' | 'dueOn' | 'state'

/** Per-repository outcome of a milestone send or delete. */
export type MilestoneRepoWriteResult =
  | { repo: string; kind: 'sent'; action: 'created' | 'updated' | 'deleted'; number: number }
  | { repo: string; kind: 'nothing' }
  | { repo: string; kind: 'conflict'; fields?: MilestoneWriteField[] }
  | { repo: string; kind: 'not-sent'; reason: NotSentReason; retryAt?: string }
  | { repo: string; kind: 'unknown' }

/** Answer to POST /runtime/milestones/:id/send */
export interface MilestoneSendAnswer {
  kind: 'sent' | 'nothing' | 'conflict' | 'not-sent' | 'unknown'
  results: MilestoneRepoWriteResult[]
  reason?: NotSentReason
  retryAt?: string
}

/** Answer to POST /runtime/milestones/:id/delete */
export interface MilestoneDeleteAnswer {
  ok: boolean
  deletedLocal: boolean
  results: MilestoneRepoWriteResult[]
  reason?: NotSentReason
  retryAt?: string
}

/** Answer to POST /runtime/milestones/:id/resolve-unsure */
export type MilestoneResolveUnsureAnswer =
  | { ok: true; matchedNumber?: number }
  | { ok: false; why: 'not-found' | 'not-unsure' | 'not-found-on-remote' }

/** Per-note comment sync state shown on NoteThread / TrackerCard. */
export type CommentSyncState =
  | 'local'
  | 'in-step'
  | 'unsent-create'
  | 'unsent-edit'
  | 'unsent-delete'
  | 'conflict'
  | 'gone-on-remote'
  | 'unsure-create'
  | 'held'
  | 'read-only'

export type CommentHeldWhy =
  | 'too-long'
  | 'other-author'
  | 'unmappable'
  | 'truncated'
  | 'over-send-cap'
  | 'cannot-send'

/** One comment's sync metadata for a linked task. */
export interface TaskCommentSyncItem {
  /** Local note id, or null if the note was hard-deleted while a remote delete is pending. */
  noteId: number | null
  /** Tracker comment id, or null if not yet created on the tracker. */
  remoteId: string | null
  state: CommentSyncState
  optIn: boolean
  /** Cleaned tracker login for remote-authored comments (shown as plain text when not matched to a local profile). */
  remoteAuthor: string | null
  /** Matched local profile id, if loginMap mapped remoteAuthor to an active profile. */
  matchedProfileId: number | null
  remoteCreatedAt: string | null
  remoteUpdatedAt: string | null
  /** True when the remote comment cannot be edited locally (other author, unmappable Markdown, or truncated body). */
  readOnly: boolean
  /** Why the comment is held back or read-only. */
  heldWhy?: CommentHeldWhy
  /** Present on conflict or read-only fallback: raw remote body as plain text (never HTML). */
  remoteBodyText?: string
  goneOnRemote?: boolean
  deleteOnRemote?: boolean
  unsureCreate?: boolean
}

/** One read-only issue history event from the tracker (newest 200 max per issue). */
export interface TaskHistoryEvent {
  id: string
  event: string
  actor: string | null
  at: string
  detail: string | null
}

/** Summary of comment operations performed during a Send. */
export interface CommentSendSummary {
  created: number
  updated: number
  deleted: number
  conflicts: number
  unsure: number
  held: number
  stoppedReason?: NotSentReason
  retryAt?: string
}

/**
 * The answer to POST /runtime/tasks/:id/tracker/send, after main's window. `held`: fields left out of
 * this Send, with why. After any answer the page reads the view again: what didn't land is still pending.
 */
export type SendAnswer =
  | { kind: 'sent'; sent: HybridField[]; held: { field: HybridField; why: HeldWhy }[]; issue?: { number: number; url: string }; comments?: CommentSendSummary; localOnlyMilestone?: LocalOnlyMilestoneHint }
  | { kind: 'nothing'; held: { field: HybridField; why: HeldWhy }[]; comments?: CommentSendSummary; localOnlyMilestone?: LocalOnlyMilestoneHint }
  | { kind: 'conflict'; held: { field: HybridField; why: HeldWhy }[]; comments?: CommentSendSummary; localOnlyMilestone?: LocalOnlyMilestoneHint }
  | { kind: 'not-sent'; reason: NotSentReason; retryAt?: string; held: { field: HybridField; why: HeldWhy }[]; comments?: CommentSendSummary; localOnlyMilestone?: LocalOnlyMilestoneHint }
  | { kind: 'unknown'; held: { field: HybridField; why: HeldWhy }[]; create?: { issuesUrl: string }; comments?: CommentSendSummary; localOnlyMilestone?: LocalOnlyMilestoneHint }
