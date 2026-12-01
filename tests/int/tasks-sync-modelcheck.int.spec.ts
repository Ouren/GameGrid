/**
 * A model checker for two-way sync's per-target states (docs/integrations/github-two-way-sync.md
 * §2.3) and the outbox's order (§5.2, §5.3). Asked for in the fourth review, extended after the
 * lead's two reviews of the checker itself.
 *
 * It explores event sequences over a small world through the pure transition() and outboxPlan
 * functions. The world has targets, each with its task value, GitHub's value and its sync state,
 * plus outbox rows. It runs over one field, and over two label elements through the real set path
 * with case folding. Starting worlds: an ordinary linked field, and an unlinked task that a create
 * (T24) links mid-sequence, sent as the task has it or with a kept-different field.
 *
 * Sending has three steps, with other events allowed between them:
 *  1. `start`: GameGrid's read just before sending (a pass), then the row is sending;
 *  2. `main-read`: main's own read just before the write. If GitHub changed since GameGrid's read,
 *     main refuses ("changed since you approved", §7.6 B2) and the row ends Held, nothing written;
 *  3. a result: applied, not applied, failed, unknown (landed or lost), signed out.
 * A GitHub change after main's read and before the write is the race (§5.4): the one accepted way a
 * value nobody saw is overwritten. It is counted, it must be a real change in GitHub's history, and
 * the state before sending must still have been sound.
 *
 * After every step:
 *  - I1: no person's value is overwritten without a choice;
 *  - I2: a pass leaves mirror = GitHub, and an in-step task = GitHub; GameGrid's check just before
 *    sending and every write find only the value the person was last shown, or their own (a ghost
 *    tracks "shown"), except the race;
 *  - I3: at most one row in flight (sending or unknown) and one queued per target, one write at a time;
 *  - I4: base, mirror and task are consistent with the state, including mirror = base while pending;
 *  - I6: a transition that replaces the task's value with a different one asks for a recovery copy;
 *  - §5.5, GitHub's side: a send that replaced a GitHub value records the value main read just
 *    before the write, once, in the transition that settles it (a ghost tracks which writes owe one);
 *    a person's choice may move the base first while a landed write is still unknown, and that
 *    write's copy comes when it settles; no finished write is left without its copy;
 *  - rows record the target's base when made (the review screen's), and the pre-send check reads the
 *    target's own base.
 *
 * At the end of each sequence, I5: two drains (the person takes GitHub's value, or keeps their
 * own, which must then land) each reach clean, in step with GitHub, with no row left. And each
 * (event, state) pair the §2.3 table defines must be reached somewhere.
 *
 * The mutation checks at the end put one known bug in at a time (through the `mutant` switch) and
 * require the checker to fail, so a weakened checker shows up as a failing test.
 */
import { describe, expect, it } from 'vitest'

import { transition, type Outcome, type SyncEvent, type TargetSync } from '@/tasks/sync/fieldSync'
import { afterUnapplied, nextToSend, planChange, settleUnknownUpdate, targetOf, TERMINAL, type Change, type OutboxState, type PlanRow } from '@/tasks/sync/outboxPlan'

/** 3 in the gate; GG_MODELCHECK_DEPTH=4 or more by hand for a deeper search. */
const EXHAUSTIVE_DEPTH = Number(process.env.GG_MODELCHECK_DEPTH ?? 3)
const RANDOM_RUNS = Number(process.env.GG_MODELCHECK_RUNS ?? 20_000)
const RANDOM_LENGTH = 16

type V = string | boolean
interface Target {
  s: TargetSync<V>
  task: V
  gh: V
  /** The last GitHub value the person was shown (the ghost for I2). */
  shown: V
  intent: V
  intentPending: boolean
  /** GitHub's own history of this target's values (issue events, userContentEdits): every real change. */
  history: V[]
}
interface Row {
  seq: number
  /** The ordering target: the field's, or 'create' for a create (it has its own target, §2.3). */
  target: string
  /** The field target in the world that the row belongs to. */
  field: string
  /** A row made while a create is pending waits for it. */
  dependsOn?: number
  /** What main's github.write.status(key) would say: the request reached GitHub, or not (Czar B11). */
  landed?: boolean
  value: V
  state: OutboxState
  /** The target's base when the row was made (for the review screen). */
  base: V
  /** A create row: sendable even while its field target is kept. */
  create?: boolean
  /** The ghost for §5.5: the GitHub value main read before this row's write replaced it. */
  before?: V
  /** Whether that value was recorded. */
  recovered?: boolean
  /** The key the row goes under (main refuses one it has seen), and how often it was claimed. */
  key?: string
  attempts?: number
  /** How many recovery copies of GitHub's replaced value were written for it (§5.5: one). */
  copies?: number
  /** The person's Send again after a review starts a new round: a deliberate second write, not a resend. */
  round?: number
}

/** What main keeps per key (§7.2, §7.6): whether the write landed, and its read before it until acked and dropped. */
interface MainKey {
  seq: number
  round?: number
  landed: boolean
  before?: V
  /** Main itself can't tell whether it landed: its status says 'unknown', and GitHub's value decides. */
  unsure?: boolean
  /** Main says 'sent' but couldn't read the field back (B7). */
  noReadback?: boolean
}
interface World {
  t: Record<string, Target>
  rows: Row[]
  seq: number
  on: boolean
  /** The row being sent: GameGrid's read just before it, main's read, and whether GitHub really changed after main's read (the race). */
  sending?: { seq: number; readGh: V; shownAtRead: V; mainRead?: V; historyAtMainRead?: number; raced?: boolean }
  /** A create not yet landed: its field has no issue on GitHub, so GitHub edits, passes and choices on it wait. */
  pendingCreate?: number
  /** The task isn't linked yet: edits are local, and a create (T24) links it. */
  unlinked?: boolean
  /** Main's key store. */
  main?: Record<string, MainKey>
  /** The link went by a path that left rows behind (sendRefusal is the last guard). */
  gone?: boolean
}

type Ev =
  | { k: 'edit'; target: string; v: V; name?: string }
  | { k: 'edit-kept'; target: string; v: V; yes: boolean }
  | { k: 'stale-save'; target: string }
  | { k: 'gh'; target: string; v: V }
  | { k: 'create'; keepDifferent: boolean }
  | { k: 'start' }
  | { k: 'main-read' }
  | { k: 'result'; how: 'applied' | 'not-applied' | 'failed' | 'unknown-landed' | 'unknown-lost' | 'signed-out' | 'sent-unverified' }
  | { k: 'pass' }
  | { k: 'keep-mine'; target: string }
  | { k: 'take-github'; target: string }
  | { k: 'keep-local'; target: string }
  | { k: 'decide-later'; target: string }
  | { k: 'sync-again'; target: string }
  | { k: 'restart'; landed: boolean }
  | { k: 'review-send' }
  | { k: 'turn-off' }
  | { k: 'turn-on' }
  | { k: 'link'; target: string; replace: boolean }
  | { k: 'link-gone' }

