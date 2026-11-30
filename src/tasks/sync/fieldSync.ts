/**
 * The per-target sync state of two-way sync, and every transition between states
 * (docs/integrations/github-two-way-sync.md §2.3, T1–T30).
 *
 * A target is one field (title, body, state, milestone, a Project field), or one element of a set
 * (one label, one login). Whether a change is local is never inferred from times: it is the
 * target's state, written in the same transaction as every save, send result, pass and choice.
 * Ordering is by outbox sequence. Nothing here ever reverts a person's value.
 *
 * Pure: no database, no network. The caller applies the outcome (task value, rows, recovery
 * copy) in one transaction with the new state. tests/int/tasks-sync-modelcheck.int.spec.ts
 * explores event sequences through this and outboxPlan.ts and checks the invariants after every
 * step.
 */

export type SyncState = 'clean' | 'local-pending' | 'conflict' | 'choice-pending' | 'kept'
export type ChoiceReason = 'setup-differs' | 'setup-fill' | 'not-applied'
export type KeptReason = 'kept-different' | 'kept-local'

export interface TargetSync<T> {
  state: SyncState
  reason?: ChoiceReason | KeptReason
  /** The outbox sequence of the newest local edit for this target; null when there is none. */
  editSeq: number | null
  /** What both sides last agreed on. */
  base: T
  /** GitHub's latest value as read. */
  mirror: T
}

export type SyncEvent<T> =
  /**
   * T1, T2, T4, T5, T30: a person saved v. `seq` is the sequence the new row would get.
   * `cancels` is true when planChange made no row (a change back to the base with nothing in
   * flight). For a `kept` target, `syncAgain` answers "Sync this field again?".
   */
  | { type: 'save'; value: T; seq: number; cancels?: boolean; syncAgain?: boolean }
  /** T3: the save was refused because GitHub changed the field while the form was open. */
  | { type: 'stale-save' }
  /**
   * T6, T10, and T26 outside local-pending: row `seq` was applied with value a. `before` is
   * GitHub's value as main read it just before the write (from main's result, or its status(key)
   * after an unknown outcome); absent for a create, which replaced nothing.
   */
  | { type: 'applied'; seq: number; value: T; before?: T }
  /** T7, and T26 outside local-pending: row `seq` was not applied; GitHub kept `remote`. */
  | { type: 'not-applied'; seq: number; remote: T }
  /** T8, T9: row `seq` failed (nothing reached GitHub) or ended unknown. */
  | { type: 'failed' | 'unknown'; seq: number }
  /** T11, T12, and T26 outside local-pending: an unknown row `seq` didn't land. */
  | { type: 'unknown-missed'; seq: number; newerRow: boolean }
  /** T13, T14, T16, T17: a two-way pass read `remote`, after the target's unknown rows were settled. */
  | { type: 'pass'; remote: T }
  /** T15: a read-mode pass (two-way off) read `remote`. */
  | { type: 'read-pass'; remote: T }
  /** T18, T21 (Send mine): the person keeps their value; `seq` is its new row. */
  | { type: 'keep-mine'; seq: number }
  /** T19, T21 (Use GitHub's). */
  | { type: 'take-github' }
  /** T20. */
  | { type: 'decide-later' }
  /** T22. */
  | { type: 'keep-local' }
  /** T23, T28: two-way turned on (again); `empty` says whether a value counts as empty. */
  | { type: 'turn-on'; remote: T; empty: (v: T) => boolean }
  /** T24: a create queued at `seq`; `keepDifferent` if the person chose to keep this target different. */
  | { type: 'create-queued'; seq: number; keepDifferent: boolean }
  /** T25: the start-up check; `hasRow` says whether a non-terminal or review-held row exists. */
  | { type: 'startup'; hasRow: boolean }
  /** T27: two-way turned off. */
  | { type: 'turn-off' }
  /** T29: linked in two-way mode. `replace` (Link, Import): the task takes GitHub's values. Otherwise (Relink): compared as at turn-on. */
  | { type: 'link'; remote: T; replace: boolean; empty: (v: T) => boolean }

