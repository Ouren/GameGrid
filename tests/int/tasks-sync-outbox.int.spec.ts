/**
 * The outbox's ordering rules (docs/integrations/github-two-way-sync.md §5.2, §5.3), as pure
 * functions; the per-target sync states are in tasks-sync-fieldstate.int.spec.ts. Nothing here touches the database or the network.
 */
import { describe, expect, it } from 'vitest'

import { afterUnapplied, nextToSend, planChange, settleUnknownUpdate, targetOf, type PlanRow } from '@/tasks/sync/outboxPlan'

const row = (over: Partial<PlanRow> & { id: number }): PlanRow => ({ target: 'title', state: 'waiting', createdAt: String(over.id).padStart(4, '0'), ...over })

describe('planChange: one row per target, supersession, net intent', () => {
  it("a newer title change supersedes a waiting, held or backing-off one, and records the target's base now", () => {
    const rows = [row({ id: 1, state: 'waiting', base: 'O' }), row({ id: 2, state: 'held', base: 'O2' }), row({ id: 3, state: 'failed', base: 'O3' })]
    const p = planChange(rows, { target: 'title', base: 'B', value: 'new', equalsBase: false })
    expect(p.supersede.sort()).toEqual([1, 2, 3])
    expect(p.create).toBe(true)
    expect(p.base).toBe('B') // the target's base now, never an old row's (the pre-send check reads the target)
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
    // A create that ended not-applied still made its issue, so its dependants go.
    expect(nextToSend([{ ...create, state: 'not-applied' }, comment], now)?.id).toBe(2)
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

describe('settleUnknownUpdate (T10–T12)', () => {
  it('landed: sent', () => {
    expect(settleUnknownUpdate({ remoteKnown: true, remoteEqualsSent: true, newerRow: false })).toBe('sent')
  })
  it('did not land, with a newer row: superseded (the newer row carries the edit on)', () => {
    expect(settleUnknownUpdate({ remoteKnown: true, remoteEqualsSent: false, newerRow: true })).toBe('superseded')
    expect(settleUnknownUpdate({ remoteKnown: false, remoteEqualsSent: false, newerRow: true })).toBe('superseded')
  })
  it("did not land, and no newer row: held for review, never superseded (the lead's third review)", () => {
    expect(settleUnknownUpdate({ remoteKnown: true, remoteEqualsSent: false, newerRow: false })).toBe('review')
  })
  it('nothing read yet, and no newer row: still unknown', () => {
    expect(settleUnknownUpdate({ remoteKnown: false, remoteEqualsSent: false, newerRow: false })).toBe('unknown')
  })
})
