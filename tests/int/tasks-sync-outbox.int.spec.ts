/**
 * The two-way merge and the outbox's ordering rules (docs/integrations/github-two-way-sync.md
 * §5.2–§5.4), as pure functions. Nothing here touches the database or the network.
 */
import { describe, expect, it } from 'vitest'

import { mergeScalar, mergeSet, sameValue } from '@/tasks/sync/merge'
import { afterUnapplied, nextToSend, planChange, settleUnknownUpdate, targetOf, type PlanRow } from '@/tasks/sync/outboxPlan'

describe("mergeScalar: the lead's table, every case", () => {
  const run = (base: string, local: string, remote: string, localChanged: boolean) => mergeScalar({ base, local, remote, localChanged })
  it('neither changed: nothing', () => {
    expect(run('a', 'a', 'a', false)).toEqual({ kind: 'none' })
    expect(run('a', 'a', 'a', true)).toEqual({ kind: 'none' }) // a change and a change back
  })
  it('only GitHub changed: take it', () => {
    expect(run('a', 'a', 'b', false)).toEqual({ kind: 'take-remote', value: 'b' })
  })
  it('only GameGrid changed: send it', () => {
    expect(run('a', 'b', 'a', true)).toEqual({ kind: 'send', value: 'b' })
  })
  it('both changed to the same value: agree, nothing to send', () => {
    expect(run('a', 'b', 'b', true)).toEqual({ kind: 'agree', value: 'b' })
  })
  it('both changed differently: a conflict, with all three values, and no side chosen', () => {
    expect(run('a', 'b', 'c', true)).toEqual({ kind: 'conflict', base: 'a', local: 'b', remote: 'c' })
  })
  it('a task that differs from the base with no local change is repaired, never sent (§5.1)', () => {
    expect(run('a', 'stale', 'a', false)).toEqual({ kind: 'repair', value: 'a' })
    // With GitHub also changed, GitHub's value is taken: still nothing is sent.
    expect(run('a', 'stale', 'b', false)).toEqual({ kind: 'take-remote', value: 'b' })
  })
  it('compares structured values deeply', () => {
    expect(sameValue({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true)
    expect(sameValue({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
    expect(sameValue([1, 2], [2, 1])).toBe(false)
    expect(sameValue(null, {})).toBe(false)
    expect(mergeScalar({ base: { n: 1 }, local: { n: 1 }, remote: { n: 2 }, localChanged: false })).toEqual({ kind: 'take-remote', value: { n: 2 } })
  })
})

describe('mergeSet: per element, never a conflict', () => {
  it('adds on both sides both stay', () => {
    const m = mergeSet({ base: ['ui'], local: ['ui', 'bug'], remote: ['ui', 'art'], localChanged: true })
    expect(m.value.sort()).toEqual(['art', 'bug', 'ui'])
    expect(m.add).toEqual(['bug'])
    expect(m.remove).toEqual([])
    expect(m.localDiffers).toBe(true) // 'art' comes in
  })
  it('a removal on either side removes the element', () => {
    expect(mergeSet({ base: ['ui', 'bug'], local: ['ui'], remote: ['ui', 'bug'], localChanged: true })).toMatchObject({ value: ['ui'], add: [], remove: ['bug'] })
    expect(mergeSet({ base: ['ui', 'bug'], local: ['ui', 'bug'], remote: ['ui'], localChanged: true })).toMatchObject({ value: ['ui'], add: [], remove: [], localDiffers: true })
  })
  it('the same element both added and removed cannot arise: an element in the base can only be kept or removed', () => {
    // In the base: GameGrid keeps it, GitHub removes it → removed. GameGrid removes it, GitHub keeps it → removed.
    expect(mergeSet({ base: ['x'], local: ['x'], remote: [], localChanged: true }).value).toEqual([])
    expect(mergeSet({ base: ['x'], local: [], remote: ['x'], localChanged: true }).value).toEqual([])
    // Not in the base: either side adding it adds it.
    expect(mergeSet({ base: [], local: ['x'], remote: [], localChanged: true }).value).toEqual(['x'])
    expect(mergeSet({ base: [], local: [], remote: ['x'], localChanged: true }).value).toEqual(['x'])
  })
  it("ignores case, keeping GitHub's spelling", () => {
    const m = mergeSet({ base: [], local: ['Bug'], remote: ['bug'], localChanged: true })
    expect(m).toMatchObject({ value: ['bug'], add: [], remove: [] })
  })
  it("without a local change, GameGrid's set counts as the base: drift is repaired, never sent", () => {
    const m = mergeSet({ base: ['ui'], local: ['ui', 'drift'], remote: ['ui'], localChanged: false })
    expect(m).toMatchObject({ value: ['ui'], add: [], remove: [], localDiffers: true })
  })
})

const row = (over: Partial<PlanRow> & { id: number }): PlanRow => ({ target: 'title', state: 'waiting', createdAt: String(over.id).padStart(4, '0'), ...over })

describe('planChange: one row per target, supersession, net intent', () => {
  it('a newer title change supersedes a waiting, held or backing-off one and keeps its base', () => {
    const rows = [row({ id: 1, state: 'waiting', base: 'O' }), row({ id: 2, state: 'held', base: 'O2' }), row({ id: 3, state: 'failed', base: 'O3' })]
    const p = planChange(rows, { target: 'title', base: 'B', value: 'new', equalsBase: false })
    expect(p.supersede.sort()).toEqual([1, 2, 3])
    expect(p.create).toBe(true)
    expect(p.base).toBe('O') // the oldest one's
    expect(p.waitsBehind).toBeNull()
  })
  it('a change back to the base cancels: the old row is superseded and nothing new is made', () => {
    const p = planChange([row({ id: 1, base: 'O' })], { target: 'title', base: 'O', value: 'O', equalsBase: true })
    expect(p).toMatchObject({ supersede: [1], create: false })
  })
  it('behind a row that is sending or unknown, the new row waits, even if it is a change back', () => {
    const p = planChange([row({ id: 1, state: 'sending' })], { target: 'title', base: 'O', value: 'O', equalsBase: true })
    expect(p).toMatchObject({ supersede: [], create: true, waitsBehind: 1 })
    expect(planChange([row({ id: 4, state: 'unknown' })], { target: 'title', base: 'O', value: 'X', equalsBase: false }).waitsBehind).toBe(4)
  })
  it('sets: two different labels are two targets, so both go (the first is not dropped)', () => {
    const rows = [row({ id: 1, target: targetOf('labels', 'bug') })]
    const p = planChange(rows, { target: targetOf('labels', 'art'), setOp: 'add', inBase: false, base: false })
    expect(p).toMatchObject({ supersede: [], create: true })
  })
  it('sets: add then remove of an element not in the base cancels out', () => {
    const rows = [row({ id: 1, target: targetOf('labels', 'Bug') })]
    const p = planChange(rows, { target: targetOf('labels', 'bug'), setOp: 'remove', inBase: false, base: false })
    expect(p).toMatchObject({ supersede: [1], create: false })
  })
  it('sets: remove then add back of an element in the base cancels out too', () => {
    const rows = [row({ id: 1, target: targetOf('assignees', 'ada') })]
    expect(planChange(rows, { target: targetOf('assignees', 'ADA'), setOp: 'add', inBase: true, base: true })).toMatchObject({ supersede: [1], create: false })
  })
  it('finished rows are left alone', () => {
    const rows = [row({ id: 1, state: 'sent' }), row({ id: 2, state: 'superseded' }), row({ id: 3, state: 'not-applied' })]
    expect(planChange(rows, { target: 'title', base: 'O', value: 'X', equalsBase: false })).toMatchObject({ supersede: [], create: true, waitsBehind: null })
  })
})

describe('nextToSend: strict order, one at a time', () => {
  const now = '2026-11-27T12:00:00Z'
  it('nothing goes while a row is sending', () => {
    expect(nextToSend([row({ id: 1, state: 'sending' }), row({ id: 2, target: 'body' })], now)).toBeNull()
  })
  it('oldest first', () => {
    expect(nextToSend([row({ id: 3, target: 'body' }), row({ id: 2, target: 'state' })], now)?.id).toBe(2)
  })
  it('a newer row never goes before an older unfinished row of the same target (the backed-off case)', () => {
    const rows = [row({ id: 1, state: 'failed', nextAttemptAt: '2026-11-27T13:00:00Z' }), row({ id: 2 })]
    expect(nextToSend(rows, now)).toBeNull() // 2 waits for 1
    // In practice planChange superseded 1 when 2 was made; then 2 goes at once.
    expect(nextToSend([row({ id: 1, state: 'superseded' }), row({ id: 2 })], now)?.id).toBe(2)
  })
  it('a row behind an unknown one of the same target waits; other targets go', () => {
    const rows = [row({ id: 1, state: 'unknown' }), row({ id: 2 }), row({ id: 3, target: 'body' })]
    expect(nextToSend(rows, now)?.id).toBe(3)
  })
  it('a failed row goes again only when its back-off has passed', () => {
    expect(nextToSend([row({ id: 1, state: 'failed', nextAttemptAt: '2026-11-27T12:30:00Z' })], now)).toBeNull()
    expect(nextToSend([row({ id: 1, state: 'failed', nextAttemptAt: '2026-11-27T11:30:00Z' })], now)?.id).toBe(1)
  })
  it('held, unknown and finished rows never go by themselves', () => {
    for (const state of ['held', 'unknown', 'sent', 'not-applied', 'superseded', 'discarded', 'untracked'] as const) {
      expect(nextToSend([row({ id: 1, state })], now), state).toBeNull()
    }
  })
  it('a comment waits for the issue it depends on to be sent', () => {
    const create = row({ id: 1, target: null, state: 'unknown' })
    const comment = row({ id: 2, target: null, dependsOn: 1 })
    expect(nextToSend([create, comment], now)).toBeNull()
    expect(nextToSend([{ ...create, state: 'sent' }, comment], now)?.id).toBe(2)
  })
})

describe("afterUnapplied: the lead's re-review (a), an older row never goes over a newer one", () => {
  const now = '2026-11-27T12:00:00Z'
  it('A is sending, B waits behind it, A fails: A is superseded, and B is next, not A after its back-off', () => {
    const a = row({ id: 1, state: 'sending' })
    const b = row({ id: 2 }) // made while A was sending: planChange said waitsBehind 1
    expect(afterUnapplied(a, [a, b], 'failed')).toBe('superseded')
    const after = [{ ...a, state: 'superseded' as const }, b]
    expect(nextToSend(after, now)?.id).toBe(2)
  })
  it('the same for a 4xx and for an unknown that did not land', () => {
    const a = row({ id: 1, state: 'sending' })
    const b = row({ id: 2, state: 'held' })
    expect(afterUnapplied(a, [a, b], 'unknown')).toBe('superseded')
  })
  it('with no newer row, the outcome stays (failed backs off; unknown waits for the person)', () => {
    const a = row({ id: 1, state: 'sending' })
    expect(afterUnapplied(a, [a], 'failed')).toBe('failed')
    expect(afterUnapplied(a, [a, row({ id: 2, target: 'body' })], 'unknown')).toBe('unknown')
  })
  it('a finished newer row does not count, and creates and comments have no target to be superseded on', () => {
    const a = row({ id: 1, state: 'sending' })
    expect(afterUnapplied(a, [a, row({ id: 2, state: 'superseded' })], 'failed')).toBe('failed')
    const create = row({ id: 3, target: null, state: 'sending' })
    expect(afterUnapplied(create, [create, row({ id: 4, target: null })], 'unknown')).toBe('unknown')
  })
  it('without this rule, back-off would send A over B: B is blocked while A is unfinished', () => {
    const a = row({ id: 1, state: 'failed', nextAttemptAt: '2026-11-27T11:00:00Z' })
    const b = row({ id: 2 })
    expect(nextToSend([a, b], now)?.id).toBe(1) // which is why A must not stay failed
  })
})

describe('settleUnknownUpdate', () => {
  it('landed, overtaken, or still unknown', () => {
    expect(settleUnknownUpdate({ remoteKnown: true, remoteEqualsSent: true, newerSent: false })).toBe('sent')
    expect(settleUnknownUpdate({ remoteKnown: true, remoteEqualsSent: false, newerSent: false })).toBe('superseded')
    expect(settleUnknownUpdate({ remoteKnown: false, remoteEqualsSent: false, newerSent: true })).toBe('superseded')
    expect(settleUnknownUpdate({ remoteKnown: false, remoteEqualsSent: false, newerSent: false })).toBe('unknown')
  })
})