export interface Outcome<T> {
  next: TargetSync<T>
  /** Set the task's value to GitHub's. Absent: the task keeps its value. */
  setTask?: T
  /** Queue a row for this target at the event's sequence (through planChange and the send review). */
  queue?: boolean
  /** Hold the target's waiting and failed rows (it entered a state that is never sent, or sending stopped). */
  holdRows?: boolean
  /** Supersede the target's waiting, held and failed rows (nothing left to send). */
  supersedeRows?: boolean
  /** Hold row `seq` for review: "Not sent: review to send again" (T12). */
  holdForReview?: boolean
  /** Close row `seq` as given (T11, T26). */
  closeRow?: 'sent' | 'not-applied' | 'superseded'
  /** Write a recovery copy of the task value being replaced (§5.5). */
  recovery?: boolean
  /**
   * Write a recovery copy of the GitHub value a send replaced (§5.5, GitHub's side): the value main
   * read just before the write, in the same transaction that moves the base. In the race of §5.4
   * the value GitHub really had can differ; it is then only in GitHub's own history.
   */
  recoverGithub?: { value: T }
  /** The person must be asked first: "Sync this field again?" (T5), or "GitHub changed this while you were editing" (T3). */
  ask?: 'sync-again' | 'changed-while-editing'
  /** The event doesn't apply in this state: nothing changes. */
  ignored?: true
}

/** Deep equality for the JSON-shaped values task fields hold. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const bb = b as unknown[]
    return a.length === bb.length && a.every((v, i) => sameValue(v, bb[i]))
  }
  const ka = Object.keys(a as object).sort()
  const kb = Object.keys(b as object).sort()
  return sameValue(ka, kb) && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

const withState = <T>(cur: TargetSync<T>, over: Partial<TargetSync<T>>): TargetSync<T> => {
  const next = { ...cur, ...over }
  if (next.state !== 'choice-pending' && next.state !== 'kept') delete next.reason
  return next
}
const clean = <T>(cur: TargetSync<T>, value: T): TargetSync<T> => withState(cur, { state: 'clean', base: value, mirror: value, editSeq: null })

/** T23, T28, T29 (compare): the starting state from the task's value and GitHub's. */
function compared<T>(cur: TargetSync<T>, task: T, g: T, empty: (v: T) => boolean, eq: (a: T, b: T) => boolean): TargetSync<T> {
  const based = { ...cur, base: g, mirror: g, editSeq: null }
  if (eq(task, g)) return withState(based, { state: 'clean' })
  if (empty(task) || empty(g)) return withState(based, { state: 'choice-pending', reason: 'setup-fill' })
  return withState(based, { state: 'choice-pending', reason: 'setup-differs' })
}

/**
 * One transition. `task` is the task's current value for the target (for a set element: present
 * or absent). Returns the next state and what the caller must do in the same transaction.
 */
