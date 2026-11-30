import { describe, expect, it } from 'vitest'

import { alsoSendsText, connectionText, needsYouText, RACE_NOTE, sayRow, sayTarget, setChangeText, STATE_LABEL } from '@/components/tasks/github/twoWayView'
import { WORST_FIRST } from '@/tasks/sync/screenState'
import { HOLD_REASONS, SEND_ERRORS, type MatchCandidate, type RowView } from '@/tasks/sync/screenTypes'

const row = (over: Partial<RowView>): RowView => ({ key: 'k1', state: 'waiting', ...over })
const ids = (said: { actions: { id: string }[] } | null) => said?.actions.map((a) => a.id)
const two: MatchCandidate[] = [1, 2].map((n) => ({ number: n, title: `Issue ${n}`, url: `https://example.invalid/${n}`, at: '2026-01-02T03:04:00.000Z' }))

describe('two-way sync wording', () => {
  it('gives every hold reason its own line, ending as a sentence, with a way out or a cause to remove', () => {
    const lines = HOLD_REASONS.map((holdReason) => sayRow(row({ state: 'held', holdReason }), 'update')!)
    expect(new Set(lines.map((l) => l.line)).size).toBe(HOLD_REASONS.length)
    for (const said of lines) {
      expect(said.line).toMatch(/\.$/)
      expect(said.actions.length).toBeGreaterThan(0)
      expect(said.rowKey).toBe('k1')
    }
  })

  it('offers review only where it can send now', () => {
    expect(ids(sayRow(row({ state: 'held', holdReason: 'needs-confirmation' }), 'update'))).toContain('review')
    for (const holdReason of ['paused', 'signed-out', 'waits-for-issue', 'label-gone'] as const) {
      expect(ids(sayRow(row({ state: 'held', holdReason }), 'update'))).not.toContain('review')
    }
    expect(ids(sayRow(row({ state: 'held', holdReason: 'missing' }), 'update', {}, { missing: true }))).not.toContain('review')
  })

  it('never offers to send an unknown create or comment again before a full sync has looked and found nothing', () => {
    for (const kind of ['create', 'comment'] as const) {
      expect(ids(sayRow(row({ state: 'unknown' }), kind))).toEqual([])
      expect(ids(sayRow(row({ state: 'unknown', matches: two }), kind))).toEqual(['choose-match'])
      // Several matches come first, even after a full pass.
      expect(ids(sayRow(row({ state: 'unknown', matches: two, lookDone: true }), kind))).toEqual(['choose-match'])
      expect(ids(sayRow(row({ state: 'unknown', lookDone: true }), kind))).toEqual(['look', 'send-again', 'stop-tracking'])
    }
  })

  it('never offers to send an unknown update again, and never calls it not sent', () => {
    const said = sayRow(row({ state: 'unknown', lookDone: true }), 'update')!
    expect(said.state).toBe('check')
    expect(ids(said)).toEqual([])
    expect(said.line).not.toContain('Not sent')
  })

  it('says why a send failed in its own words, and when it tries again', () => {
    for (const error of SEND_ERRORS) expect(sayRow(row({ state: 'failed', error }), 'update')!.line).toMatch(/^Not sent: .+\.$/)
    expect(sayRow(row({ state: 'failed', error: 'network', retryAt: '2026-01-02T03:04:00.000Z' }), 'update', { time: () => '03:04' })!.line).toContain('try again at 03:04')
  })

  it('says nothing for a finished row', () => {
    for (const state of ['sent', 'not-applied'] as const) expect(sayRow(row({ state }), 'update')).toBeNull()
  })

  it('puts a conflict and a choice before any waiting row', () => {
    expect(sayTarget({ state: 'conflict', rows: [row({ state: 'held' })] }).state).toBe('choice')
    expect(ids(sayTarget({ state: 'conflict', rows: [] }))).toEqual(['choose'])
    expect(sayTarget({ state: 'choice-pending', reason: 'setup-fill', rows: [] }).line).toBe('Only one side has a value.')
  })

  it('shows a value GitHub did not apply as that, never as synced', () => {
    const said = sayTarget({ state: 'choice-pending', reason: 'not-applied', rows: [] })
    expect(said.state).toBe('not-applied')
    // Nothing is replaced from the line itself: it leads to the block that shows both values.
    expect(ids(said)).toEqual(['choose'])
  })

  it('stops saying a cause is there once it has passed, and offers the review then', () => {
    for (const holdReason of ['paused', 'signed-out'] as const) {
      const held = row({ state: 'held', holdReason })
      expect(ids(sayRow(held, 'update', { banner: holdReason }))).toEqual(['discard'])
      const after = sayRow(held, 'update', { banner: null })!
      expect(ids(after)).toEqual(['review', 'discard'])
      expect(after.line).toMatch(/^Held (while|when) .*Review it to send\.$/)
    }
    for (const holdReason of ['missing', 'moved'] as const) {
      expect(ids(sayRow(row({ state: 'held', holdReason }), 'update', {}, { [holdReason]: true }))).toEqual(['discard'])
      expect(ids(sayRow(row({ state: 'held', holdReason }), 'update'))).toEqual(['review', 'discard'])
    }
  })

  it('warns of a duplicate on the line that offers to send again', () => {
    expect(sayRow(row({ state: 'unknown', lookDone: true }), 'comment')!.line).toContain('can make a duplicate')
  })

  it('offers no syncing of a kept field while there is no issue yet', () => {
    const kept = { state: 'kept' as const, reason: 'kept-different' as const, rows: [] }
    expect(ids(sayTarget(kept))).toEqual(['sync-again'])
    expect(ids(sayTarget(kept, {}, { noIssue: true }))).toEqual([])
  })

  it('takes the worst of several rows, so a newer waiting edit does not hide an unknown one', () => {
    const said = sayTarget({ state: 'local-pending', rows: [row({ key: 'a', state: 'unknown' }), row({ key: 'b', state: 'waiting' })] })
    expect(said.state).toBe('check')
    expect(said.rowKey).toBe('a')
  })

  it('never shows a pending edit as synced, with or without a row', () => {
    expect(sayTarget({ state: 'local-pending', rows: [] }).state).toBe('waiting')
    expect(sayTarget({ state: 'clean', rows: [] })).toEqual({ state: 'synced', line: '', actions: [] })
  })

  it('puts a missing or moved issue before everything else', () => {
    expect(sayTarget({ state: 'conflict', rows: [] }, { missing: true }).state).toBe('missing')
    expect(sayTarget({ state: 'clean', rows: [] }, { moved: true }).state).toBe('moved')
  })

  it('has a label for every shared screen state, and for no other', () => {
    expect(Object.keys(STATE_LABEL).sort()).toEqual([...WORST_FIRST].sort())
  })

  it('writes the small sentences with the right number and nothing for nothing', () => {
    expect(needsYouText(0, 0)).toBe('')
    expect(needsYouText(1, 0)).toBe('GitHub: 1 needs you')
    expect(needsYouText(2, 3)).toBe('GitHub: 2 need you, 3 waiting')
    expect(setChangeText(['bug'], ['ui', 'qa'])).toBe('adds bug; removes ui, qa')
    expect(setChangeText([], [])).toBe('')
    expect(alsoSendsText('o/r', [])).toBe('')
    expect(alsoSendsText('o/r', ['title', 'closes the issue'])).toBe('Saving also sends to o/r: title, closes the issue.')
  })

  it('never promises that GitHub’s side cannot be replaced', () => {
    expect(RACE_NOTE).toContain('checks GitHub just before sending')
    expect(RACE_NOTE).not.toMatch(/can.t overwrite|never overwrite/i)
    expect(connectionText('visibility-changed', 'o/r')).toContain('o/r')
  })
})
