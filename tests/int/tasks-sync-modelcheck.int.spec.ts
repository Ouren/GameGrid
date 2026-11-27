/**
 * A model checker for two-way sync's per-target states (docs/integrations/github-two-way-sync.md
 * §2.3) and the outbox's order (§5.2, §5.3), as the lead asked in the fourth review.
 *
 * It runs every event sequence up to EXHAUSTIVE_DEPTH, plus a seeded random run of long
 * sequences, over one field and one set element. The events go through the pure transition() and
 * outboxPlan functions, driven by a small model of the world: the task, GitHub, and the target's
 * outbox rows. After every step it checks:
 *  - I1: no person's value is overwritten without a choice event;
 *  - I2: no GitHub change is lost (a pass leaves the mirror equal to GitHub, and an in-step target
 *    equal to it), and a send never overwrites a GitHub value the person hasn't seen;
 *  - I3: at most one row in flight (sending or unknown) and at most one waiting, held or failed
 *    row per target;
 *  - I4: base, mirror and task are consistent with the state.
 * At the end of each sequence it checks I5, the way back to clean, by two drains: one where the
 * person takes GitHub's value and one where the person keeps their own, which must then land.
 */
import { describe, expect, it } from 'vitest'

import { transition, type Outcome, type SyncEvent, type TargetSync } from '@/tasks/sync/fieldSync'
import { afterUnapplied, nextToSend, planChange, settleUnknownUpdate, TERMINAL, type OutboxState, type PlanRow } from '@/tasks/sync/outboxPlan'

/** 4 in the gate (about 5 s); GG_MODELCHECK_DEPTH=5 or more by hand for a deeper search. */
const EXHAUSTIVE_DEPTH = Number(process.env.GG_MODELCHECK_DEPTH ?? 4)
const RANDOM_RUNS = 20_000
const RANDOM_LENGTH = 14

type V = string | boolean
interface Row {
  seq: number
  value: V
  state: OutboxState
  landed?: boolean
  review?: boolean
}
interface World {
  s: TargetSync<V>
  task: V
  gh: V
  rows: Row[]
  seq: number
  on: boolean
  intent: V
  intentPending: boolean
}

type Ev =
  | { k: 'edit'; v: V }
  | { k: 'gh'; v: V }
  | { k: 'send'; how: 'applied' | 'not-applied' | 'failed' | 'unknown-landed' | 'unknown-lost' | 'signed-out' }
  | { k: 'pass' }
  | { k: 'keep-mine' }
  | { k: 'take-github' }
  | { k: 'keep-local' }
  | { k: 'sync-again' }
  | { k: 'restart' }
  | { k: 'review-send' }
  | { k: 'turn-off' }
  | { k: 'turn-on' }

const eq = (a: V, b: V) => a === b
const empty = (v: V) => v === '' || v === false
let checks = 0

class Violation extends Error {}
function check(ok: boolean, what: string, w: World, trail: Ev[]) {
  checks++
  if (!ok) throw new Violation(`${what}\n  after: ${trail.map((e) => JSON.stringify(e)).join(' → ')}\n  world: ${JSON.stringify(w)}`)
}

const nonTerminal = (r: Row) => !TERMINAL.has(r.state)
const planRows = (w: World): PlanRow[] =>
  w.rows.map((r) => ({ id: r.seq, target: 't', state: r.state, createdAt: String(r.seq).padStart(6, '0'), nextAttemptAt: r.state === 'failed' ? '0' : null }))

function apply(w: World, out: Outcome<V>, rowSeq?: number) {
  w.s = out.next
  if (out.setTask !== undefined) w.task = out.setTask
  for (const r of w.rows) {
    if (out.holdRows && (r.state === 'waiting' || r.state === 'failed')) r.state = 'held'
    if (out.supersedeRows && (r.state === 'waiting' || r.state === 'held' || r.state === 'failed')) r.state = 'superseded'
  }
  const row = w.rows.find((r) => r.seq === rowSeq)
  if (row && out.closeRow) row.state = out.closeRow
  if (row && out.holdForReview) {
    row.state = 'held'
    row.review = true
  }
}