const eq = (a: V, b: V) => a === b
const empty = (v: V) => v === '' || v === false
const stats = { checks: 0, races: 0, quietRaces: 0, holds: 0, refusals: 0, rotations: 0, statusSettled: 0 }
/** Whether the current sequence began with nothing sending: its races are counted apart, to show how rare the window is. */
let quietStart = true
const reached = new Set<string>()

class Violation extends Error {}
function check(ok: boolean, what: string, w: World, trail: Ev[]) {
  stats.checks++
  if (!ok) throw new Violation(`${what}\n  after: ${trail.map((e) => JSON.stringify(e)).join(' → ')}\n  world: ${JSON.stringify(w)}`)
}

/**
 * Known bugs, put in one at a time by the mutation checks. Each is a real bug that the code had, or
 * that a review asked the checker to catch.
 */
type Mutant =
  | 't14-adopt' // T14 silently takes GitHub's value while staying pending
  | 't18-no-base' // Keep mine without base := mirror (revision 4)
  | 't16-no-base' // T16's agreement without base := g (revision 4)
  | 't7-silent' // T7 with a newer edit moves the base to an unseen GitHub value
  | 't26-clean' // T26 on a clean target moves only the mirror
  | 'failed-stuck' // a failed row outside local-pending backs off forever
  | 'race-on-no-op' // the harness counts a GitHub "change" to the same value as the race
  | 'split-send' // nextToSend hands out a second row while one is sending
  | 'row-base' // a superseding row carries the oldest row's base again
  | 'dep-not-applied-blocks' // a create that ended not-applied blocks its dependants
  | 'no-github-recovery' // a send that replaced a GitHub value records nothing
  | 'no-b2-hold' // main writes even though GitHub changed since GameGrid's read
  | 'skip-refusal' // the claim sends a row whose link is gone (no sendRefusal)
  | 'ack-before-settle' // main is acked (and drops its copy) before the settle that records it commits
  | 'reuse-key' // a row goes again under the key main already has
  | 'no-presend-check' // the claim doesn't compare GitHub with the base just before sending
  | 'value-settles-sent' // a write main says is 'sent' (but couldn't read back) is settled by GitHub's value
let mutant: Mutant | undefined

