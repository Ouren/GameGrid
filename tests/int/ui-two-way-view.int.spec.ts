import { describe, expect, it } from 'vitest'

import {
  alsoSendsText,
  connectionText,
  HOLD_REASONS,
  NEEDS_YOU,
  needsYouText,
  RACE_NOTE,
  sayRow,
  sayTarget,
  SEND_ERRORS,
  setChangeText,
  STATE_LABEL,
  WORST_FIRST,
  worstState,
  type RowView,
} from '@/components/tasks/github/twoWayView'
import { TaskOutbox } from '@/collections/TaskSync'

const row = (over: Partial<RowView>): RowView => ({ key: 'k1', state: 'waiting', ...over })
const ids = (said: { actions: { id: string }[] } | null) => said?.actions.map((a) => a.id)

/** The options of a select field of the outbox collection, as the database allows them. */
const options = (name: string): string[] => {
  const field = TaskOutbox.fields.find((f) => 'name' in f && f.name === name) as { options: string[] }
  return field.options
}

describe('two-way sync wording', () => {
  it('knows every hold reason and error the outbox can hold, and no other', () => {
    expect([...HOLD_REASONS].sort()).toEqual([...options('holdReason')].sort())
    expect([...SEND_ERRORS].sort()).toEqual([...options('error')].sort())
  })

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
    for (const holdReason of ['paused', 'signed-out', 'missing', 'waits-for-issue', 'label-gone'] as const) {
      expect(ids(sayRow(row({ state: 'held', holdReason }), 'update'))).not.toContain('review')
    }
  })

  it('never offers to send an unknown create or comment again before a full sync has looked and found nothing', () => {
    for (const kind of ['create', 'comment'] as const) {
      expect(ids(sayRow(row({ state: 'unknown' }), kind))).toEqual([])
      expect(ids(sayRow(row({ state: 'unknown', matches: 2 }), kind))).toEqual(['choose-match'])
      // Several matches come first, even after a full pass.
      expect(ids(sayRow(row({ state: 'unknown', matches: 2, lookDone: true }), kind))).toEqual(['choose-match'])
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
    for (const state of ['sent', 'not-applied', 'superseded', 'discarded', 'untracked'] as const) expect(sayRow(row({ state }), 'update')).toBeNull()
  })

  it('puts a conflict and a choice before any waiting row', () => {
    expect(sayTarget({ state: 'conflict', rows: [row({ state: 'held' })] }).state).toBe('choice')
    expect(ids(sayTarget({ state: 'conflict', rows: [] }))).toEqual(['choose'])
    expect(sayTarget({ state: 'choice-pending', reason: 'setup-fill', rows: [] }).line).toBe('Only one side has a value.')
  })

  it('shows a value GitHub did not apply as that, never as synced', () => {
    const said = sayTarget({ state: 'choice-pending', reason: 'not-applied', rows: [] })
    expect(said.state).toBe('not-applied')
    expect(ids(said)).toEqual(['keep-local', 'take-github'])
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

  it('orders and labels every screen state once, and counts only those that wait for the person', () => {
    expect([...WORST_FIRST].sort()).toEqual(Object.keys(STATE_LABEL).sort())
    expect(worstState(['synced', 'waiting', 'held', 'sending'])).toBe('held')
    expect(worstState([])).toBe('synced')
    for (const state of ['sending', 'waiting', 'kept', 'synced'] as const) expect(NEEDS_YOU.has(state)).toBe(false)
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
