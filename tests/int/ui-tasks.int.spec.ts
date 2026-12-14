// @vitest-environment jsdom
/** UX/UI for tasks T1: the plain view helpers, task saved views, the board's keyboard move and the review prompt. */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const noSearch = new URLSearchParams()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => '/tasks', useSearchParams: () => noSearch }))
vi.mock('@/prefs/PrefsProvider', async () => {
  const { DEFAULT_PREFS } = await import('@/prefs/schema')
  return { usePrefs: () => ({ prefs: DEFAULT_PREFS, set: () => {} }) }
})
const changeReview = vi.fn()
vi.mock('@/components/app/reviewActions', () => ({ changeReview: (...a: unknown[]) => changeReview(...a), markPublished: vi.fn() }))

import { TaskBoard } from '@/components/app/TaskBoard'
import { TaskBrowser } from '@/components/app/TaskBrowser'
import { ReviewPanel } from '@/components/app/VersionPanels'
import { readError } from '@/components/app/taskApi'
import { changeText } from '@/components/app/taskDetailView'
import { applyMove, countText, groupRows, loadedText, moveBody, queryUrl } from '@/components/app/taskQueryView'
import type { QueryRow } from '@/components/app/taskQueryView'
import { dueState, safeColor } from '@/components/app/tasksView'
import { cleanViews, fileViews, readTaskFilter, taskViews, writeTaskFilter } from '@/prefs/filterState'

const options = { profiles: [{ id: 1, name: 'Ada' }, { id: 2, name: 'Bo' }], labels: [], milestones: [{ id: 7, name: 'Alpha' }], assets: [], versions: [], projects: [] }
const row = (id: number, patch: Partial<QueryRow> = {}): QueryRow => ({ id, title: `Task ${id}`, status: 'todo', priority: 'none', dueDate: null, milestone: null, asset: null, version: null, assignees: [], labels: [], fileCount: 0, updatedAt: '2026-11-25T00:00:00.000Z', ...patch })