function tx(cur: TargetSync<V>, event: SyncEvent<V>, task: V): Outcome<V> {
  const out = transition(cur, event, task, eq)
  switch (mutant) {
    case 't14-adopt':
      if (event.type === 'pass' && cur.state === 'local-pending' && !eq(event.remote, cur.base) && !eq(event.remote, task)) return { next: { ...cur, base: event.remote, mirror: event.remote } }
      break
    case 't18-no-base':
      if (event.type === 'keep-mine' && out.queue) return { ...out, next: { ...out.next, base: cur.base } }
      break
    case 't16-no-base':
      if (event.type === 'pass' && cur.state === 'conflict' && eq(event.remote, task)) return { ...out, next: { ...out.next, base: cur.base } }
      break
    case 't7-silent':
      if (event.type === 'not-applied' && cur.state === 'local-pending' && cur.editSeq !== null && cur.editSeq > event.seq) return { next: { ...cur, base: event.remote, mirror: event.remote }, closeRow: 'not-applied' }
      break
    case 't26-clean':
      if (event.type === 'applied' && cur.state === 'clean') return { ...out, next: { ...cur, mirror: event.value } }
      break
    case 'failed-stuck':
      if (event.type === 'failed' && cur.state !== 'local-pending') return { next: cur }
      break
    case 'no-github-recovery':
      if (event.type === 'applied') return { ...out, recoverGithub: undefined }
      break
  }
  return out
}
function nextToSendM(rows: PlanRow[], now: string) {
  if (mutant === 'split-send') return nextToSend(rows.filter((r) => r.state !== 'sending'), now)
  if (mutant === 'dep-not-applied-blocks') return nextToSend(rows.map((r) => (r.state === 'not-applied' ? { ...r, state: 'discarded' as const } : r)), now)
  return nextToSend(rows, now)
}
function planChangeM(rows: PlanRow[], change: Change) {
  const plan = planChange(rows, change)
  if (mutant !== 'row-base') return plan
  const oldest = rows.filter((r) => r.target === change.target && ['waiting', 'held', 'failed'].includes(r.state)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
  return oldest ? { ...plan, base: oldest.base } : plan
}

const nonTerminal = (r: Row) => !TERMINAL.has(r.state)
const planRows = (w: World): PlanRow[] =>
  w.rows.map((r) => ({ id: r.seq, target: r.target, state: r.state, createdAt: String(r.seq).padStart(6, '0'), nextAttemptAt: r.state === 'failed' ? '0' : null, base: r.base, dependsOn: r.dependsOn ?? null }))

/** One transition on one target, with the bookkeeping every caller needs. */
function run(w: World, name: string, event: SyncEvent<V>, trail: Ev[], rowSeq?: number): Outcome<V> {
  const T = w.t[name]
  reached.add(`${event.type}:${T.s.state}`)
  const baseBefore = T.s.base
  const out = tx(T.s, event, T.task)
  // I6: replacing the task's value with a different one asks for a recovery copy.
  if (out.setTask !== undefined && !eq(out.setTask, T.task)) check(out.recovery === true, 'I6: a replaced task value has a recovery copy', w, trail)
  // §5.5, GitHub's side: the value main read before a write that replaced it is recorded in the
  // same transition that settles the write (and moves the base).
  if (event.type === 'applied' && event.before !== undefined && !eq(event.before, event.value)) {
    check(out.recoverGithub !== undefined && eq(out.recoverGithub.value, event.before), '§5.5: a send that replaced a GitHub value records the value main read, in the same transaction', w, trail)
    const r = w.rows.find((x) => x.seq === event.seq)
    if (r) {
      r.recovered = true
      r.copies = (r.copies ?? 0) + 1
    }
  }
  // The base moving to a sent value means the send is settled: its recovery copy must be there by
  // then. (A person's own choice can move the base to another value first, while a landed write's
  // outcome is still unknown; that write's copy comes when it settles, from main's status.)
  // Only a transition that settles a send (applied) owes the copy then; a person's choice can move the
  // base to the same value while the landed write is still unknown, and its copy comes when it settles.
  if (event.type === 'applied' && !eq(out.next.base, baseBefore)) check(!w.rows.some((r) => r.field === name && r.before !== undefined && !r.recovered && eq(r.value, out.next.base)), "§5.5: GitHub's replaced value is recorded before the base moves to the sent value", w, trail)
  T.s = out.next
  if (out.setTask !== undefined) T.task = out.setTask
  // The person's value is settled the moment it is in step with GitHub; a later GitHub change is
  // then an ordinary incoming one.
  if (T.s.state === 'clean' && eq(T.s.base, T.intent)) T.intentPending = false
  // What the person is shown: GitHub's value whenever a prompt, a choice screen or an applied value
  // shows it, and whenever the target is in step (the task they see then equals GitHub's value).
  // "Shown" counts as seen once on screen (accepted, lead's review). A target that silently takes
  // GitHub's value while staying pending never updates it.
  if (out.setTask !== undefined || ['clean', 'conflict', 'choice-pending', 'kept'].includes(out.next.state)) T.shown = out.next.mirror
  for (const r of w.rows) {
    if (r.field !== name || r.create) continue
    if (out.holdRows && (r.state === 'waiting' || r.state === 'failed')) r.state = 'held'
    if (out.supersedeRows && (r.state === 'waiting' || r.state === 'held' || r.state === 'failed')) r.state = 'superseded'
  }
  const row = w.rows.find((r) => r.seq === rowSeq)
  if (row && out.closeRow) row.state = out.closeRow
  if (row && out.holdForReview) row.state = 'held'
  return out
}

/** A save, a keep-mine or a sync-again: planChange decides the rows, transition the state. */
function queueChange(w: World, name: string, value: V, event: (seq: number, cancels: boolean) => SyncEvent<V>, trail: Ev[], opts: { rebased?: boolean; saves?: boolean } = {}) {
  const T = w.t[name]
  const seq = ++w.seq
  const base = opts.rebased ? T.s.mirror : T.s.base
  const isSet = typeof value === 'boolean'
  const plan = planChangeM(planRows(w), isSet ? { target: name, setOp: value ? 'add' : 'remove', inBase: Boolean(base), base } : { target: name, base, value, equalsBase: eq(value, base) })
  // A dry run first: the save sets the task's value only if the transition takes it.
  const dry = tx(T.s, event(seq, !plan.create), T.task)
  if (opts.saves && !dry.ask && !dry.ignored) T.task = value
  const real = run(w, name, event(seq, !plan.create), trail)
  if (real.queue || (real.next.state === 'clean' && real.supersedeRows)) for (const r of w.rows) if (plan.supersede.includes(r.seq)) r.state = 'superseded'
  if (real.queue && plan.create) {
    // The row records the target's base now, for the review screen; nothing is carried from older rows.
    check(eq(plan.base as V, base), "rows record the target's base when made", w, trail)
    w.rows.push({ seq, target: name, field: name, value, state: 'waiting', base: plan.base as V, ...(w.pendingCreate !== undefined ? { dependsOn: w.pendingCreate } : {}) })
  }
  return real
}

/** T24: a create links the task, through run() so I6 and "shown" apply. */
function createQueued(w: World, keepDifferent: boolean, trail: Ev[]) {
  const T = w.t.title
  const seq = ++w.seq
  w.unlinked = false
  run(w, 'title', { type: 'create-queued', seq, keepDifferent }, trail)
  // The create sends the task's text, or, kept different, another text for the issue.
  w.rows.push({ seq, target: 'create', field: 'title', value: keepDifferent ? 'I' : T.task, state: 'waiting', base: T.s.base, create: true })
  w.pendingCreate = seq
  T.intent = T.task
  T.intentPending = true
}

function settleUnknown(w: World, trail: Ev[]) {
  for (const r of w.rows.filter((x) => x.state === 'unknown')) {
    const T = w.t[r.field]
    const newerRow = w.rows.some((o) => o.target === r.target && o.seq > r.seq && nonTerminal(o))
    const m = w.main?.[r.key ?? `${r.seq}.0`]
    if (!r.create && !m) {
      // Main never saw it (status 'none'): not reached, so it may go again, unless a newer row
      // carries the edit on (sender.ts notReached).
      r.landed = false
      r.state = afterUnapplied(planRows(w).find((p) => p.id === r.seq)!, planRows(w), 'failed') === 'superseded' ? 'superseded' : 'waiting'
      if (r.state === 'waiting') run(w, r.field, { type: 'failed', seq: r.seq }, trail, r.seq)
      continue
    }
    // Main's status(key) answers first (§5.3, B11). Only when main can't say does GitHub's value
    // decide, as the sender's settleByValue does: the model has no ghost here. A create always has
    // main's answer: comparing values would call a landed create "not landed" once a teammate
    // changed the field, and offer to send it again (a duplicate issue).
    const byValue = !r.create && (m!.unsure || (mutant === 'value-settles-sent' && m!.noReadback))
    const landedNow = r.create ? (r.landed ?? eq(T.gh, r.value)) : byValue ? eq(T.gh, r.value) : m!.landed
    const verdict = settleUnknownUpdate({ remoteKnown: true, remoteEqualsSent: landedNow, newerRow })
    // Main's read, when it can't say whether the write landed, is copied whatever the verdict: a
    // teammate's later change can hide that it landed (sender.ts settleByValue).
    if (!r.create && m?.unsure && m.before !== undefined && !r.recovered && verdict !== 'sent') {
      r.recovered = true
      r.copies = (r.copies ?? 0) + 1
    }
    const copy = r.before !== undefined && !r.recovered
    const event: SyncEvent<V> = verdict === 'sent' ? { type: 'applied', seq: r.seq, value: r.value, ...(copy ? { before: r.before } : {}) } : { type: 'unknown-missed', seq: r.seq, newerRow: verdict === 'superseded' }
    if (r.create && verdict !== 'sent') {
      // The create target's own settlement: not landed, so it waits for review (T12 for the create).
      r.state = 'held'
      continue
    }
    run(w, r.field, event, trail, r.seq)
    if (verdict === 'sent') {
      T.shown = r.value // the person's own value, now on GitHub
      if (r.create) w.pendingCreate = undefined
    }
  }
}

function pass(w: World, trail: Ev[]) {
  settleUnknown(w, trail) // settle first, then merge (fourth review)
  if (w.pendingCreate !== undefined) return // nothing on GitHub to read yet
  for (const [name, T] of Object.entries(w.t)) {
    // With two-way off, the read pass updates "shown" too: the task follows GitHub and shows it.
    run(w, name, w.on ? { type: 'pass', remote: T.gh } : { type: 'read-pass', remote: T.gh }, trail)
    check(eq(T.s.mirror, T.gh), 'I2: after a pass the mirror is GitHub', w, trail)
    if (T.s.state === 'clean') check(eq(T.task, T.gh), 'I2: after a pass an in-step task equals GitHub', w, trail)
  }
}

function start(w: World, trail: Ev[]) {
  if (!w.on) return
  const first = nextToSendM(planRows(w), '1')
  if (!first) return
  if (w.sending) {
    // nextToSend must never hand out a second row while one is sending; if it does, the
    // one-write-at-a-time check sees two rows sending.
    w.rows.find((x) => x.seq === first.id)!.state = 'sending'
    return
  }
  if (w.gone) {
    // The claim's sendRefusal: a row whose link went has nowhere safe to go (removal.ts).
    const gone = w.rows.find((x) => x.seq === first.id)!
    if (mutant !== 'skip-refusal') {
      stats.refusals++
      gone.state = 'discarded'
      // Rows waiting for it could never go: they are discarded with it.
      for (const d of w.rows) if (d.dependsOn === gone.seq && !TERMINAL.has(d.state)) d.state = 'discarded'
      return
    }
    check(false, 'sendRefusal: nothing is sent for a link that is gone', w, trail)
  }
  // GameGrid's read just before sending, compared with the base (§5.4): a change becomes the pass.
  if (mutant !== 'no-presend-check') pass(w, trail)
  const next = nextToSendM(planRows(w), '1')
  if (!next || next.id !== first.id) return
  const r = w.rows.find((x) => x.seq === next.id)!
  const T = w.t[r.field]
  if (T.s.state !== 'local-pending' && !r.create) return
  // A row going again after main answered it goes under a new key: main keeps every key (sender.ts).
  r.key ??= `${r.seq}.0`
  if ((r.attempts ?? 0) > 0 && mutant !== 'reuse-key') {
    r.key = `${r.seq}.${r.attempts}`
    stats.rotations++
  }
  r.attempts = (r.attempts ?? 0) + 1
  r.state = 'sending'
  w.sending = { seq: r.seq, readGh: T.gh, shownAtRead: T.shown }
}

/**
 * Main's read just before the write (§7.6 B2). GitHub changed since GameGrid's read: main refuses,
 * nothing is written, and the row ends Held (or superseded, if the target no longer needs it).
 * Returns whether the write may go on.
 */
function mainRead(w: World, trail: Ev[]): boolean {
  const S = w.sending!
  if (S.mainRead !== undefined) return true
  const r = w.rows.find((x) => x.seq === S.seq)!
  const T = w.t[r.field]
  // Main takes the request: a key it has seen is refused, and the sender marks the row unknown.
  w.main ??= {}
  const key = r.key ?? `${r.seq}.0`
  if (w.main[key]) {
    r.state = 'unknown'
    r.landed = w.main[key].landed
    w.sending = undefined
    if (!r.create) run(w, r.field, { type: 'unknown', seq: r.seq }, trail)
    return false
  }
  w.main[key] = { seq: r.seq, round: r.round ?? 0, landed: false }
  if (!eq(T.gh, S.readGh) && mutant !== 'no-b2-hold') {
    stats.holds++
    r.state = afterUnapplied(planRows(w).find((p) => p.id === r.seq)!, planRows(w), 'held')
    w.sending = undefined
    if (!r.create) run(w, r.field, { type: 'failed', seq: r.seq }, trail, r.seq)
    check(r.state === 'held' || r.state === 'superseded', 'B2: a GitHub change between the two reads ends Held, nothing written', w, trail)
    return false
  }
  S.mainRead = T.gh
  S.historyAtMainRead = T.history.length
  return true
}

/** A write lands on GitHub. */
function writes(w: World, r: Row, trail: Ev[]) {
  const T = w.t[r.field]
  const S = w.sending!
  check(S.mainRead !== undefined, 'main reads GitHub just before every write', w, trail)
  // The state before sending was sound, race or not: GameGrid's read found what the person had
  // been shown then (they may have been shown a newer value since), or their own value.
  check(eq(S.readGh, S.shownAtRead) || eq(S.readGh, r.value), 'I2: the check just before sending found only what the person was shown, or their own value', w, trail)
  check(eq(S.mainRead as V, S.readGh), "B2: main writes only when its read matches GameGrid's", w, trail)
  if (S.raced) {
    // The one accepted exception (§5.4): GitHub changed after main's read. The value it overwrites
    // is only in GitHub's own history.
    stats.races++
    if (quietStart) stats.quietRaces++
    check(T.history.length > S.historyAtMainRead!, "the race: GitHub changed after main's read", w, trail)
  } else {
    // By value: an A→B→A change before main's read leaves A, which the person saw; B was replaced by
    // the teammate who made it, not by this write.
    check(eq(T.gh, S.shownAtRead) || eq(T.gh, r.value), 'I2: a write overwrites only what the person was shown, or their own value', w, trail)
  }
  // §5.5's ghost: this write owes a recovery copy of the value main read, if it replaced one.
  if (!r.create && !eq(S.mainRead as V, r.value)) r.before = S.mainRead
  if (!eq(T.gh, r.value)) T.history.push(r.value)
  T.gh = r.value
  r.landed = true
  const m = w.main![r.key ?? `${r.seq}.0`]!
  m.landed = true
  // Main keeps its read until the sender acks after settling; acked first, it may be gone already.
  if (r.before !== undefined && mutant !== 'ack-before-settle') m.before = r.before
  check(Object.values(w.main!).filter((x) => x.seq === r.seq && (x.round ?? 0) === (r.round ?? 0) && x.landed).length <= 1, "a row's change lands at most once, whatever its keys", w, trail)
  if (r.create) w.pendingCreate = undefined // the issue exists now
}

function result(w: World, how: Extract<Ev, { k: 'result' }>['how'], trail: Ev[]) {
  if (!w.sending) return
  const r = w.rows.find((x) => x.seq === w.sending!.seq)!
  const T = w.t[r.field]
  // Outcomes that reached GitHub went through main's read first.
  if ((how === 'applied' || how === 'unknown-landed' || how === 'not-applied' || how === 'sent-unverified') && !mainRead(w, trail)) return
  // A create that GitHub made but dropped some values of: the issue exists, and the title (this
  // model's field) is there, so the field settles as landed; the create row itself ends not-applied,
  // and the rows waiting for it must still go.
  if (r.create && how === 'not-applied') {
    writes(w, r, trail)
    run(w, r.field, { type: 'applied', seq: r.seq, value: r.value }, trail)
    r.state = 'not-applied'
    T.shown = r.value
    w.sending = undefined
    return
  }
  switch (how) {
    case 'applied':
      writes(w, r, trail)
      run(w, r.field, { type: 'applied', seq: r.seq, value: r.value, ...(r.before !== undefined ? { before: r.before } : {}) }, trail, r.seq)
      T.shown = r.value
      break
    case 'not-applied':
      run(w, r.field, { type: 'not-applied', seq: r.seq, remote: T.gh }, trail, r.seq)
      break
    case 'failed':
      r.state = afterUnapplied(planRows(w).find((p) => p.id === r.seq)!, planRows(w), 'failed')
      // A create's failure concerns the create target alone (§2.3): it backs off; the field waits.
      if (!r.create) run(w, r.field, { type: 'failed', seq: r.seq }, trail, r.seq)
      break
    case 'signed-out':
      // Nothing reached GitHub: held for review, or closed if the target no longer needs it (T26).
      r.state = afterUnapplied(planRows(w).find((p) => p.id === r.seq)!, planRows(w), 'held')
      if (!r.create) run(w, r.field, { type: 'failed', seq: r.seq }, trail, r.seq)
      break
    case 'unknown-landed':
      writes(w, r, trail)
      // Main can't tell either (its status says 'unknown'): GitHub's value will decide.
      if (!r.create) w.main![r.key ?? `${r.seq}.0`]!.unsure = true
      r.state = 'unknown'
      if (!r.create) run(w, r.field, { type: 'unknown', seq: r.seq }, trail)
      break
    case 'sent-unverified':
      // Main says 'sent' but couldn't read the field back. A 2xx is sent (B7): settled as applied
      // with the value sent; GitHub's later value is the next pass's (lead's third review).
      writes(w, r, trail)
      if (mutant === 'value-settles-sent' && !r.create) {
        // The bug: left unknown, to be settled by GitHub's value as if main couldn't say.
        w.main![r.key ?? `${r.seq}.0`]!.noReadback = true
        r.state = 'unknown'
        run(w, r.field, { type: 'unknown', seq: r.seq }, trail)
        break
      }
      run(w, r.field, { type: 'applied', seq: r.seq, value: r.value, ...(r.before !== undefined ? { before: r.before } : {}) }, trail, r.seq)
      if (r.state === 'sending') r.state = 'sent'
      T.shown = r.value
      break
    case 'unknown-lost':
      r.state = 'unknown'
      r.landed = false
      if (!r.create) run(w, r.field, { type: 'unknown', seq: r.seq }, trail)
      break
  }
  w.sending = undefined
}

function step(w: World, e: Ev, trail: Ev[]) {
  if (w.gone) {
    // The link is gone: only the sender still acts, and must refuse every row.
    if (e.k === 'start') start(w, trail)
    invariants(w, trail)
    return
  }
  if (e.k === 'link-gone') {
    // A removal that left rows behind, between GameGrid's read and the claim. Removals refuse while a
    // row is sending or unknown (removal.ts), so only then.
    if (!w.sending && !w.unlinked && !w.rows.some((r) => r.state === 'unknown' || r.state === 'sending')) w.gone = true
    invariants(w, trail)
    return
  }
  if (w.unlinked) {
    // Not linked yet: edits are the task's own, and a create (T24) links it.
    if (e.k === 'edit' && w.t[e.target]) w.t[e.target].task = e.v
    else if (e.k === 'create' && w.on) createQueued(w, e.keepDifferent, trail)
    else if (e.k === 'turn-off') w.on = false
    else if (e.k === 'turn-on') w.on = true
    invariants(w, trail)
    return
  }
  const T = 'target' in e ? w.t[e.target] : undefined
  switch (e.k) {
    case 'edit': {
      if (!w.on || !T) break // with two-way off, synced fields are read-only, as in T2
      // For a set element, the person may type another spelling: targetOf folds case.
      const name = e.name ? targetOf('labels', e.name) : e.target
      const out = queueChange(w, name, e.v, (seq, cancels) => ({ type: 'save', value: e.v, seq, cancels }), trail, { saves: true })
      if (!out.ask && !out.ignored) {
        w.t[name].intent = e.v
        w.t[name].intentPending = true
      }
      break
    }
    case 'edit-kept': {
      if (!w.on || !T || T.s.state !== 'kept' || w.pendingCreate !== undefined) break
      if (e.yes) {
        queueChange(w, e.target, e.v, (seq, cancels) => ({ type: 'save', value: e.v, seq, cancels, syncAgain: true }), trail, { rebased: true, saves: true })
      } else {
        run(w, e.target, { type: 'save', value: e.v, seq: ++w.seq, syncAgain: false }, trail)
        T.task = e.v
      }
      T.intent = e.v
      T.intentPending = true
      break
    }
    case 'stale-save':
      if (T) check(run(w, e.target, { type: 'stale-save' }, trail).ask === 'changed-while-editing', 'T3 asks and saves nothing', w, trail)
      break
    case 'gh': {
      if (!T || w.pendingCreate !== undefined) break // no issue on GitHub yet
      const S = w.sending
      const changes = !eq(e.v, T.gh)
      // Only a real change after main's read is the race; a change before it is caught by main (B2).
      if (S && S.mainRead !== undefined && w.rows.find((r) => r.seq === S.seq)?.field === e.target && (changes || mutant === 'race-on-no-op')) S.raced = true
      if (changes) T.history.push(e.v)
      T.gh = e.v
      break
    }
    case 'create':
      break // only an unlinked task is created
    case 'start':
      start(w, trail)
      break
    case 'main-read':
      if (w.sending) mainRead(w, trail)
      break
    case 'result':
      result(w, e.how, trail)
      break
    case 'pass':
      pass(w, trail)
      break
    case 'keep-mine': {
      if (!w.on || !T || w.pendingCreate !== undefined) break
      const v = T.task
      const out = queueChange(w, e.target, v, (seq) => ({ type: 'keep-mine', seq }), trail, { rebased: true })
      if (!out.ignored) {
        T.intent = v
        T.intentPending = true
      }
      break
    }
    case 'take-github': {
      if (!w.on || !T || w.pendingCreate !== undefined) break
      const out = run(w, e.target, { type: 'take-github' }, trail)
      if (!out.ignored) T.intentPending = false
      break
    }
    case 'keep-local': {
      if (!w.on || !T || w.pendingCreate !== undefined) break
      if (!run(w, e.target, { type: 'keep-local' }, trail).ignored) {
        T.intent = T.task
        T.intentPending = true
      }
      break
    }
    case 'decide-later':
      if (w.on && T) run(w, e.target, { type: 'decide-later' }, trail)
      break
    case 'sync-again': {
      if (!w.on || !T || T.s.state !== 'kept' || w.pendingCreate !== undefined) break
      const v = T.task
      queueChange(w, e.target, v, (seq, cancels) => ({ type: 'save', value: v, seq, cancels, syncAgain: true }), trail, { rebased: true })
      T.intent = v
      T.intentPending = true
      break
    }
    case 'restart': {
      if (w.sending) {
        const r = w.rows.find((x) => x.seq === w.sending!.seq)!
        // GameGrid stopped mid-send. Main carries on: it writes (landed) or not; if it held the row
        // (B2), nothing landed and the row is settled already.
        if (e.landed && mainRead(w, trail)) writes(w, r, trail)
        if (w.sending) {
          // Start-up (sender.ts settleInFlight): main's status(key) settles the row.
          stats.statusSettled++
          const m = w.main?.[r.key ?? `${r.seq}.0`]
          const R = w.t[r.field]
          w.sending = undefined
          if (m?.landed) {
            // 'sent', with main's read if it still has it: the copy is written as the row settles.
            if (r.create) {
              run(w, r.field, { type: 'applied', seq: r.seq, value: r.value }, trail)
              r.state = 'sent'
            } else run(w, r.field, { type: 'applied', seq: r.seq, value: r.value, ...(m.before !== undefined ? { before: m.before } : {}) }, trail, r.seq)
            if (r.state === 'sending') r.state = 'sent'
            R.shown = r.value
          } else {
            // 'none' or 'not_sent': nothing reached GitHub. The row may go again (under a new key),
            // unless a newer row for its target exists: then it is superseded, never sent after it.
            // As any unsent outcome, the target takes 'failed': outside local-pending that closes the row.
            r.landed = false
            r.state = afterUnapplied(planRows(w).find((p) => p.id === r.seq)!, planRows(w), 'failed') === 'superseded' ? 'superseded' : 'waiting'
            if (!r.create && r.state === 'waiting') run(w, r.field, { type: 'failed', seq: r.seq }, trail, r.seq)
          }
        }
      }
      for (const name of Object.keys(w.t)) run(w, name, { type: 'startup', hasRow: w.rows.some((r) => r.field === name && nonTerminal(r)) }, trail)
      break
    }
    case 'review-send': {
      if (!w.on) break
      // The person reviews a held row of a pending target, or a held create (a create has its own target, §2.3).
      const r = w.rows.find((x) => x.state === 'held' && (w.t[x.field].s.state === 'local-pending' || x.create))
      if (r) {
        r.state = 'waiting'
        r.round = (r.round ?? 0) + 1 // the person decided to send it again: a new write, with its own copy
        r.before = undefined
        r.recovered = undefined
        r.copies = 0
      }
      break
    }
    case 'turn-off':
      if (!w.on) break
      w.on = false
      for (const name of Object.keys(w.t)) run(w, name, { type: 'turn-off' }, trail)
      break
    case 'turn-on':
      if (w.on) break
      w.on = true
      settleUnknown(w, trail) // turning on reads first, and settles before it merges
      for (const [name, X] of Object.entries(w.t)) run(w, name, { type: 'turn-on', remote: X.gh, empty }, trail)
      break
    case 'link': {
      // Link, Import (replace) or Relink (compare) of a task with nothing waiting (T29).
      if (!w.on || !T || w.pendingCreate !== undefined || w.rows.some((r) => r.field === e.target && nonTerminal(r))) break
      run(w, e.target, { type: 'link', remote: T.gh, replace: e.replace, empty }, trail)
      if (e.replace) T.intentPending = false // the person chose to replace, after the preview
      break
    }
  }
  for (const X of Object.values(w.t)) if (X.s.state === 'clean' && eq(X.s.base, X.intent)) X.intentPending = false
  invariants(w, trail)
}

function invariants(w: World, trail: Ev[]) {
  check(w.rows.filter((r) => r.state === 'sending').length <= (w.sending ? 1 : 0), 'I3: one write at a time', w, trail)
  check(!w.rows.some((r) => r.before !== undefined && !r.recovered && TERMINAL.has(r.state)), "§5.5: no finished write leaves GitHub's replaced value unrecorded", w, trail)
  check(!w.rows.some((r) => (r.copies ?? 0) > 1), "§5.5: GitHub's replaced value is copied once per write", w, trail)
  // B7: a write main says reached GitHub (in this round) is never shown as not sent.
  const sureLanded = (r: Row) => Object.values(w.main ?? {}).some((m) => m.seq === r.seq && (m.round ?? 0) === (r.round ?? 0) && m.landed && !m.unsure)
  check(!w.rows.some((r) => !r.create && sureLanded(r) && ['held', 'superseded', 'waiting', 'failed'].includes(r.state)), 'B7: a write main says reached GitHub is never shown as not sent', w, trail)
  if (w.unlinked || w.gone) return // a task not yet linked has no sync state to check
  for (const [name, T] of Object.entries(w.t)) {
    check(!T.intentPending || eq(T.task, T.intent), "I1: a person's value is never overwritten without a choice", w, trail)
    const mine = w.rows.filter((r) => r.field === name)
    for (const key of new Set(mine.map((r) => r.target))) {
      const of = mine.filter((r) => r.target === key)
      check(of.filter((r) => r.state === 'sending' || r.state === 'unknown').length <= 1, 'I3: at most one row in flight per target', w, trail)
      check(of.filter((r) => r.state === 'waiting' || r.state === 'held' || r.state === 'failed').length <= 1, 'I3: at most one row queued per target', w, trail)
    }
    switch (T.s.state) {
      case 'clean':
        check(eq(T.task, T.s.base) && eq(T.s.base, T.s.mirror), 'I4: clean means task = base = mirror', w, trail)
        break
      case 'local-pending':
        check(mine.some(nonTerminal), 'I4: local-pending has a row', w, trail)
        check(eq(T.s.mirror, T.s.base), 'I4: a pending target has mirror = base', w, trail)
        break
      default:
        check(!mine.some((r) => !r.create && (r.state === 'waiting' || r.state === 'failed')), 'I4: a target waiting on the person sends nothing', w, trail)
    }
  }
}

/** I5: from any world, a way back to clean. */
function drain(w0: World, trail: Ev[], keepMine: boolean) {
  const w = structuredClone(w0)
  const t = [...trail, { k: keepMine ? 'drain-keep-mine' : 'drain-take-github' } as unknown as Ev]
  if (w.gone) {
    // With two-way off nothing is sent, so the rows wait; turned on, the sender refuses each one.
    w.on = true
    for (let i = 0; i < 4; i++) step(w, { k: 'start' }, t)
    // sendRefusal's guarantee is that nothing goes: every row the sender could pick ends discarded.
    // A row held, or waiting behind a held one, is never picked; clearing those is the removal
    // step's job (removal.ts discards them all), which the raw removal modelled here skips.
    const blocked = (r: Row) => r.dependsOn !== undefined && ['held', 'waiting', 'failed'].includes(w.rows.find((d) => d.seq === r.dependsOn)?.state ?? '')
    check(!w.rows.some((r) => r.state === 'sending' || ((r.state === 'waiting' || r.state === 'failed') && !blocked(r))), 'sendRefusal: every row the sender could pick for a link that is gone ends discarded, none sent', w, t)
    return
  }
  if (w.sending) step(w, { k: 'result', how: 'applied' }, t)
  if (!w.on) step(w, { k: 'turn-on' }, t)
  if (w.unlinked) step(w, { k: 'create', keepDifferent: false }, t)
  // A value the person keeps must reach GitHub, unless it already did (a row carrying it landed) and
  // a teammate changed it after: that later change is an ordinary incoming one.
  const landed = (n: string, v: V) => w.rows.some((r) => r.field === n && r.landed && eq(r.value, v))
  const wanted = Object.fromEntries(Object.entries(w.t).map(([n, T]) => [n, T.intentPending && !landed(n, T.intent) ? T.intent : undefined]))
  for (let i = 0; i < 16; i++) {
    step(w, { k: 'pass' }, t)
    for (const [name, T] of Object.entries(w.t)) {
      if (T.s.state === 'conflict' || (T.s.state === 'choice-pending' && T.s.reason !== 'not-applied')) step(w, keepMine ? { k: 'keep-mine', target: name } : { k: 'take-github', target: name }, t)
      else if (T.s.state === 'choice-pending') step(w, keepMine ? { k: 'keep-local', target: name } : { k: 'take-github', target: name }, t)
      else if (T.s.state === 'kept' && !w.rows.some((r) => r.field === name && nonTerminal(r))) step(w, keepMine ? { k: 'sync-again', target: name } : { k: 'take-github', target: name }, t)
    }
    step(w, { k: 'review-send' }, t)
    step(w, { k: 'start' }, t)
    if (w.sending) step(w, { k: 'result', how: 'applied' }, t)
    const done = Object.values(w.t).every((T) => T.s.state === 'clean') && !w.rows.some(nonTerminal)
    if (done) break
  }
  step(w, { k: 'pass' }, t)
  for (const [name, T] of Object.entries(w.t)) {
    check(T.s.state === 'clean', `I5: a way back to clean (${name})`, w, t)
    check(eq(T.task, T.gh), `I5: in step with GitHub at the end (${name})`, w, t)
    if (keepMine && wanted[name] !== undefined) check(eq(T.gh, wanted[name] as V), `I5: a person who keeps their value gets it onto GitHub (${name})`, w, t)
  }
  check(!w.rows.some(nonTerminal), 'I5: no row left', w, t)
}

const target = (base: V, over: Partial<Target> = {}): Target => ({ s: { state: 'clean', editSeq: null, base, mirror: base }, task: base, gh: base, shown: base, intent: base, intentPending: false, history: [base], ...over })

/**
 * A starting world reached by real steps, every invariant checked on the way. Used to start the
 * exhaustive search inside the race window: since it opens only after main's read, a bug in it takes
 * five to seven events, past the exhaustive depth.
 */
function via(w: World, evs: Ev[]): World {
  evs.forEach((e, i) => step(w, e, evs.slice(0, i + 1)))
  return w
}

/**
 * Starting worlds: an ordinary linked field; the same with a row sending after main's read, and with
 * a newer edit queued behind it; an unlinked task (created mid-sequence); a create sent as the task
 * has it; a create with a kept-different field.
 */
function fieldStarts(): World[] {
  const linkedW = (): World => ({ t: { title: target('O') }, rows: [], seq: 0, on: true })
  const linked = linkedW()
  const inFlight = via(linkedW(), [{ k: 'edit', target: 'title', v: 'A' }, { k: 'start' }, { k: 'main-read' }])
  const inFlightQueued = via(linkedW(), [{ k: 'edit', target: 'title', v: 'A' }, { k: 'start' }, { k: 'main-read' }, { k: 'edit', target: 'title', v: 'B' }])
  const unlinked = (task: V): World => ({ t: { title: target('', { task }) }, rows: [], seq: 0, on: true, unlinked: true })
  const created = (keepDifferent: boolean) => {
    const w = unlinked('A')
    createQueued(w, keepDifferent, [])
    return w
  }
  return [linked, inFlight, inFlightQueued, unlinked(''), created(false), created(true)]
}

const RESULTS = ['applied', 'not-applied', 'failed', 'unknown-landed', 'unknown-lost', 'signed-out', 'sent-unverified'] as const

function fieldEvents(): Ev[] {
  const t = 'title'
  return [
    ...['A', 'B', 'G', 'O'].map((v) => ({ k: 'edit', target: t, v }) as Ev),
    { k: 'edit-kept', target: t, v: 'B', yes: true },
    { k: 'edit-kept', target: t, v: 'G', yes: false },
    { k: 'stale-save', target: t },
    ...['G', 'A', 'B', 'O'].map((v) => ({ k: 'gh', target: t, v }) as Ev),
    { k: 'create', keepDifferent: false },
    { k: 'create', keepDifferent: true },
    { k: 'start' },
    { k: 'main-read' },
    ...RESULTS.map((how) => ({ k: 'result', how }) as Ev),
    { k: 'pass' },
    { k: 'keep-mine', target: t },
    { k: 'take-github', target: t },
    { k: 'keep-local', target: t },
    { k: 'decide-later', target: t },
    { k: 'sync-again', target: t },
    { k: 'restart', landed: true },
    { k: 'restart', landed: false },
    { k: 'review-send' },
    { k: 'turn-off' },
    { k: 'turn-on' },
    { k: 'link', target: t, replace: true },
    { k: 'link', target: t, replace: false },
    { k: 'link-gone' },
  ]
}

/** Two label elements through the real set path: targetOf folds case, planChange gets setOp and inBase. */
function setStarts(): World[] {
  const linked = (): World => ({ t: { [targetOf('labels', 'bug')]: target(true), [targetOf('labels', 'art')]: target(false) }, rows: [], seq: 0, on: true })
  return [linked(), via(linked(), [{ k: 'edit', target: targetOf('labels', 'bug'), v: false, name: 'BUG' }, { k: 'start' }, { k: 'main-read' }])]
}

function setEvents(): Ev[] {
  const bug = targetOf('labels', 'bug')
  const art = targetOf('labels', 'art')
  return [
    { k: 'edit', target: bug, v: false, name: 'Bug' },
    { k: 'edit', target: bug, v: true, name: 'bug' },
    { k: 'edit', target: art, v: true, name: 'ART' },
    { k: 'edit', target: art, v: false, name: 'art' },
    { k: 'edit-kept', target: bug, v: false, yes: true },
    { k: 'edit-kept', target: art, v: true, yes: false },
    { k: 'stale-save', target: bug },
    ...[bug, art].flatMap((x) => [true, false].map((v) => ({ k: 'gh', target: x, v }) as Ev)),
    { k: 'start' },
    { k: 'main-read' },
    ...RESULTS.map((how) => ({ k: 'result', how }) as Ev),
    { k: 'pass' },
    { k: 'keep-mine', target: bug },
    { k: 'keep-mine', target: art },
    { k: 'keep-local', target: bug },
    { k: 'take-github', target: art },
    { k: 'take-github', target: bug },
    { k: 'decide-later', target: bug },
    { k: 'decide-later', target: art },
    { k: 'sync-again', target: bug },
    { k: 'restart', landed: true },
    { k: 'restart', landed: false },
    { k: 'review-send' },
    { k: 'turn-off' },
    { k: 'turn-on' },
    { k: 'link', target: bug, replace: true },
    { k: 'link', target: art, replace: false },
    { k: 'link-gone' },
  ]
}

function explore(starts: World[], events: Ev[], opts: { depth: number; runs: number } = { depth: EXHAUSTIVE_DEPTH, runs: RANDOM_RUNS }) {
  let sequences = 0
  const visit = (w: World, trail: Ev[], depth: number) => {
    drain(w, trail, false)
    drain(w, trail, true)
    sequences++
    if (depth === opts.depth) return
    for (const e of events) {
      const next = structuredClone(w)
      const t = [...trail, e]
      step(next, e, t)
      visit(next, t, depth + 1)
    }
  }
  for (const s of starts) {
    quietStart = !s.sending
    visit(structuredClone(s), [], 0)
  }
  let seed = 0x9e3779b9
  const rand = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 0x100000000
  }
  // The send cycle's events are weighted up: since the race window opens only after main's read, a
  // bug inside it takes five to seven events in the right order (edit, start, main-read, a GitHub
  // change, a choice, a result), which a uniform walk rarely finds.
  const weighted = events.flatMap((e) => (['start', 'main-read', 'result', 'gh'].includes(e.k) ? [e, e, e] : [e]))
  for (let r = 0; r < opts.runs; r++) {
    const w = structuredClone(starts[r % starts.length])
    quietStart = !w.sending
    const trail: Ev[] = []
    for (let i = 0; i < RANDOM_LENGTH; i++) {
      const e = weighted[Math.floor(rand() * weighted.length)]
      trail.push(e)
      step(w, e, trail)
    }
    drain(w, trail, false)
    drain(w, trail, true)
    sequences++
  }
  return sequences
}

