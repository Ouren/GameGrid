/**
 * A model checker for two-way sync's per-target states (docs/integrations/github-two-way-sync.md
 * §2.3) and the outbox's order (§5.2, §5.3). Asked for in the fourth review, extended after the
 * lead's review of the checker itself.
 *
 * It explores event sequences over a small world through the pure transition() and outboxPlan
 * functions. The world has targets, each with its task value, GitHub's value and its sync state,
 * plus outbox rows. It runs over one field, and over two label elements through the real set path
 * with case folding. Starting worlds include an ordinary linked field and creates, with and without
 * a kept-different field.
 *
 * Sending is split: `start` does the read just before sending and marks the row sending; results
 * come as separate events. Edits, GitHub changes, passes, turning off and restarts can all happen
 * in between. A GitHub change while a row is sending is the race (§5.4), the one accepted way a
 * value nobody saw is overwritten. It is counted.
 *
 * After every step:
 *  - I1: no person's value is overwritten without a choice;
 *  - I2: a pass leaves mirror = GitHub, and an in-step task = GitHub; a write overwrites only the
 *    value the person was last shown, or their own (a ghost tracks "shown"), except in the race;
 *  - I3: at most one row in flight (sending or unknown) and one queued per target;
 *  - I4: base, mirror and task are consistent with the state, including mirror = base while pending;
 *  - I6: a transition that replaces the task's value with a different one asks for a recovery copy (§5.5);
 *  - rows record the target's base when made (the review screen's), and the pre-send check reads the
 *    target's own base.
 *
 * At the end of each sequence, I5: two drains (the person takes GitHub's value, or keeps their
 * own, which must then land) each reach clean, in step with GitHub, with no row left. And each
 * (event, state) pair the §2.3 table defines must be reached somewhere.
 */
import { describe, expect, it } from 'vitest'

import { transition, type Outcome, type SyncEvent, type TargetSync } from '@/tasks/sync/fieldSync'
import { afterUnapplied, nextToSend, planChange, settleUnknownUpdate, targetOf, TERMINAL, type OutboxState, type PlanRow } from '@/tasks/sync/outboxPlan'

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
}
interface World {
  t: Record<string, Target>
  rows: Row[]
  seq: number
  on: boolean
  /** The row being sent: GitHub's value at the read just before it, and whether GitHub changed since (the race). */
  sending?: { seq: number; readGh: V; race?: boolean }
  /** A create not yet landed: its field has no issue on GitHub, so GitHub edits, passes and choices on it wait. */
  pendingCreate?: number
}

type Ev =
  | { k: 'edit'; target: string; v: V; name?: string }
  | { k: 'edit-kept'; target: string; v: V; yes: boolean }
  | { k: 'stale-save'; target: string }
  | { k: 'gh'; target: string; v: V }
  | { k: 'start' }
  | { k: 'result'; how: 'applied' | 'not-applied' | 'failed' | 'unknown-landed' | 'unknown-lost' | 'signed-out' }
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

const eq = (a: V, b: V) => a === b
const empty = (v: V) => v === '' || v === false
const stats = { checks: 0, races: 0 }
const reached = new Set<string>()

class Violation extends Error {}
function check(ok: boolean, what: string, w: World, trail: Ev[]) {
  stats.checks++
  if (!ok) throw new Violation(`${what}\n  after: ${trail.map((e) => JSON.stringify(e)).join(' → ')}\n  world: ${JSON.stringify(w)}`)
}

const nonTerminal = (r: Row) => !TERMINAL.has(r.state)
const planRows = (w: World): PlanRow[] =>
  w.rows.map((r) => ({ id: r.seq, target: r.target, state: r.state, createdAt: String(r.seq).padStart(6, '0'), nextAttemptAt: r.state === 'failed' ? '0' : null, base: r.base, dependsOn: r.dependsOn ?? null }))