describe('task helpers', () => {
  it('compares due dates as calendar days: overdue before today, soon through today plus 6, done never overdue', () => {
    expect(['2026-11-24', '2026-11-25', '2026-12-01', '2026-12-02'].map((d) => dueState(d, 'todo', '2026-11-25'))).toEqual(['overdue', 'soon', 'soon', 'later'])
    expect(dueState('2026-01-01', 'done', '2026-11-25')).toBe('later')
  })

  it('groups loaded rows under server counts, a two-assignee task in both, and keeps empty board columns', () => {
    const groups = groupRows('assignee', [row(1, { assignees: [1, 2] }), row(2)], [{ key: 1, count: 5 }], options, [2])
    expect(groups.map((g) => [g.label, g.count, g.rows.map((r) => r.id)])).toEqual([['Bo', 1, [1]], ['Ada', 5, [1]], ['Unassigned', 1, [2]]])
  })

  it('shows a capped count as a lower bound, never below the rows on screen', () => {
    expect([countText(1000, true), countText(3, true), countText(1200)]).toEqual(['1,000+', '3+', '1,200'])
    expect([loadedText(100, 1000, true), loadedText(1100, 1000, true), loadedText(2, 2)]).toEqual(['100 of 1,000+ loaded', '1,100+', '2'])
  })

  it('sends from only for an assignee move, which keeps the other assignees; sort uses a leading minus', () => {
    const r = row(1, { assignees: [1, 2] })
    expect(moveBody('assignee', r, 1, null)).toEqual({ field: 'assignee', from: 1, value: null, expectedUpdatedAt: r.updatedAt })
    expect(moveBody('status', r, 'todo', 'done')).not.toHaveProperty('from')
    expect(applyMove('assignee', r, 1, null, 'x').assignees).toEqual([2])
    expect(new URL(queryUrl(3, { mode: 'all', clauses: [] }, { sort: 'updated', dir: 'desc' }), 'http://x').searchParams.get('sort')).toBe('-updated')
  })

  it('keeps file views as they were, keeps task views, and allows one name in each kind', () => {
    const file = { id: 'a', name: 'Mine', layout: 'list', sort: { key: 'name', dir: 'asc' }, filters: { mode: 'all', clauses: [] } }
    const task = { scope: 'tasks', id: 'b', name: 'Mine', layout: 'board', sort: { key: 'due', dir: 'asc' }, filters: { mode: 'all', clauses: [{ field: 'assignee', op: 'is', value: 'me' }] } }
    const all = cleanViews([file, task, { ...task, id: 'c' }, { ...task, id: 'd', name: 'Bad', filters: { mode: 'all', clauses: [{ field: 'due', op: 'contains', value: 'x' }] } }])
    expect(fileViews(all)).toEqual([file])
    expect(taskViews(all).map((v) => v.id)).toEqual(['b'])
    const p = new URLSearchParams()
    writeTaskFilter(p, taskViews(all)[0]!.filters)
    p.append('c', 'nonsense:is:1')
    expect(readTaskFilter(p)).toEqual(taskViews(all)[0]!.filters)
  })

  it('words the change log and server errors, and refuses a colour that is not #rrggbb', () => {
    expect(changeText({ id: 1, at: '', who: null, field: 'assignees', from: [], to: [2, 9] }, options)).toBe('Changed assignees from nothing to Bo, #9')
    expect(changeText({ id: 2, at: '', who: null, field: 'description', from: null, to: null }, options)).toBe('Edited the description')
    // Writes to a linked issue read as sentences, never as stored JSON.
    expect(changeText({ id: 3, at: '', who: null, field: 'github:title', from: { value: { title: 'Old' } }, to: { value: { kind: 'text', text: 'New' } } }, options)).toBe('Saved the title to GitHub: New (it replaced: Old)')
    expect(changeText({ id: 4, at: '', who: null, field: 'github:labels:a:b', from: { value: { labels: [] } }, to: { value: { kind: 'present', present: true } } }, options)).toBe('Saved to GitHub: label “a:b” added')
    expect(changeText({ id: 5, at: '', who: null, field: 'github:state:mine-kept', from: null, to: { value: { kind: 'state', state: 'closed', stateReason: 'not_planned' } } }, options)).toBe('Used GitHub’s open or closed state. Yours, not sent, was: closed as won’t do')
    expect(changeText({ id: 6, at: '', who: null, field: 'github:body:unsure', from: null, to: { value: { kind: 'text', text: '' } } }, options)).toBe('Sent the description to GitHub and got no answer. Yours was: (empty)')
    expect(changeText({ id: 7, at: '', who: null, field: 'github-created', from: null, to: { repo: 'studio/game', number: 3 } }, options)).toBe('Created issue studio/game#3 on GitHub')
    // What the server writes now: the tracker-neutral names.
    expect(changeText({ id: 8, at: '', who: null, field: 'remote:title', from: { value: { title: 'Old' } }, to: { value: { kind: 'text', text: 'New' } } }, options)).toBe('Saved the title to GitHub: New (it replaced: Old)')
    expect(changeText({ id: 9, at: '', who: null, field: 'remote:assignees:e2e-user:mine-kept', from: null, to: { value: { kind: 'present', present: true } } }, options)).toMatch(/^Used GitHub’s /)
    expect(changeText({ id: 10, at: '', who: null, field: 'remote-created', from: null, to: { repo: 'studio/game', number: 4 } }, options)).toBe('Created issue studio/game#4 on GitHub')
    expect(
      changeText(
        {
          id: 11,
          at: '',
          who: null,
          field: 'remote:labels',
          from: { value: ['bug', 'needs-art'] },
          to: { value: [{ id: 7, name: 'slow-save' }, { id: 6, name: 'slow-made' }] },
        },
        options,
      ),
    ).toBe('Saved the label to GitHub: slow-save, slow-made (it replaced: bug, needs-art)')
    expect(readError({ errors: [{ message: 'Invalid', data: { errors: [{ path: 'title', message: 'Too long.' }] } }] }, 'x')).toEqual({ error: 'Too long.', fieldErrors: { title: 'Too long.' } })
    expect(safeColor('red;background:url(x)')).toBeNull()
  })
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as typeof window.matchMedia
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
})
beforeEach(() => {
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const mount = (node: React.ReactElement) => act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node)))
const q = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)
/** Opens the card's Move menu, then chooses a column. Opening it moves nothing. */
const move = async (from: string, to: string) => {
  await act(async () => q(`[data-column="${from}"] [data-testid="board-move"]`)!.click())
  await act(async () => q(`[data-testid="board-move-to"][data-value="${to}"]`)!.click())
}