/** The (event, state) pairs the §2.3 table defines, each of which must be reached. */
const REQUIRED = [
  'save:clean',
  'save:local-pending',
  'save:conflict',
  'save:choice-pending',
  'save:kept',
  'stale-save:clean',
  'applied:local-pending',
  'applied:kept',
  'not-applied:local-pending',
  'failed:local-pending',
  'unknown:local-pending',
  'unknown-missed:local-pending',
  'pass:clean',
  'pass:local-pending',
  'pass:conflict',
  'pass:choice-pending',
  'pass:kept',
  'read-pass:clean',
  'read-pass:local-pending',
  'keep-mine:conflict',
  'take-github:conflict',
  'take-github:choice-pending',
  'take-github:kept',
  'decide-later:conflict',
  'keep-local:choice-pending',
  'turn-on:clean',
  'turn-on:local-pending',
  'turn-off:local-pending',
  'link:clean',
  'create-queued:clean',
  'startup:clean',
  'startup:local-pending',
]
/** The set has no create: an element is added to an issue that exists. */
const SET_REQUIRED = REQUIRED.filter((p) => !['create-queued:clean', 'applied:kept'].includes(p))

function measured(name: string, starts: () => World[], events: () => Ev[], required: string[]) {
  Object.assign(stats, { checks: 0, races: 0, quietRaces: 0, holds: 0, refusals: 0, rotations: 0, statusSettled: 0 })
  reached.clear()
  const n = explore(starts(), events())
  console.log(`[modelcheck] ${name}: ${n} sequences, ${stats.checks} invariant checks, ${stats.races} writes in the race window (${stats.quietRaces} from a start with nothing sending), ${stats.holds} B2 holds, ${stats.refusals} refusals, ${stats.rotations} key rotations, ${stats.statusSettled} start-up settlements, ${reached.size} (event, state) pairs reached`)
  expect(required.filter((r) => !reached.has(r)), 'every (event, state) pair of the table is reached').toEqual([])
  expect(stats.races, 'the race is reached, and only there is an unseen value overwritten').toBeGreaterThan(0)
  expect(stats.quietRaces, 'the race is reached from a quiet start too').toBeGreaterThan(0)
  expect(stats.holds, "main's hold (B2) is reached").toBeGreaterThan(0)
  expect(stats.refusals, 'the claim refuses a row whose link is gone').toBeGreaterThan(0)
  expect(stats.rotations, 'a retry goes under a new key').toBeGreaterThan(0)
  expect(stats.statusSettled, 'start-up settles a row through status(key)').toBeGreaterThan(0)
  return n
}

