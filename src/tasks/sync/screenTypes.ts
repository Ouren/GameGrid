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
