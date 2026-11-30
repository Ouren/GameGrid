/**
 * The per-target sync states of two-way sync (docs/integrations/github-two-way-sync.md §2.3),
 * table-driven over every transition T1–T30, plus the three must-fix scenarios of the lead's third
 * review as sequences. Pure: no database, no network.
 */
import { describe, expect, it } from 'vitest'

import { sameValue, transition, type Outcome, type SyncEvent, type TargetSync } from '@/tasks/sync/fieldSync'

type S = TargetSync<string>
const st = (state: S['state'], over: Partial<S> = {}): S => ({ state, editSeq: null, base: 'B', mirror: 'B', ...over })
const empty = (v: string) => v === ''

interface Case {
  id: string
  from: S
  task: string
  event: SyncEvent<string>
  next: Partial<S>
  effects?: Partial<Omit<Outcome<string>, 'next'>>
}

const CASES: Case[] = [
  // Saves
  { id: 'T1 clean + save', from: st('clean'), task: 'B', event: { type: 'save', value: 'X', seq: 5 }, next: { state: 'local-pending', editSeq: 5 }, effects: { queue: true } },
  { id: 'T2 local-pending + save', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'save', value: 'Y', seq: 6 }, next: { state: 'local-pending', editSeq: 6 }, effects: { queue: true } },
  { id: 'T3 a save GitHub changed underneath: nothing saved, the form asks', from: st('clean', { base: 'G', mirror: 'G' }), task: 'G', event: { type: 'stale-save' }, next: { state: 'clean', base: 'G' }, effects: { ask: 'changed-while-editing', queue: undefined } },
  { id: 'T4 conflict + save', from: st('conflict', { mirror: 'G' }), task: 'X', event: { type: 'save', value: 'Y', seq: 8 }, next: { state: 'conflict' }, effects: { queue: undefined } },
  { id: 'T4 choice-pending + save', from: st('choice-pending', { reason: 'setup-differs' }), task: 'X', event: { type: 'save', value: 'Y', seq: 8 }, next: { state: 'choice-pending', reason: 'setup-differs' }, effects: { queue: undefined } },
  { id: 'T5 kept + save, not yet asked', from: st('kept', { reason: 'kept-different' }), task: 'X', event: { type: 'save', value: 'Y', seq: 9 }, next: { state: 'kept' }, effects: { ask: 'sync-again', queue: undefined } },
  { id: 'T5 kept + save, sync again: yes (base := the mirror shown)', from: st('kept', { reason: 'kept-different', mirror: 'G' }), task: 'X', event: { type: 'save', value: 'Y', seq: 9, syncAgain: true }, next: { state: 'local-pending', editSeq: 9, base: 'G', reason: undefined }, effects: { queue: true } },
  { id: "T5 kept + save, sync again with GitHub's value: clean", from: st('kept', { reason: 'kept-different', mirror: 'G' }), task: 'X', event: { type: 'save', value: 'G', seq: 9, syncAgain: true }, next: { state: 'clean', base: 'G' }, effects: { queue: undefined } },
  { id: 'T5 kept + save, sync again: no', from: st('kept', { reason: 'kept-local' }), task: 'X', event: { type: 'save', value: 'Y', seq: 9, syncAgain: false }, next: { state: 'kept', reason: 'kept-local' }, effects: { queue: undefined } },
  // Send results
  { id: 'T6 applied, no newer edit', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'applied', seq: 5, value: 'X' }, next: { state: 'clean', base: 'X', mirror: 'X', editSeq: null } },
  { id: 'T6 applied, a newer edit waits', from: st('local-pending', { editSeq: 6 }), task: 'Y', event: { type: 'applied', seq: 5, value: 'X' }, next: { state: 'local-pending', base: 'X', mirror: 'X', editSeq: 6 } },
  { id: 'T7 not applied, no newer edit', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'not-applied', seq: 5, remote: 'B' }, next: { state: 'choice-pending', reason: 'not-applied', base: 'B' } },
  { id: 'T7 not applied, a newer edit waits', from: st('local-pending', { editSeq: 6 }), task: 'Y', event: { type: 'not-applied', seq: 5, remote: 'B' }, next: { state: 'local-pending', editSeq: 6 } },
  { id: 'T8 failed', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'failed', seq: 5 }, next: { state: 'local-pending', editSeq: 5 } },
  { id: 'T9 unknown', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'unknown', seq: 5 }, next: { state: 'local-pending', editSeq: 5 } },
  { id: 'T10 unknown, then landed', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'applied', seq: 5, value: 'X' }, next: { state: 'clean', base: 'X' } },
  { id: 'T11 unknown, missed, newer row', from: st('local-pending', { editSeq: 6 }), task: 'Y', event: { type: 'unknown-missed', seq: 5, newerRow: true }, next: { state: 'local-pending' }, effects: { closeRow: 'superseded', holdForReview: undefined } },
  { id: 'T12 unknown, missed, no newer row: review, never Synced', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'unknown-missed', seq: 5, newerRow: false }, next: { state: 'local-pending' }, effects: { holdForReview: true, closeRow: undefined } },
  // Passes
  { id: 'T13 clean, GitHub unchanged', from: st('clean'), task: 'B', event: { type: 'pass', remote: 'B' }, next: { state: 'clean', base: 'B' }, effects: { setTask: undefined } },
  { id: 'T13 clean, GitHub changed: taken, with a recovery copy', from: st('clean'), task: 'B', event: { type: 'pass', remote: 'G' }, next: { state: 'clean', base: 'G', mirror: 'G' }, effects: { setTask: 'G', recovery: true } },
  { id: 'T14 local-pending, GitHub unchanged', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'pass', remote: 'B' }, next: { state: 'local-pending' }, effects: { setTask: undefined } },
  { id: 'T14 local-pending, GitHub agrees', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'pass', remote: 'X' }, next: { state: 'clean', base: 'X' }, effects: { supersedeRows: true, setTask: undefined } },
  { id: 'T14 local-pending, GitHub differs: conflict, rows held, nothing overwritten', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'pass', remote: 'G' }, next: { state: 'conflict', mirror: 'G', base: 'B' }, effects: { holdRows: true, setTask: undefined } },
  { id: 'T15 read-mode pass, clean: follows GitHub', from: st('clean'), task: 'B', event: { type: 'read-pass', remote: 'H' }, next: { state: 'clean', base: 'H' }, effects: { setTask: 'H' } },
  { id: 'T15 read-mode pass, pending: a conflict, never a silent mirror', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'read-pass', remote: 'H' }, next: { state: 'conflict', mirror: 'H', base: 'B' }, effects: { setTask: undefined, holdRows: true } },
  { id: 'T16 conflict, GitHub now agrees: clean with base := g', from: st('conflict', { mirror: 'G' }), task: 'X', event: { type: 'pass', remote: 'X' }, next: { state: 'clean', base: 'X', mirror: 'X' }, effects: { supersedeRows: true } },
  { id: 'T16 conflict, GitHub changes again', from: st('conflict', { mirror: 'G' }), task: 'X', event: { type: 'pass', remote: 'H' }, next: { state: 'conflict', mirror: 'H' }, effects: { setTask: undefined } },
  { id: 'T17 choice-pending: mirror only', from: st('choice-pending', { reason: 'setup-differs', mirror: 'G' }), task: 'X', event: { type: 'pass', remote: 'H' }, next: { state: 'choice-pending', mirror: 'H' }, effects: { setTask: undefined } },
  { id: 'T17 kept: mirror only', from: st('kept', { reason: 'kept-different' }), task: 'X', event: { type: 'pass', remote: 'H' }, next: { state: 'kept', mirror: 'H' }, effects: { setTask: undefined } },
  // Choices
  { id: 'T18 conflict, keep mine', from: st('conflict', { mirror: 'G' }), task: 'X', event: { type: 'keep-mine', seq: 10 }, next: { state: 'local-pending', base: 'G', editSeq: 10 }, effects: { queue: true } },
  { id: 'T18 setup-differs, keep mine', from: st('choice-pending', { reason: 'setup-differs', mirror: 'G', base: 'G' }), task: 'X', event: { type: 'keep-mine', seq: 10 }, next: { state: 'local-pending', editSeq: 10 }, effects: { queue: true } },
  { id: "T19 conflict, take GitHub's", from: st('conflict', { mirror: 'G' }), task: 'X', event: { type: 'take-github' }, next: { state: 'clean', base: 'G' }, effects: { setTask: 'G', recovery: true } },
  { id: "T19 kept, take GitHub's", from: st('kept', { reason: 'kept-local', mirror: 'G' }), task: 'X', event: { type: 'take-github' }, next: { state: 'clean', base: 'G' }, effects: { setTask: 'G' } },
  { id: 'T20 decide later', from: st('conflict', { mirror: 'G' }), task: 'X', event: { type: 'decide-later' }, next: { state: 'conflict' } },
  { id: "T21 fill: use GitHub's", from: st('choice-pending', { reason: 'setup-fill', base: 'G', mirror: 'G' }), task: '', event: { type: 'take-github' }, next: { state: 'clean', base: 'G' }, effects: { setTask: 'G' } },
  { id: 'T21 fill: send mine', from: st('choice-pending', { reason: 'setup-fill', base: '', mirror: '' }), task: 'X', event: { type: 'keep-mine', seq: 11 }, next: { state: 'local-pending', editSeq: 11 }, effects: { queue: true } },
  { id: 'T22 not applied: keep it in GameGrid only', from: st('choice-pending', { reason: 'not-applied' }), task: 'X', event: { type: 'keep-local' }, next: { state: 'kept', reason: 'kept-local' } },
  // Turn-on, create, start-up
  { id: 'T23 turn on, same', from: st('clean', { base: '?', mirror: '?' }), task: 'G', event: { type: 'turn-on', remote: 'G', empty }, next: { state: 'clean', base: 'G', mirror: 'G' } },
  { id: 'T23 turn on, a fill', from: st('clean', { base: '?', mirror: '?' }), task: '', event: { type: 'turn-on', remote: 'G', empty }, next: { state: 'choice-pending', reason: 'setup-fill', base: 'G' } },
  { id: 'T23 turn on, different', from: st('clean', { base: '?', mirror: '?' }), task: 'X', event: { type: 'turn-on', remote: 'G', empty }, next: { state: 'choice-pending', reason: 'setup-differs', base: 'G' } },
  { id: 'T24 create queued, as the task has it', from: st('clean', { base: '', mirror: '' }), task: 'X', event: { type: 'create-queued', seq: 12, keepDifferent: false }, next: { state: 'local-pending', editSeq: 12 } },
  { id: 'T24 create queued, kept different', from: st('clean', { base: '', mirror: '' }), task: 'X', event: { type: 'create-queued', seq: 12, keepDifferent: true }, next: { state: 'kept', reason: 'kept-different' } },
  { id: 'T25 start-up, consistent', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'startup', hasRow: true }, next: { state: 'local-pending' } },
  { id: 'T25 start-up, clean but the task drifted: a question, never a revert', from: st('clean'), task: 'X', event: { type: 'startup', hasRow: false }, next: { state: 'conflict' }, effects: { setTask: undefined } },
  { id: 'T25 start-up, local-pending with no row and a changed task: a question', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'startup', hasRow: false }, next: { state: 'conflict' }, effects: { setTask: undefined } },
  { id: 'T25 start-up, local-pending with no row and the task at the base: clean', from: st('local-pending', { editSeq: 5 }), task: 'B', event: { type: 'startup', hasRow: false }, next: { state: 'clean' } },
  // Fourth review
  { id: 'T26 applied while in conflict: the row closes, state unchanged', from: st('conflict', { mirror: 'G' }), task: 'X', event: { type: 'applied', seq: 5, value: 'X' }, next: { state: 'conflict', mirror: 'X' }, effects: { closeRow: 'sent' } },
  { id: 'T26 applied while kept: the kept target gets its base', from: st('kept', { reason: 'kept-different', base: '', mirror: '' }), task: 'X', event: { type: 'applied', seq: 3, value: 'Issue' }, next: { state: 'kept', base: 'Issue', mirror: 'Issue' }, effects: { closeRow: 'sent' } },
  { id: 'T26 an unknown that missed while in choice: superseded, never stuck', from: st('choice-pending', { reason: 'setup-differs' }), task: 'X', event: { type: 'unknown-missed', seq: 5, newerRow: false }, next: { state: 'choice-pending' }, effects: { closeRow: 'superseded', holdForReview: undefined } },
  { id: 'T26 not applied while kept', from: st('kept', { reason: 'kept-local' }), task: 'X', event: { type: 'not-applied', seq: 5, remote: 'G' }, next: { state: 'kept', base: 'G', mirror: 'G' }, effects: { closeRow: 'not-applied' } },
  { id: 'T27 turn off: states stay, rows held', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'turn-off' }, next: { state: 'local-pending', editSeq: 5 }, effects: { holdRows: true } },
  { id: 'T28 turn on again, pending with a GitHub change: a conflict', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'turn-on', remote: 'G', empty }, next: { state: 'conflict', mirror: 'G' }, effects: { holdRows: true } },
  { id: 'T28 turn on again, kept: mirror only', from: st('kept', { reason: 'kept-local' }), task: 'X', event: { type: 'turn-on', remote: 'G', empty }, next: { state: 'kept', mirror: 'G' } },
  { id: "T29 link (replace): clean with GitHub's values", from: st('clean', { base: '?', mirror: '?' }), task: 'X', event: { type: 'link', remote: 'G', replace: true, empty }, next: { state: 'clean', base: 'G' }, effects: { setTask: 'G', recovery: true } },
  { id: 'T29 relink (compare): a choice when they differ', from: st('clean', { base: '?', mirror: '?' }), task: 'X', event: { type: 'link', remote: 'G', replace: false, empty }, next: { state: 'choice-pending', reason: 'setup-differs', base: 'G' }, effects: { setTask: undefined } },
  { id: 'T30 a save that cancels: clean, rows superseded', from: st('local-pending', { editSeq: 5 }), task: 'X', event: { type: 'save', value: 'B', seq: 6, cancels: true }, next: { state: 'clean', base: 'B', editSeq: null }, effects: { supersedeRows: true, queue: undefined } },
  { id: 'T30 a cancel with mirror ≠ base: asked, never GitHub over the person', from: st('local-pending', { editSeq: 5, mirror: 'G' }), task: 'X', event: { type: 'save', value: 'B', seq: 6, cancels: true }, next: { state: 'conflict' }, effects: { setTask: undefined } },
  { id: 'T18 keep mine when the task already equals GitHub: clean', from: st('conflict', { mirror: 'X' }), task: 'X', event: { type: 'keep-mine', seq: 10 }, next: { state: 'clean', base: 'X' }, effects: { queue: undefined } },
]