/**
 * A save or a keep-mine: planChange decides the rows, transition the state. `rebased` is true when
 * the transition compares against the mirror (Keep mine, Sync this field again).
 */
function queueChange(w: World, value: V, event: (seq: number, cancels: boolean) => SyncEvent<V>, rebased = false, saves = false) {
  const seq = ++w.seq
  const base = rebased ? w.s.mirror : w.s.base
  const plan = planChange(planRows(w), { target: 't', base, value, equalsBase: eq(value, base) })
  const out = transition(w.s, event(seq, !plan.create), w.task, eq)
  if (saves && !out.ask && !out.ignored) w.task = value
  if (out.queue || (out.next.state === 'clean' && out.supersedeRows)) for (const r of w.rows) if (plan.supersede.includes(r.seq)) r.state = 'superseded'
  apply(w, out)
  if (out.queue && plan.create) w.rows.push({ seq, value, state: 'waiting' })
  return out
}

function settleUnknown(w: World) {
  for (const r of w.rows.filter((x) => x.state === 'unknown')) {
    const newerRow = w.rows.some((o) => o.seq > r.seq && nonTerminal(o))
    const verdict = settleUnknownUpdate({ remoteKnown: true, remoteEqualsSent: eq(w.gh, r.value), newerRow })
    const event: SyncEvent<V> = verdict === 'sent' ? { type: 'applied', seq: r.seq, value: r.value } : { type: 'unknown-missed', seq: r.seq, newerRow: verdict === 'superseded' }
    apply(w, transition(w.s, event, w.task, eq), r.seq)
  }
}

function pass(w: World, trail: Ev[]) {
  settleUnknown(w) // the fourth review's precedence: settle first, then merge
  apply(w, transition(w.s, w.on ? { type: 'pass', remote: w.gh } : { type: 'read-pass', remote: w.gh }, w.task, eq))
  check(eq(w.s.mirror, w.gh), 'I2: after a pass the mirror is GitHub', w, trail)
  if (w.s.state === 'clean') check(eq(w.task, w.gh), 'I2: after a pass an in-step task equals GitHub', w, trail)
}

function send(w: World, how: Extract<Ev, { k: 'send' }>['how'], trail: Ev[]) {
  if (!w.on) return
  // The read just before sending (§5.4): a full pass, so a GitHub change since the base becomes a conflict.
  pass(w, trail)
  const next = nextToSend(planRows(w), '1')
  if (!next) return
  const r = w.rows.find((x) => x.seq === next.id)!
  if (w.s.state !== 'local-pending') return // only a pending target's rows go (others are held)
  check(eq(w.gh, w.s.base) || eq(w.gh, r.value), 'I2: a send never overwrites a GitHub value nobody has seen', w, trail)
  switch (how) {
    case 'applied':
      w.gh = r.value
      apply(w, transition(w.s, { type: 'applied', seq: r.seq, value: r.value }, w.task, eq), r.seq)
      break
    case 'not-applied':
      apply(w, transition(w.s, { type: 'not-applied', seq: r.seq, remote: w.gh }, w.task, eq), r.seq)
      break
    case 'failed':
      r.state = afterUnapplied(planRows(w).find((p) => p.id === r.seq)!, planRows(w), 'failed')
      apply(w, transition(w.s, { type: 'failed', seq: r.seq }, w.task, eq))
      break
    case 'signed-out':
      r.state = afterUnapplied(planRows(w).find((p) => p.id === r.seq)!, planRows(w), 'held')
      break
    case 'unknown-landed':
    case 'unknown-lost':
      if (how === 'unknown-landed') w.gh = r.value
      r.state = 'unknown'
      r.landed = how === 'unknown-landed'
      apply(w, transition(w.s, { type: 'unknown', seq: r.seq }, w.task, eq))
      break
  }
}