/** One transition on one target, with the bookkeeping every caller needs. */
function run(w: World, name: string, event: SyncEvent<V>, trail: Ev[], rowSeq?: number): Outcome<V> {
  const T = w.t[name]
  reached.add(`${event.type}:${T.s.state}`)
  const out = transition(T.s, event, T.task, eq)
  // I6: replacing the task's value with a different one asks for a recovery copy.
  if (out.setTask !== undefined && !eq(out.setTask, T.task)) check(out.recovery === true, 'I6: a replaced task value has a recovery copy', w, trail)
  T.s = out.next
  if (out.setTask !== undefined) T.task = out.setTask
  // The person's value is settled the moment it is in step with GitHub; a later GitHub change is
  // then an ordinary incoming one.
  if (T.s.state === 'clean' && eq(T.s.base, T.intent)) T.intentPending = false
  // What the person is shown: GitHub's value whenever a prompt, a choice screen or an applied value
  // shows it, and whenever the target is in step (the task they see then equals GitHub's value).
  // A target that silently takes GitHub's value while staying pending never updates it.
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
  const plan = planChange(planRows(w), isSet ? { target: name, setOp: value ? 'add' : 'remove', inBase: Boolean(base), base } : { target: name, base, value, equalsBase: eq(value, base) })
  // A dry run first: the save sets the task's value only if the transition takes it.
  const dry = transition(T.s, event(seq, !plan.create), T.task, eq)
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

function settleUnknown(w: World, trail: Ev[]) {
  for (const r of w.rows.filter((x) => x.state === 'unknown')) {
    const T = w.t[r.field]
    const newerRow = w.rows.some((o) => o.target === r.target && o.seq > r.seq && nonTerminal(o))
    // Main's status(key) answers first (§7.6, B11); reading GitHub is only the fallback. Comparing
    // values alone would call a landed create "not landed" once a teammate changed the field, and
    // offer to send it again: a duplicate issue (found by the model checker after its review).
    const landedNow = r.landed ?? eq(T.gh, r.value)
    const verdict = settleUnknownUpdate({ remoteKnown: true, remoteEqualsSent: landedNow, newerRow })
    const event: SyncEvent<V> = verdict === 'sent' ? { type: 'applied', seq: r.seq, value: r.value } : { type: 'unknown-missed', seq: r.seq, newerRow: verdict === 'superseded' }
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
    run(w, name, w.on ? { type: 'pass', remote: T.gh } : { type: 'read-pass', remote: T.gh }, trail)
    check(eq(T.s.mirror, T.gh), 'I2: after a pass the mirror is GitHub', w, trail)
    if (T.s.state === 'clean') check(eq(T.task, T.gh), 'I2: after a pass an in-step task equals GitHub', w, trail)
  }
}

function start(w: World, trail: Ev[]) {
  if (!w.on) return
  const first = nextToSend(planRows(w), '1')
  if (!first) return
  if (w.sending) {
    // nextToSend must never hand out a second row while one is sending; if it does, the
    // one-write-at-a-time check below sees two rows sending.
    w.rows.find((x) => x.seq === first.id)!.state = 'sending'
    return
  }
  pass(w, trail) // the read just before sending (§5.4)
  const next = nextToSend(planRows(w), '1')
  if (!next || next.id !== first.id) return
  const r = w.rows.find((x) => x.seq === next.id)!
  const T = w.t[r.field]
  if (T.s.state !== 'local-pending' && !r.create) return
  r.state = 'sending'
  w.sending = { seq: r.seq, readGh: T.gh }
}

/** I2 at the moment of a write: GitHub's value then is what the person was shown, or their own; else it is the race. */
function writes(w: World, r: Row, trail: Ev[]) {
  const T = w.t[r.field]
  // Any GitHub change to the target while its row was sending is the race, even one changed back
  // (A→B→A): main can't tell either.
  const race = Boolean(w.sending!.race) || !eq(T.gh, w.sending!.readGh)
  if (race) stats.races++
  else check(eq(T.gh, T.shown) || eq(T.gh, r.value), 'I2: a write overwrites only what the person was shown, or their own value', w, trail)
  T.gh = r.value
  r.landed = true
  if (r.create) w.pendingCreate = undefined // the issue exists now
}

function result(w: World, how0: Extract<Ev, { k: 'result' }>['how'], trail: Ev[]) {
  if (!w.sending) return
  const r = w.rows.find((x) => x.seq === w.sending!.seq)!
  const T = w.t[r.field]
  // A create that GitHub made but dropped some values of: the issue exists, and the title (this
  // model's field) is there, so the field settles as landed; the create row itself ends not-applied,
  // and the rows waiting for it must still go.
  if (r.create && how0 === 'not-applied') {
    writes(w, r, trail)
    run(w, r.field, { type: 'applied', seq: r.seq, value: r.value }, trail)
    r.state = 'not-applied'
    T.shown = r.value
    w.sending = undefined
    return
  }
  const how = how0
  switch (how) {
    case 'applied':
      writes(w, r, trail)
      run(w, r.field, { type: 'applied', seq: r.seq, value: r.value }, trail, r.seq)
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
      r.state = 'unknown'
      if (!r.create) run(w, r.field, { type: 'unknown', seq: r.seq }, trail)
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
    case 'gh':
      if (!T || w.pendingCreate !== undefined) break // no issue on GitHub yet
      T.gh = e.v
      if (w.sending && w.rows.find((r) => r.seq === w.sending!.seq)?.field === e.target) w.sending.race = true
      break
    case 'start':
      start(w, trail)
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
        if (e.landed) writes(w, r, trail)
        else r.landed = false
        r.state = 'unknown' // T25: a row left sending is unknown at start-up, never resent blindly
        w.sending = undefined
      }
      for (const name of Object.keys(w.t)) run(w, name, { type: 'startup', hasRow: w.rows.some((r) => r.field === name && nonTerminal(r)) }, trail)
      break
    }
    case 'review-send': {
      if (!w.on) break
      // The person reviews a held row of a pending target, or a held create (a create has its own target, §2.3).
      const r = w.rows.find((x) => x.state === 'held' && (w.t[x.field].s.state === 'local-pending' || x.create))
      if (r) r.state = 'waiting'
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
  check(w.rows.filter((r) => r.state === 'sending').length <= (w.sending ? 1 : 0), 'I3: one write at a time', w, trail)
}

/** I5: from any world, a way back to clean. */
function drain(w0: World, trail: Ev[], keepMine: boolean) {
  const w = structuredClone(w0)
  const t = [...trail, { k: keepMine ? 'drain-keep-mine' : 'drain-take-github' } as unknown as Ev]
  if (w.sending) step(w, { k: 'result', how: 'applied' }, t)
  if (!w.on) step(w, { k: 'turn-on' }, t)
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

const target = (base: V, over: Partial<Target> = {}): Target => ({ s: { state: 'clean', editSeq: null, base, mirror: base }, task: base, gh: base, shown: base, intent: base, intentPending: false, ...over })

/** Starting worlds: an ordinary linked field; a create sent as the task has it; a create with a kept-different field. */
function fieldStarts(): World[] {
  const linked: World = { t: { title: target('O') }, rows: [], seq: 0, on: true }
  const create = (keepDifferent: boolean): World => {
    const w: World = { t: { title: target('') }, rows: [], seq: 0, on: true }
    const T = w.t.title
    T.task = 'A'
    T.intent = 'A'
    T.intentPending = true
    reached.add('create-queued:clean')
    T.s = transition(T.s, { type: 'create-queued', seq: 1, keepDifferent }, T.task, eq).next
    // The create sends the task's text, or, kept different, another text for the issue.
    w.rows.push({ seq: 1, target: 'create', field: 'title', value: keepDifferent ? 'I' : 'A', state: 'waiting', base: '', create: true })
    w.seq = 1
    w.pendingCreate = 1
    return w
  }
  return [linked, create(false), create(true)]
}

function fieldEvents(): Ev[] {
  const t = 'title'
  return [
    ...['A', 'B', 'G', 'O'].map((v) => ({ k: 'edit', target: t, v }) as Ev),
    { k: 'edit-kept', target: t, v: 'B', yes: true },
    { k: 'edit-kept', target: t, v: 'G', yes: false },
    { k: 'stale-save', target: t },
    ...['G', 'A', 'B', 'O'].map((v) => ({ k: 'gh', target: t, v }) as Ev),
    { k: 'start' },
    ...(['applied', 'not-applied', 'failed', 'unknown-landed', 'unknown-lost', 'signed-out'] as const).map((how) => ({ k: 'result', how }) as Ev),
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
  ]
}

/** Two label elements through the real set path: targetOf folds case, planChange gets setOp and inBase. */
function setStarts(): World[] {
  return [{ t: { [targetOf('labels', 'bug')]: target(true), [targetOf('labels', 'art')]: target(false) }, rows: [], seq: 0, on: true }]
}

function setEvents(): Ev[] {
  const bug = targetOf('labels', 'bug')
  const art = targetOf('labels', 'art')
  return [
    { k: 'edit', target: bug, v: false, name: 'Bug' },
    { k: 'edit', target: bug, v: true, name: 'bug' },
    { k: 'edit', target: art, v: true, name: 'ART' },
    { k: 'edit', target: art, v: false, name: 'art' },
    ...[bug, art].flatMap((x) => [true, false].map((v) => ({ k: 'gh', target: x, v }) as Ev)),
    { k: 'start' },
    ...(['applied', 'not-applied', 'failed', 'unknown-landed', 'unknown-lost'] as const).map((how) => ({ k: 'result', how }) as Ev),
    { k: 'pass' },
    { k: 'keep-local', target: bug },
    { k: 'take-github', target: art },
    { k: 'sync-again', target: bug },
    { k: 'restart', landed: false },
    { k: 'review-send' },
    { k: 'turn-off' },
    { k: 'turn-on' },
  ]
}

function explore(starts: World[], events: Ev[]) {
  let sequences = 0
  const visit = (w: World, trail: Ev[], depth: number) => {
    drain(w, trail, false)
    drain(w, trail, true)
    sequences++
    if (depth === EXHAUSTIVE_DEPTH) return
    for (const e of events) {
      const next = structuredClone(w)
      const t = [...trail, e]
      step(next, e, t)
      visit(next, t, depth + 1)
    }
  }
  for (const s of starts) visit(structuredClone(s), [], 0)
  let seed = 0x9e3779b9
  const rand = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 0x100000000
  }
  for (let r = 0; r < RANDOM_RUNS; r++) {
    const w = structuredClone(starts[r % starts.length])
    const trail: Ev[] = []
    for (let i = 0; i < RANDOM_LENGTH; i++) {
      const e = events[Math.floor(rand() * events.length)]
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

describe('the model checker', () => {
  it('a field, from a linked task and from two kinds of create: every invariant after every step', () => {
    Object.assign(stats, { checks: 0, races: 0 })
    reached.clear()
    const n = explore(fieldStarts(), fieldEvents())
    console.log(`[modelcheck] field: ${n} sequences, ${stats.checks} invariant checks, ${stats.races} writes in the race window, ${reached.size} (event, state) pairs reached`)
    expect(REQUIRED.filter((r) => !reached.has(r)), 'every (event, state) pair of the table is reached').toEqual([])
    expect(stats.races, 'the race is reached, and only there is an unseen value overwritten').toBeGreaterThan(0)
    expect(n).toBeGreaterThan(50_000)
  }, 600_000)
  it('two label elements through the real set path, with case folding: the same', () => {
    Object.assign(stats, { checks: 0, races: 0 })
    reached.clear()
    const n = explore(setStarts(), setEvents())
    console.log(`[modelcheck] set: ${n} sequences, ${stats.checks} invariant checks, ${stats.races} writes in the race window, ${reached.size} (event, state) pairs reached`)
    expect(n).toBeGreaterThan(20_000)
  }, 600_000)
})