describe('every transition of §2.3', () => {
  for (const c of CASES) {
    it(c.id, () => {
      const out = transition(c.from, c.event, c.task)
      for (const [k, v] of Object.entries(c.next)) expect((out.next as unknown as Record<string, unknown>)[k], `next.${k}`).toEqual(v)
      for (const [k, v] of Object.entries(c.effects ?? {})) expect((out as unknown as Record<string, unknown>)[k], k).toEqual(v)
      expect(out.ignored, 'the event applies in this state').toBeUndefined()
    })
  }
  it('every transition id T1–T30 has at least one case', () => {
    const ids = new Set(CASES.map((c) => Number(/^T(\d+)/.exec(c.id)![1])))
    for (let i = 1; i <= 30; i++) expect(ids.has(i), `T${i}`).toBe(true)
  })
  it("no transition ever sets the task to something other than GitHub's value", () => {
    for (const c of CASES) {
      const out = transition(c.from, c.event, c.task)
      if (out.setTask !== undefined) expect([c.from.mirror, (c.event as { remote?: string }).remote]).toContain(out.setTask)
    }
  })
  it('events that do not apply in a state change nothing', () => {
    expect(transition(st('clean'), { type: 'decide-later' }, 'B')).toMatchObject({ ignored: true, next: st('clean') })
    expect(transition(st('clean'), { type: 'take-github' }, 'B').ignored).toBe(true)
    expect(transition(st('kept', { reason: 'kept-local' }), { type: 'keep-local' }, 'X').ignored).toBe(true)
    expect(transition(st('choice-pending', { reason: 'not-applied' }), { type: 'keep-mine', seq: 1 }, 'X').ignored).toBe(true)
  })
})

