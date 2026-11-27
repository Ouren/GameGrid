/**
 * The outbox's ordering rules (docs/integrations/github-two-way-sync.md §5.2, §5.3).
 *
 * Pure: it decides, it doesn't store or send. The save path asks `planChange` what a new approved
 * change does to the rows already waiting. The sender asks `nextToSend` which row may go next. The
 * pass asks `settleUnknownUpdate` what became of an update whose outcome wasn't known.
 *
 * Rules:
 *  - A row's target is a field (title, body, state, milestone, a Project field), or a field and one
 *    element for sets (one label, one login). Creates and comments have no target.
 *  - At most one row per target is waiting to be sent. A newer change supersedes it. A newer change
 *    to a target whose row is sending or unknown waits behind it. So an older row can never be sent
 *    after a newer one.
 *  - Sets keep the net intent: an add then a remove of an element not in the base cancel out.
 */

export type OutboxState =
  | 'waiting'
  | 'held'
  | 'sending'
  | 'sent'
  | 'not-applied'
  | 'failed'
  | 'unknown'
  | 'superseded'
  | 'discarded'
  | 'untracked'

export interface PlanRow {
  id: number
  /** 'title', 'body', 'state', 'milestone', 'project:<fieldId>', or 'labels:<name>' / 'assignees:<login>' for one element. Null for creates and comments. */
  target: string | null
  state: OutboxState
  /** Creation order (a counter or an ISO time); compared as given. */
  createdAt: string
  /** For a failed row backing off: when it may go again (ISO). */
  nextAttemptAt?: string | null
  /** Another row that must be sent first (a comment on an issue not yet created). */
  dependsOn?: number | null
  /** The target's base when the row was made: for the review screen only. The check just before sending reads the target's own base (task-sync-targets), never this. */
  base?: unknown
}

/** States a newer change to the same target replaces. */
const SUPERSEDABLE: ReadonlySet<OutboxState> = new Set(['waiting', 'held', 'failed'])
/** States a newer change to the same target waits behind. */
const IN_FLIGHT: ReadonlySet<OutboxState> = new Set(['sending', 'unknown'])
/** States that are finished: nothing more happens to the row by itself. */
export const TERMINAL: ReadonlySet<OutboxState> = new Set(['sent', 'not-applied', 'superseded', 'discarded', 'untracked'])

/** A field target, or one element of a set: labels and logins ignore case on GitHub. */
export function targetOf(field: string, element?: string): string {
  return element === undefined ? field : `${field}:${element.toLowerCase()}`
}

export interface Change {
  target: string
  /** For a set element: whether the change adds or removes it. For a scalar: undefined. */
  setOp?: 'add' | 'remove'
  /** The base this change was computed from. For a set element: whether the element is in the base. */
  base: unknown
  /** For a scalar: the new value. */
  value?: unknown
  /** For a set element: is it in the base? (Needed to tell when an add and a remove cancel.) */
  inBase?: boolean
  /** For a scalar: does the new value equal the base? (A change back.) */
  equalsBase?: boolean
}

export interface Plan {
  /** Rows to mark `superseded`. */
  supersede: number[]
  /** Whether to create a new row. False when the change cancels out (back to the base). */
  create: boolean
  /**
   * The base recorded on the new row: the target's base now, for the review screen. Not carried
   * over from a superseded row: Keep mine (T18) and a landed send (T6) move the target's base, and
   * the check just before sending compares GitHub with the target's own base (lead's decision, the
   * checker review).
   */
  base: unknown
  /** A row the new one must wait behind (sending or unknown, same target). */
  waitsBehind: number | null
}

/** What a new approved change does to the rows already there for its target. */
export function planChange(rows: readonly PlanRow[], change: Change): Plan {
  const same = rows.filter((r) => r.target === change.target && !TERMINAL.has(r.state))
  const replaceable = same.filter((r) => SUPERSEDABLE.has(r.state)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const inFlight = same.filter((r) => IN_FLIGHT.has(r.state)).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const base = change.base
  // The net effect against the base: is there anything left to send?
  const noOp = change.setOp ? (change.setOp === 'add') === Boolean(change.inBase) : Boolean(change.equalsBase)
  // Behind a row in flight, even a change back to the base must be sent: the in-flight row may have landed.
  const waitsBehind = inFlight[0]?.id ?? null
  return {
    supersede: replaceable.map((r) => r.id),
    create: !noOp || waitsBehind !== null,
    base,
    waitsBehind,
  }
}

/**
 * The next row the sender may send, or null. One write at a time: nothing goes while any row is
 * sending. A row waits for older rows of its target that aren't finished, and for the row it
 * depends on to be sent.
 */
export function nextToSend(rows: readonly PlanRow[], now: string): PlanRow | null {
  if (rows.some((r) => r.state === 'sending')) return null
  const byId = new Map(rows.map((r) => [r.id, r]))
  const ready = rows
    .filter((r) => r.state === 'waiting' || (r.state === 'failed' && !!r.nextAttemptAt && r.nextAttemptAt <= now))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  for (const r of ready) {
    if (r.target !== null) {
      const blocked = rows.some((o) => o.id !== r.id && o.target === r.target && o.createdAt < r.createdAt && !TERMINAL.has(o.state))
      if (blocked) continue
    }
    if (r.dependsOn != null) {
      // A create that ended not-applied still made its issue (GitHub dropped some values): its
      // dependants may go (found by the model checker after its review).
      const dep = byId.get(r.dependsOn)
      if (!dep || (dep.state !== 'sent' && dep.state !== 'not-applied')) continue
    }
    return r
  }
  return null
}

/**
 * What a row becomes when it leaves `sending` without being applied (§5.2, lead's re-review (a)):
 * if a newer row for its target exists, it is `superseded` (finished, never retried), so back-off
 * or Retry can never send an older value over a newer one. Otherwise it keeps the outcome it got.
 */
export function afterUnapplied<O extends 'failed' | 'unknown' | 'held'>(row: PlanRow, rows: readonly PlanRow[], outcome: O): O | 'superseded' {
  // 'held' covers signed-out and moved outcomes (fourth review): an older row Held next to a newer one would leave two rows waiting.
  if (row.target === null) return outcome
  const newer = rows.some((o) => o.id !== row.id && o.target === row.target && o.createdAt > row.createdAt && !TERMINAL.has(o.state))
  return newer ? 'superseded' : outcome
}

export type UnknownSettlement = 'sent' | 'superseded' | 'review' | 'unknown'

/**
 * An update whose outcome wasn't known, after the next read of the issue (§5.3, T10–T12):
 *  - GitHub shows the value it carried: it landed (`sent`).
 *  - It didn't land, and a newer row for the target exists: the newer row carries the edit on
 *    (`superseded`).
 *  - It didn't land, and no newer row exists: Held, "Not sent: review to send again" (`review`).
 *    Never superseded, because then the edit would be silently dropped and the field shown as
 *    Synced (lead's third review).
 *  - Nothing read yet: still `unknown`.
 */
export function settleUnknownUpdate(opts: { remoteKnown: boolean; remoteEqualsSent: boolean; newerRow: boolean }): UnknownSettlement {
  if (!opts.remoteKnown) return opts.newerRow ? 'superseded' : 'unknown'
  if (opts.remoteEqualsSent) return 'sent'
  return opts.newerRow ? 'superseded' : 'review'
}
