/**
 * The screens' shared state (src/tasks/sync/screenState.ts) and contract (screenTypes.ts): one
 * ranking for the panel, lists, the board filter and the nav count, and fixed lists the outbox
 * collection and the screens share. Pure: no database, no network.
 */
import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import type { OutboxState } from '@/tasks/sync/outboxPlan'
import { NEEDS_YOU, WORST_FIRST, rowScreenState, screenStateOf, worstState } from '@/tasks/sync/screenState'
import { OUTBOX_STATES, type RowState } from '@/tasks/sync/screenTypes'

describe('screenStateOf: one state per target', () => {
  const t = (state: Parameters<typeof screenStateOf>[0]['state'], rows: string[] = [], reason?: 'not-applied' | 'setup-fill' | 'kept-local') => ({ state, reason, rows: rows.map((s) => ({ state: s })) })

  it('a missing or moved issue outranks everything', () => {
    expect(screenStateOf(t('conflict', ['failed']), { missing: true })).toBe('missing')
    expect(screenStateOf(t('conflict', ['failed']), { moved: true })).toBe('moved')
  })
  it('a conflict or a choice comes next; a not-applied choice says so', () => {
    expect(screenStateOf(t('conflict', ['held']))).toBe('choice')
    expect(screenStateOf(t('choice-pending', [], 'setup-fill'))).toBe('choice')
    expect(screenStateOf(t('choice-pending', [], 'not-applied'))).toBe('not-applied')
  })
  it('then the worst live row; finished rows say nothing', () => {
    expect(screenStateOf(t('local-pending', ['waiting', 'unknown']))).toBe('check')
    expect(screenStateOf(t('local-pending', ['waiting', 'failed', 'held']))).toBe('not-sent')
    expect(screenStateOf(t('kept', ['sent', 'superseded']))).toBe('kept')
    expect(screenStateOf(t('clean', ['sent']))).toBe('synced')
  })
  it('an edit with no row yet is waiting; a kept target is kept', () => {
    expect(screenStateOf(t('local-pending'))).toBe('waiting')
    expect(screenStateOf(t('kept', [], 'kept-local'))).toBe('kept')
    expect(screenStateOf(t('clean'))).toBe('synced')
  })
  it('every live row state has a screen state, and only the finished ones have none', () => {
    for (const s of OUTBOX_STATES) {
      const finished = s === 'sent' || s === 'not-applied' || s === 'superseded' || s === 'discarded' || s === 'untracked'
      expect(rowScreenState({ state: s }) === null, s).toBe(finished)
    }
  })
  it('the worst of a task, and what needs the person', () => {
    expect(worstState(['synced', 'waiting', 'held'])).toBe('held')
    expect(worstState([])).toBe('synced')
    expect(WORST_FIRST.filter((s) => NEEDS_YOU.has(s))).toEqual(['missing', 'moved', 'choice', 'check', 'not-sent', 'not-applied', 'held'])
  })
})

describe('the shared contract', () => {
  it("the outbox's states are the plan's states", () => {
    const a: OutboxState[] = [...OUTBOX_STATES]
    const b: RowState[] = a
    expect(new Set(b).size).toBe(OUTBOX_STATES.length)
  })
  it('screenTypes.ts and screenState.ts import no server code (client components use them)', () => {
    for (const f of ['screenTypes.ts', 'screenState.ts']) {
      const src = fs.readFileSync(path.join(process.cwd(), 'src/tasks/sync', f), 'utf8')
      const imports = [...src.matchAll(/^import\s+(type\s+)?.*from\s+'([^']+)'/gm)]
      for (const m of imports) expect(m[1], `${f}: ${m[2]} must be a type-only import`).toBe('type ')
    }
  })
})