export function transition<T>(cur: TargetSync<T>, event: SyncEvent<T>, task: T, eq: (a: T, b: T) => boolean = sameValue): Outcome<T> {
  const ignored = (): Outcome<T> => ({ next: cur, ignored: true })
  switch (event.type) {
    case 'save': {
      switch (cur.state) {
        case 'clean': // T1
        case 'local-pending': // T2
          if (event.cancels) {
            // T30: a change back to the base with nothing in flight leaves nothing to send. The
            // passes keep mirror = base while a target is pending; if they ever differ, the person
            // is asked rather than GitHub's value taken over theirs.
            if (eq(cur.mirror, cur.base)) return { next: clean(cur, cur.base), supersedeRows: true }
            return { next: withState(cur, { state: 'conflict' }), supersedeRows: true }
          }
          return { next: withState(cur, { state: 'local-pending', editSeq: event.seq }), queue: true }
        case 'conflict': // T4
        case 'choice-pending':
          return { next: cur }
        case 'kept': // T5
          if (event.syncAgain === undefined) return { next: cur, ask: 'sync-again' }
          if (!event.syncAgain) return { next: cur }
          // As Keep mine: the base becomes the GitHub value the person was shown (found by the model checker).
          if (eq(event.value, cur.mirror)) return { next: clean(cur, cur.mirror) }
          return { next: withState(cur, { state: 'local-pending', base: cur.mirror, editSeq: event.seq }), queue: true }
      }
      return ignored()
    }
    case 'stale-save': // T3: nothing is saved; the form asks Keep my text (a save) or Use GitHub's (nothing)
      return { next: cur, ask: 'changed-while-editing' }
    case 'applied': {
      const replaced = event.before !== undefined && !eq(event.before, event.value) ? { recoverGithub: { value: event.before } } : {}
      if (cur.state === 'local-pending') {
        // T6, T10
        if (cur.editSeq !== null && cur.editSeq > event.seq) return { next: withState(cur, { base: event.value, mirror: event.value }), closeRow: 'sent', ...replaced }
        return { next: clean(cur, event.value), closeRow: 'sent', ...replaced }
      }
      // T26: a row settled after its target left local-pending. GitHub has the value now. A kept
      // target takes it as its base (it had none since the create); a conflict or a choice shows it.
      // A clean target leaves it to the next pass (T13), so clean keeps task = base = mirror (found
      // by the model checker after its review).
      if (cur.state === 'clean') return { next: cur, closeRow: 'sent', ...replaced }
      return { next: withState(cur, { mirror: event.value, ...(cur.state === 'kept' ? { base: event.value } : {}) }), closeRow: 'sent', ...replaced }
    }
    case 'not-applied': {
      if (cur.state === 'local-pending') {
        // T7
        if (cur.editSeq !== null && cur.editSeq > event.seq) {
          // A newer edit waits. If GitHub still has the base, the newer row goes. If GitHub changed
          // it, nobody has seen that value: a conflict, never a silent base move that the newer row
          // would then overwrite (found by the model checker's "shown" ghost).
          if (eq(event.remote, cur.base)) return { next: cur, closeRow: 'not-applied' }
          return { next: withState(cur, { state: 'conflict', mirror: event.remote }), closeRow: 'not-applied', holdRows: true }
        }
        return { next: withState(cur, { state: 'choice-pending', reason: 'not-applied', base: event.remote, mirror: event.remote }), closeRow: 'not-applied' }
      }
      if (cur.state === 'clean') return { next: cur, closeRow: 'not-applied' } // T26, as for applied
      return { next: withState(cur, { mirror: event.remote, ...(cur.state === 'kept' ? { base: event.remote } : {}) }), closeRow: 'not-applied' } // T26
    }
    case 'failed': // T8 (also a signed-out or moved end: nothing reached GitHub)
      // T26: outside local-pending (the target agreed with GitHub, or waits on the person) there is
      // nothing left for the row to send, so it closes instead of backing off forever (found by the
      // model checker after its review).
      return cur.state === 'local-pending' ? { next: cur } : { next: cur, closeRow: 'superseded' }
    case 'unknown': // T9; settled later (T10–T12, or T26 outside local-pending)
      return { next: cur }
    case 'unknown-missed':
      if (cur.state === 'local-pending') {
        // T11: a newer row carries the edit on. T12: none does, so this one waits for review.
        return event.newerRow ? { next: cur, closeRow: 'superseded' } : { next: cur, holdForReview: true }
      }
      return { next: cur, closeRow: 'superseded' } // T26: the person's value is already held by the state's own choice
    case 'pass': {
      const g = event.remote
      switch (cur.state) {
        case 'clean': // T13
          if (eq(g, cur.base)) return { next: withState(cur, { mirror: g }) }
          return { next: clean(cur, g), setTask: g, recovery: true }
        case 'local-pending': // T14
          if (eq(g, cur.base)) return { next: withState(cur, { mirror: g }) }
          if (eq(g, task)) return { next: clean(cur, g), supersedeRows: true }
          return { next: withState(cur, { state: 'conflict', mirror: g }), holdRows: true }
        case 'conflict': // T16: agreement sets the base too
          return eq(g, task) ? { next: clean(cur, g), supersedeRows: true } : { next: withState(cur, { mirror: g }) }
        case 'choice-pending': // T17
        case 'kept':
          return { next: withState(cur, { mirror: g }) }
      }
      return ignored()
    }
    case 'read-pass':
      // T15: two-way is off. The same merge as a pass: an in-step target follows GitHub, as in
      // read mode, and a pending one meets a GitHub change as a conflict, shown when the person
      // next looks. Nothing is sent either way: sending is stopped (T27). (Found by the model checker.)
      return transition(cur, { type: 'pass', remote: event.remote }, task, eq)
    case 'keep-mine': {
      // T18, and T21's Send mine. The base becomes the GitHub value the person saw, so the check
      // just before sending finds nothing new and the row can go (fourth review).
      const ok = cur.state === 'conflict' || (cur.state === 'choice-pending' && (cur.reason === 'setup-differs' || cur.reason === 'setup-fill'))
      if (!ok) return ignored()
      if (eq(task, cur.mirror)) return { next: clean(cur, cur.mirror), supersedeRows: true }
      return { next: withState(cur, { state: 'local-pending', base: cur.mirror, editSeq: event.seq }), queue: true }
    }
    case 'take-github':
      // T19, and T21's Use GitHub's. Held rows for the target go: nothing is left to send.
      if (cur.state !== 'conflict' && cur.state !== 'choice-pending' && cur.state !== 'kept') return ignored()
      return { next: clean(cur, cur.mirror), setTask: cur.mirror, recovery: !eq(task, cur.mirror), supersedeRows: true }
    case 'decide-later': // T20
      return cur.state === 'conflict' || cur.state === 'choice-pending' ? { next: cur } : ignored()
    case 'keep-local': // T22
      return cur.state === 'choice-pending' && cur.reason === 'not-applied' ? { next: withState(cur, { state: 'kept', reason: 'kept-local' }) } : ignored()
    case 'turn-on':
      // T23; T28 when turned on again: a target that isn't in step is merged as a pass would
      // (T14, T16, T17), so a pending target never keeps a mirror that differs from its base.
      if (cur.state === 'clean') return { next: compared(cur, task, event.remote, event.empty, eq) }
      return transition(cur, { type: 'pass', remote: event.remote }, task, eq)
    case 'turn-off': // T27: sending stops; states and values stay as they are
      return { next: cur, holdRows: true }
    case 'link':
      // T29
      if (event.replace) return { next: clean(cur, event.remote), setTask: event.remote, recovery: !eq(task, event.remote) }
      return { next: compared(cur, task, event.remote, event.empty, eq) }
    case 'create-queued':
      // T24
      if (event.keepDifferent) return { next: withState(cur, { state: 'kept', reason: 'kept-different', editSeq: null }) }
      return { next: withState(cur, { state: 'local-pending', editSeq: event.seq }) }
    case 'startup': {
      // T25: never revert a person's value. A broken invariant becomes a question.
      const broken = (cur.state === 'clean' && !(eq(task, cur.base) && eq(cur.base, cur.mirror))) || (cur.state === 'local-pending' && !event.hasRow && !eq(task, cur.base))
      if (broken) return { next: withState(cur, { state: 'conflict' }), holdRows: true }
      if (cur.state === 'local-pending' && !event.hasRow) return { next: clean(cur, cur.base) }
      return { next: cur }
    }
  }
  return ignored()
}