describe('board', () => {
  function Board({ onStale }: { onStale: () => void }) {
    const [rows, setRows] = React.useState([row(1)])
    return React.createElement(TaskBoard, { by: 'status', rows, counts: [], options, onStale, onMoved: (next: QueryRow) => setRows([next]) })
  }

  it('moves a card from its menu, keeps focus on it in the new column, and refreshes on a conflict', async () => {
    const calls: [string, unknown][] = []
    let status = 200
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push([url, JSON.parse(String(init.body))])
      return new Response(JSON.stringify(status === 200 ? { doc: { updatedAt: 'later' } } : { error: 'changed' }), { status })
    })
    const stale = vi.fn()
    await mount(React.createElement(Board, { onStale: stale }))
    await move('todo', 'done')
    expect(calls[0]).toEqual(['/runtime/tasks/1/move', { field: 'status', value: 'done', expectedUpdatedAt: '2026-11-25T00:00:00.000Z' }])
    expect(document.activeElement).toBe(q('[data-column="done"] [data-card="1"] [data-testid="board-move"]'))
    status = 409
    await move('done', 'blocked')
    expect(stale).toHaveBeenCalledTimes(1)
    expect(q('[data-testid="board-message"]')!.textContent).toContain('changed elsewhere')
  })

  it('shows assignee people on board cards and omits redundant single-person rows in assignee columns', async () => {
    const peopleOne = [{ key: 'u:1', name: 'Ada', login: null, avatar: null, me: false }]
    const peopleTwo = [
      { key: 'u:1', name: 'Ada', login: null, avatar: null, me: false },
      { key: 'u:2', name: 'Bo', login: null, avatar: null, me: false },
    ]
    const statusRows = [row(1, { people: peopleOne })]
    await mount(React.createElement(TaskBoard, { by: 'status', rows: statusRows, counts: [{ key: 'todo', count: 1 }], options, onMoved: () => {}, onStale: () => {} }))
    expect(q('[data-testid="board-card-people"] [data-testid="task-person"]')!.textContent).toContain('Ada')

    const assigneeRows = [
      row(1, { assignees: [1], people: peopleOne }),
      row(2, { assignees: [1, 2], people: peopleTwo }),
    ]
    await mount(React.createElement(TaskBoard, { by: 'assignee', rows: assigneeRows, counts: [{ key: 1, count: 2 }, { key: 2, count: 1 }], options, onMoved: () => {}, onStale: () => {} }))
    expect(q('[data-card="1"] [data-testid="board-card-people"]')).toBeNull()
    expect(q('[data-card="2"] [data-testid="board-card-people"]')).not.toBeNull()
  })
})

describe('list counts', () => {
  it('says 1,000+ for a capped total and explains a short search', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ rows: [row(1)], nextCursor: 'n', total: 1000, capped: true, titleOnly: true })))
    await mount(React.createElement(TaskBrowser, { projectId: 1, options }))
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))))
    expect(q('[data-testid="tasks-count"]')!.textContent).toBe('1,000+ tasks, 1 loaded')
    expect(q('[data-testid="tasks-title-only"]')!.textContent).toContain('type 3+ letters to search descriptions')
  })
})

describe('review form', () => {
  const box = () => q<HTMLInputElement>('[data-testid="review-create-task"]')
  const press = (testId: string) => act(async () => q(`[data-testid="${testId}"]`)!.click())

  it('offers the task only under needs changes: ticked on the change into it, not on a follow-up, never when the project says no', async () => {
    await mount(React.createElement(ReviewPanel, { key: 'a', versionId: 1, status: 'pending' }))
    expect(box()).toBeNull()
    await press('review-set-needs-changes')
    expect(box()!.checked).toBe(true)
    await mount(React.createElement(ReviewPanel, { key: 'b', versionId: 1, status: 'needs-changes' }))
    expect(box()!.checked).toBe(false)
    await mount(React.createElement(ReviewPanel, { key: 'c', versionId: 1, status: 'pending', createTaskDefault: false }))
    await press('review-set-needs-changes')
    expect(box()!.checked).toBe(false)
    changeReview.mockResolvedValue({ ok: true, changed: true })
    await press('review-submit')
    expect(changeReview).toHaveBeenLastCalledWith(1, 'needs-changes', '', false)
  })

  it('asks before closing linked tasks on approval, and closes nothing on "Not now"', async () => {
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    changeReview.mockResolvedValue({ ok: true, changed: true, openLinkedTasks: [4, 5] })
    await mount(React.createElement(ReviewPanel, { versionId: 1, status: 'pending' }))
    await press('review-set-approved')
    await press('review-submit')
    expect(q('[data-testid="review-done-prompt"]')!.textContent).toContain('Mark 2 linked tasks done?')
    await press('review-done-no')
    expect(q('[data-testid="review-done-prompt"]')).toBeNull()
    expect(fetched).not.toHaveBeenCalled()
  })
})
