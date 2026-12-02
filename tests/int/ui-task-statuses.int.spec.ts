/**
 * The seven task statuses on the page: the same list and order as the server's, each with a word, a glyph that
 * differs from every other (colour is never the only sign) and a colour.
 */
import { describe, expect, it } from 'vitest'

import { STATUS_COLOR, STATUS_GLYPH, TASK_STATUSES, statusWord } from '@/components/app/tasksView'
import { boardKeys } from '@/components/app/taskQueryView'
import { TASK_STATUSES as SERVER_STATUSES } from '@/tasks/constants'

describe('task statuses on the page', () => {
  it('are the server’s list in the server’s order', () => {
    expect([...TASK_STATUSES]).toEqual([...SERVER_STATUSES])
    expect([...TASK_STATUSES]).toEqual(['backlog', 'todo', 'in-progress', 'in-review', 'blocked', 'done', 'cancelled'])
  })

  it('each have a word, a colour and a glyph of their own', () => {
    expect(TASK_STATUSES.map(statusWord)).toEqual(['Backlog', 'To do', 'In progress', 'In review', 'Blocked', 'Done', 'Cancelled'])
    const glyphs = TASK_STATUSES.map((s) => STATUS_GLYPH[s])
    expect(glyphs.every(Boolean)).toBe(true)
    expect(new Set(glyphs).size).toBe(TASK_STATUSES.length)
    expect(TASK_STATUSES.every((s) => STATUS_COLOR[s])).toBe(true)
  })

  it('give the board one column each, in that order', () => {
    expect(boardKeys('status', { profiles: [], labels: [], milestones: [], assets: [], versions: [], projects: [] })).toEqual([...TASK_STATUSES])
  })
})
