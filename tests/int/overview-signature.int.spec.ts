/** When the open Overview must count again: the fingerprint of the scan state (src/components/app/overviewSignature.ts). */
import { describe, expect, it } from 'vitest'

import { ASK_AGAIN_MS, auditSignature, auditsMayChange, scanSignature, wantsRefresh, type ScanStatus } from '@/components/app/overviewSignature'

const watching: ScanStatus = { id: '1', state: 'watching', revision: 1 }

describe('wantsRefresh', () => {
  it('asks for a new state, not again at once, and never for the one on screen', () => {
    const asked = { state: 'b', at: 1000 }
    expect(wantsRefresh('a', 'a', null, 1000)).toBe(false)
    expect(wantsRefresh('b', 'a', null, 1000)).toBe(true)
    expect(wantsRefresh('b', 'a', asked, 1000 + ASK_AGAIN_MS - 1)).toBe(false)
    expect(wantsRefresh('c', 'a', asked, 1001)).toBe(true)
  })

  it('asks again when the answer never arrived, but rarely: a lost request must not leave the old numbers for good', () => {
    expect(wantsRefresh('b', 'a', { state: 'b', at: 1000 }, 1000 + ASK_AGAIN_MS)).toBe(true)
    expect(ASK_AGAIN_MS).toBeGreaterThanOrEqual(10_000)
  })
})

describe('audit runs behind the health summary', () => {
  const run = { id: 4, status: 'done' }
  it('changes when a run appears, finishes or goes out of date', () => {
    const seen = auditSignature([{ id: 'naming', lastRun: run }])
    expect(auditSignature([{ id: 'naming', lastRun: { id: 5, status: 'queued' } }])).not.toBe(seen)
    expect(auditSignature([{ id: 'naming', lastRun: { ...run, stale: true } }])).not.toBe(seen)
    expect(auditSignature([{ id: 'naming', lastRun: run }])).toBe(seen)
  })
  it('is watched only while a run can arrive or finish by itself', () => {
    expect(auditsMayChange([{ id: 'naming', lastRun: run }])).toBe(false)
    expect(auditsMayChange([{ id: 'naming', afterScan: true, lastRun: run }])).toBe(true)
    expect(auditsMayChange([{ id: 'naming', lastRun: { id: 5, status: 'running' } }])).toBe(true)
  })
})

describe('scanSignature', () => {
  it('changes when a first scan finishes', () => {
    expect(scanSignature([{ id: '1', state: 'starting' }])).not.toBe(scanSignature([watching]))
  })

  it('changes when a later scan changes something, when the folder goes offline, and when a folder comes or goes', () => {
    const seen = scanSignature([watching])
    expect(scanSignature([{ ...watching, revision: 2 }])).not.toBe(seen)
    expect(scanSignature([{ ...watching, state: 'offline' }])).not.toBe(seen)
    expect(scanSignature([watching, { id: '2', state: 'starting' }])).not.toBe(seen)
    expect(scanSignature([])).not.toBe(seen)
  })

  // The failure this replaces: the page was counted when the last report was an empty scan of 2 ms. A scan then
  // added a file and a second, empty one of 2 ms replaced its report before the page looked. Two empty scans of a
  // tiny folder took the same time in 26% of 200 measured pairs, so the reports compared equal and "2" stayed.
  it('still differs when an empty scan with an equal report followed the scan that changed something', () => {
    const empty = { added: 0, changed: 0, removed: 0, moved: 0, restored: 0, errors: 0, guarded: false, durationMs: 2 }
    const counted = { id: '1', state: 'watching', revision: 1, lastReconcile: empty } as ScanStatus
    const later = { id: '1', state: 'watching', revision: 2, lastReconcile: { ...empty } } as ScanStatus
    expect(scanSignature([later])).not.toBe(scanSignature([counted]))
  })

  it('stays the same after a scan that changed nothing, however long it took', () => {
    const quick = { ...watching, lastReconcile: { added: 0, durationMs: 2 } } as ScanStatus
    const slow = { ...watching, lastReconcile: { added: 0, durationMs: 700 } } as ScanStatus
    expect(scanSignature([slow])).toBe(scanSignature([quick]))
  })

  it('stays the same for progress that changes no count, so the page is not reloaded every few seconds', () => {
    const busy = { ...watching, phase: 'analyzing', pendingAnalysis: 12, analysisDone: 3, filesSeen: 100 } as ScanStatus
    expect(scanSignature([busy])).toBe(scanSignature([watching]))
  })

  it('does not depend on the order the folders are listed in, or on the type of an id', () => {
    const other: ScanStatus = { id: 2, state: 'starting' }
    expect(scanSignature([watching, other])).toBe(scanSignature([{ ...other, id: '2' }, watching]))
  })
})