function step(w: World, e: Ev, trail: Ev[]) {
  switch (e.k) {
    case 'edit': {
      if (!w.on) break // with two-way off, synced fields are read-only, as in T2
      const out = queueChange(w, e.v, (seq, cancels) => ({ type: 'save', value: e.v, seq, cancels }), false, true)
      if (!out.ask && !out.ignored) {
        w.intent = e.v
        w.intentPending = true
      }
      break
    }
    case 'sync-again': {
      if (w.s.state !== 'kept' || !w.on) break
      const v = w.task
      queueChange(w, v, (seq, cancels) => ({ type: 'save', value: v, seq, cancels, syncAgain: true }), true)
      w.intent = v
      w.intentPending = true
      break
    }
    case 'gh':
      w.gh = e.v
      break
    case 'send':
      send(w, e.how, trail)
      break
    case 'pass':
      pass(w, trail)
      break
    case 'keep-mine': {
      if (!w.on) break
      const v = w.task
      const out = queueChange(w, v, (seq) => ({ type: 'keep-mine', seq }), true)
      if (!out.ignored) {
        w.intent = v
        w.intentPending = true
      }
      break
    }
    case 'take-github': {
      if (!w.on) break
      const out = transition(w.s, { type: 'take-github' }, w.task, eq)
      apply(w, out)
      if (!out.ignored) w.intentPending = false
      break
    }
    case 'keep-local': {
      if (!w.on) break
      const out = transition(w.s, { type: 'keep-local' }, w.task, eq)
      apply(w, out)
      if (!out.ignored) {
        w.intent = w.task
        w.intentPending = true
      }
      break
    }
    case 'restart':
      for (const r of w.rows) if (r.state === 'sending') r.state = 'unknown'
      apply(w, transition(w.s, { type: 'startup', hasRow: w.rows.some(nonTerminal) }, w.task, eq))
      break
    case 'review-send': {
      if (w.s.state !== 'local-pending' || !w.on) break
      const r = w.rows.find((x) => x.state === 'held')
      if (r) {
        r.state = 'waiting'
        r.review = false
      }
      break
    }
    case 'turn-off':
      if (!w.on) break
      w.on = false
      apply(w, transition(w.s, { type: 'turn-off' }, w.task, eq))
      break
    case 'turn-on':
      if (w.on) break
      w.on = true
      apply(w, transition(w.s, { type: 'turn-on', remote: w.gh, empty }, w.task, eq))
      break
  }
  // The person's intent is settled once it is in step with GitHub.
  if (w.s.state === 'clean' && eq(w.s.base, w.intent)) w.intentPending = false
  invariants(w, trail)
}

function invariants(w: World, trail: Ev[]) {
  check(!w.intentPending || eq(w.task, w.intent), "I1: a person's value is never overwritten without a choice", w, trail)
  const inFlight = w.rows.filter((r) => r.state === 'sending' || r.state === 'unknown').length
  const queued = w.rows.filter((r) => r.state === 'waiting' || r.state === 'held' || r.state === 'failed').length
  check(inFlight <= 1 && queued <= 1, 'I3: at most one row in flight and one queued per target', w, trail)
  switch (w.s.state) {
    case 'clean':
      check(eq(w.task, w.s.base) && eq(w.s.base, w.s.mirror), 'I4: clean means task = base = mirror', w, trail)
      break
    case 'local-pending':
      check(w.rows.some(nonTerminal), 'I4: local-pending has a row', w, trail)
      check(eq(w.s.mirror, w.s.base), 'I4: a pending target has mirror = base (a GitHub change is a conflict, never a silent mirror)', w, trail)
      break
    default:
      check(!w.rows.some((r) => r.state === 'waiting' || r.state === 'failed'), 'I4: a target waiting on the person sends nothing', w, trail)
  }
}

