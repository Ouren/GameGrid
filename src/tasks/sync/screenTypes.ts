/**
 * What the GitHub issue-write screens read and post (docs/integrations/github-two-way-sync.md,
 * revision 7). Shared by the /runtime routes (Task Tracking) and the components (UX/UI): types only,
 * importing no server code, so client components can use them. Nothing GitHub wrote is ever HTML here.
 */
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

/** A field a linked task keeps in step with its issue. */
export type HybridField = 'title' | 'description' | 'state' | 'assignees' | 'labels' | 'milestone'

/**
 * One field that isn't in step: `unsent` (changed here, goes with the next Send) or `conflict` (changed
 * on both sides: the person chooses, POST .../github/resolve). Values are for showing: text, 'open' or
 * 'closed', a list of logins or label names, a milestone title or null. A description is Markdown text.
 */
export interface HybridFieldState {
  field: HybridField
  state: 'unsent' | 'conflict'
  mine: unknown
  theirs: unknown
}

/** GET /runtime/tasks/:id/github `sync`, for a linked task: what the Send button needs. */
export interface HybridSyncView {
  fields: HybridFieldState[]
  /** Whether Send can go now, and if not, why (the same reasons a Send would give). */
  canSend: { ok: true } | { ok: false; why: NotSentReason }
  /** Whether the description can be sent: GameGrid writes the same Markdown back, read in full. */
  bodyEditable: { ok: true } | { ok: false; why: 'does-not-round-trip' | 'cut' | 'not-read-yet' }
}

/** Why a field was not in a Send: a conflict to choose first, a milestone the repository lacks, or a description that can't be sent. */
export type HeldWhy = 'conflict' | 'only-here' | 'does-not-round-trip' | 'cut' | 'not-read-yet'

/**
 * The answer to POST /runtime/tasks/:id/github/send, after main's window. `held`: fields left out of
 * this Send, with why. After any answer the page reads the view again: what didn't land is still unsent.
 */
export type SendAnswer =
  | { kind: 'sent'; sent: HybridField[]; held: { field: HybridField; why: HeldWhy }[]; issue?: { number: number; url: string } }
  | { kind: 'nothing'; held: { field: HybridField; why: HeldWhy }[] }
  | { kind: 'conflict'; held: { field: HybridField; why: HeldWhy }[] }
  | { kind: 'not-sent'; reason: NotSentReason; retryAt?: string; held: { field: HybridField; why: HeldWhy }[] }
  | { kind: 'unknown'; held: { field: HybridField; why: HeldWhy }[]; create?: { issuesUrl: string } }