/** Runs a sequence, returning each step's outcome; the task value follows saves and setTask. */
function run(from: S, task: string, events: SyncEvent<string>[]) {
  let s = from
  let t = task
  const outs: Outcome<string>[] = []
  for (const e of events) {
    if (e.type === 'save') t = e.value
    const out = transition(s, e, t)
    outs.push(out)
    s = out.next
    if (out.setTask !== undefined) t = out.setTask
  }
  return { state: s, task: t, outs }
}

describe("the third review's must-fix scenarios", () => {
  it('1: A is sending, B is queued behind it, A lands: B stays pending and goes next; nothing is reverted', () => {
    const { state, task, outs } = run(st('clean', { base: 'O', mirror: 'O' }), 'O', [
      { type: 'save', value: 'A', seq: 1 }, // row 1, sent
      { type: 'save', value: 'B', seq: 2 }, // row 2, waits behind row 1
      { type: 'applied', seq: 1, value: 'A' }, // row 1 lands
      { type: 'startup', hasRow: true }, // a restart here reverts nothing
      { type: 'pass', remote: 'A' }, // GitHub still shows A: B is still to go
    ])
    expect(task).toBe('B')
    expect(state).toMatchObject({ state: 'local-pending', editSeq: 2, base: 'A' })
    expect(outs.some((o) => o.setTask !== undefined)).toBe(false)
    // Then row 2 lands.
    expect(transition(state, { type: 'applied', seq: 2, value: 'B' }, 'B').next).toMatchObject({ state: 'clean', base: 'B' })
  })
  it('2: turn-on differences and fills keep their choice through a restart and a pass', () => {
    for (const [task, reason] of [
      ['X', 'setup-differs'],
      ['', 'setup-fill'],
    ] as const) {
      const { state, task: t, outs } = run(st('clean', { base: '?', mirror: '?' }), task, [
        { type: 'turn-on', remote: 'G', empty },
        { type: 'startup', hasRow: false },
        { type: 'pass', remote: 'H' },
      ])
      expect(state).toMatchObject({ state: 'choice-pending', reason, mirror: 'H' })
      expect(t).toBe(task)
      expect(outs.some((o) => o.setTask !== undefined || o.queue)).toBe(false)
    }
  })
  it('3: an offline create sent hours later keeps its kept-different fields', () => {
    const { state, task, outs } = run(st('clean', { base: '', mirror: '' }), 'Task text', [
      { type: 'create-queued', seq: 3, keepDifferent: true }, // the issue gets other text; the task keeps its own
      { type: 'startup', hasRow: true }, // a restart while offline
      { type: 'pass', remote: 'Issue text' }, // hours later, the create has landed and a pass reads it
    ])
    expect(state).toMatchObject({ state: 'kept', reason: 'kept-different', mirror: 'Issue text' })
    expect(task).toBe('Task text')
    expect(outs.some((o) => o.setTask !== undefined)).toBe(false)
  })
})