/** I5: from any world, there is a way back to clean. */
function drain(w0: World, trail: Ev[], keepMine: boolean) {
  const w = structuredClone(w0)
  const t = [...trail, { k: keepMine ? 'drain-keep-mine' : 'drain-take-github' } as unknown as Ev]
  if (!w.on) step(w, { k: 'turn-on' }, t)
  const wanted = w.intentPending ? w.intent : undefined
  for (let i = 0; i < 12; i++) {
    step(w, { k: 'pass' }, t)
    if (w.s.state === 'conflict' || (w.s.state === 'choice-pending' && w.s.reason !== 'not-applied')) step(w, keepMine ? { k: 'keep-mine' } : { k: 'take-github' }, t)
    // GitHub refused the value: the person keeps it here (T22), then syncs it again (T5), and this time GitHub takes it.
    else if (w.s.state === 'choice-pending') step(w, keepMine ? { k: 'keep-local' } : { k: 'take-github' }, t)
    else if (w.s.state === 'kept') step(w, keepMine ? { k: 'sync-again' } : { k: 'take-github' }, t)
    if (w.s.state === 'local-pending' && w.rows.some((r) => r.state === 'held')) step(w, { k: 'review-send' }, t)
    if (w.s.state === 'local-pending') step(w, { k: 'send', how: 'applied' }, t)
    if (w.s.state === 'clean' && !w.rows.some(nonTerminal)) break
  }
  step(w, { k: 'pass' }, t)
  check(w.s.state === 'clean' && !w.rows.some(nonTerminal), 'I5: a way back to clean', w, t)
  check(eq(w.task, w.gh), 'I5: in step with GitHub at the end', w, t)
  if (keepMine && wanted !== undefined) check(eq(w.gh, wanted), 'I5: a person who keeps their value gets it onto GitHub', w, t)
}

function start(base: V): World {
  return { s: { state: 'clean', editSeq: null, base, mirror: base }, task: base, gh: base, rows: [], seq: 0, on: true, intent: base, intentPending: false }
}

function alphabet(person: V[], github: V[]): Ev[] {
  return [
    ...person.map((v) => ({ k: 'edit', v }) as Ev),
    ...github.map((v) => ({ k: 'gh', v }) as Ev),
    ...(['applied', 'not-applied', 'failed', 'unknown-landed', 'unknown-lost', 'signed-out'] as const).map((how) => ({ k: 'send', how }) as Ev),
    { k: 'pass' },
    { k: 'keep-mine' },
    { k: 'take-github' },
    { k: 'keep-local' },
    { k: 'sync-again' },
    { k: 'restart' },
    { k: 'review-send' },
    { k: 'turn-off' },
    { k: 'turn-on' },
  ]
}

function explore(base: V, events: Ev[]) {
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
  visit(start(base), [], 0)
  // Seeded random runs of longer sequences.
  let seed = 0x9e3779b9
  const rand = () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return (seed >>> 0) / 0x100000000
  }
  for (let run = 0; run < RANDOM_RUNS; run++) {
    const w = start(base)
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

describe('the model checker (fourth review)', () => {
  it('a field: every sequence up to the exhaustive depth, and seeded long runs, keep every invariant', () => {
    checks = 0
    const n = explore('O', alphabet(['A', 'B', 'O'], ['G', 'A', 'O']))
    console.log(`[modelcheck] field: ${n} sequences, ${checks} invariant checks`)
    expect(n).toBeGreaterThan(100_000)
  }, 600_000)
  it('a set element (present or absent): the same', () => {
    checks = 0
    const n = explore(false, alphabet([true, false], [true, false]))
    console.log(`[modelcheck] set element: ${n} sequences, ${checks} invariant checks`)
    expect(n).toBeGreaterThan(10_000)
  }, 600_000)
})
