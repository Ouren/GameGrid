/** When the open Overview must count again: the fingerprint of the scan state (src/components/app/overviewSignature.ts). */
import { describe, expect, it } from 'vitest'

import { auditSignature, auditsMayChange, scanSignature, wantsRefresh, type ScanStatus } from '@/components/app/overviewSignature'

const report = { added: 4003, changed: 0, removed: 0, moved: 0, restored: 0, errors: 0, guarded: false, durationMs: 15872 }
const watching: ScanStatus = { id: '1', state: 'watching', lastReconcile: report }

describe('wantsRefresh', () => {
  it('asks once for a new state, and never for the one on screen', () => {
    expect(wantsRefresh('a', 'a', null)).toBe(false)
    expect(wantsRefresh('b', 'a', null)).toBe(true)
    expect(wantsRefresh('b', 'a', 'b')).toBe(false)
    expect(wantsRefresh('c', 'a', 'b')).toBe(true)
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

  it('changes when a later scan reports, when the folder goes offline, and when a folder comes or goes', () => {
    const seen = scanSignature([watching])
    expect(scanSignature([{ ...watching, lastReconcile: { ...report, added: 0, removed: 1, durationMs: 12 } }])).not.toBe(seen)
    expect(scanSignature([{ ...watching, state: 'offline' }])).not.toBe(seen)
    expect(scanSignature([watching, { id: '2', state: 'starting' }])).not.toBe(seen)
    expect(scanSignature([])).not.toBe(seen)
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