describe('the model checker', () => {
  it('a field, from a linked task and from an unlinked one that a create links: every invariant after every step', () => {
    expect(measured('field', fieldStarts, fieldEvents, REQUIRED)).toBeGreaterThan(50_000)
  }, 600_000)
  it('two label elements through the real set path, with case folding: the same', () => {
    expect(measured('set', setStarts, setEvents, SET_REQUIRED)).toBeGreaterThan(20_000)
  }, 600_000)
})

describe('mutation checks: each known bug, put in on its own, fails the checker', () => {
  const cases: [Mutant, RegExp, 'field' | 'set'][] = [
    ['t14-adopt', /^I2: /, 'field'],
    ['t18-no-base', /^I4: a pending target has mirror = base/, 'field'],
    ['t16-no-base', /^I4: clean means task = base = mirror/, 'field'],
    ['t7-silent', /^I2: /, 'field'],
    ['t26-clean', /^I4: clean means task = base = mirror/, 'field'],
    ['failed-stuck', /^I[45]: /, 'field'],
    ['race-on-no-op', /^the race: GitHub changed after main's read/, 'field'],
    ['split-send', /^I3: one write at a time/, 'field'],
    ['row-base', /^rows record the target's base when made/, 'field'],
    ['dep-not-applied-blocks', /^I5: /, 'field'],
    ['no-github-recovery', /^§5\.5: a send that replaced a GitHub value records/, 'field'],
    ['no-b2-hold', /^B2: main writes only when its read matches/, 'field'],
    ['skip-refusal', /^sendRefusal: nothing is sent for a link that is gone/, 'field'],
    ['ack-before-settle', /^§5\.5: /, 'field'],
    ['reuse-key', /^I5: /, 'field'],
    ['no-presend-check', /^I2: /, 'field'],
    ['value-settles-sent', /^B7: a write main says reached GitHub is never shown as not sent|^§5\.5: /, 'field'],
    ['t14-adopt', /^I2: /, 'set'],
    // No 't26-clean' for the set: one element is present or not, so GitHub can't hold a third value
    // that differs from both the base and the person's; T26 on a clean element always gets the value
    // it has already, and the bug can't show there.
    ['race-on-no-op', /^the race: GitHub changed after main's read/, 'set'],
  ]
  for (const [m, expected, world] of cases) {
    it(`${m} (${world})`, () => {
      mutant = m
      try {
        const [starts, events] = world === 'field' ? [fieldStarts, fieldEvents] : [setStarts, setEvents]
        let caught: unknown
        try {
          explore(starts(), events(), { depth: 3, runs: 20_000 })
        } catch (e) {
          caught = e
        }
        expect(caught, 'the checker fails').toBeInstanceOf(Violation)
        expect((caught as Error).message).toMatch(expected)
      } finally {
        mutant = undefined
      }
    }, 600_000)
  }
})