describe('sets: per element, never a conflict, and one element does not freeze the others', () => {
  // An element's value is whether it is present.
  type E = TargetSync<boolean>
  const el = (state: E['state'], over: Partial<E> = {}): E => ({ state, editSeq: null, base: true, mirror: true, ...over })
  it('an element in the base: GameGrid removes it and GitHub keeps it, then GitHub removes it too: agreement, not a conflict', () => {
    const pending = transition(el('clean'), { type: 'save', value: false, seq: 1 }, true).next
    expect(transition(pending, { type: 'pass', remote: true }, false).next.state).toBe('local-pending')
    expect(transition(pending, { type: 'pass', remote: false }, false).next.state).toBe('clean')
  })
  it('an element GitHub dropped is choice-pending on its own; another label is unaffected', () => {
    const bug = transition(el('local-pending', { base: false, mirror: false, editSeq: 4 }), { type: 'not-applied', seq: 4, remote: false }, true)
    expect(bug.next).toMatchObject({ state: 'choice-pending', reason: 'not-applied' })
    const art = transition(el('clean', { base: false, mirror: false }), { type: 'save', value: true, seq: 5 }, false)
    expect(art.next.state).toBe('local-pending')
    expect(art.queue).toBe(true)
  })
})

describe("§5.5, GitHub's side: a send that replaced a GitHub value records the value main read", () => {
  it('in the transition that settles the send, in every state', () => {
    for (const from of [st('local-pending', { editSeq: 5 }), st('local-pending', { editSeq: 6 }), st('clean'), st('conflict', { mirror: 'G' }), st('kept', { reason: 'kept-different' })]) {
      const out = transition(from, { type: 'applied', seq: 5, value: 'X', before: 'B' }, 'X')
      expect(out.recoverGithub, from.state).toEqual({ value: 'B' })
    }
  })
  it('nothing when main read the sent value already, or for a create (no before)', () => {
    expect(transition(st('local-pending', { editSeq: 5 }), { type: 'applied', seq: 5, value: 'X', before: 'X' }, 'X').recoverGithub).toBeUndefined()
    expect(transition(st('local-pending', { editSeq: 5 }), { type: 'applied', seq: 5, value: 'X' }, 'X').recoverGithub).toBeUndefined()
  })
})

describe('sameValue', () => {
  it('compares JSON-shaped values deeply', () => {
    expect(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true)
    expect(sameValue({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
    expect(sameValue([1, 2], [2, 1])).toBe(false)
    expect(sameValue(null, {})).toBe(false)
  })
})
