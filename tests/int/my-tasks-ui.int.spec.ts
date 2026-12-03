// @vitest-environment jsdom
/**
 * My tasks is the task browser over every project: assigned to me and not finished until a filter says otherwise, grouped by
 * when it is due, with the project on each row and quick filters that are plain clauses. Modules under test: TaskBrowser.tsx
 * (mine mode), taskQueryView.ts (the query URL, the When and Project groups). The query is replaced by a stub.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const params = vi.hoisted(() => ({ value: new URLSearchParams() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => '/tasks/mine', useSearchParams: () => params.value }))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/prefs/PrefsProvider', async () => {
  const { DEFAULT_PREFS } = await import('@/prefs/schema')
  return { usePrefs: () => ({ prefs: DEFAULT_PREFS, set: () => {} }) }
})

import { TaskBrowser } from '@/components/app/TaskBrowser'
import { groupLabel, groupRows, queryUrl, rowKeys } from '@/components/app/taskQueryView'
import type { QueryRow } from '@/components/app/taskQueryView'

const options = { profiles: [{ id: 1, name: 'Ada' }], labels: [], milestones: [], assets: [], versions: [], projects: [{ id: 1, name: 'Game' }, { id: 2, name: 'Tools' }] }
const row = (id: number, patch: Partial<QueryRow> = {}): QueryRow => ({ id, title: `Task ${id}`, status: 'todo', priority: 'none', dueDate: null, milestone: null, asset: null, version: null, assignees: [1], labels: [], fileCount: 0, updatedAt: '2026-11-25T00:00:00.000Z', project: 1, projectName: 'Game', ...patch })

describe('the My tasks data', () => {
  it('searches every project, asks for the quick counts, and puts a task under one When and one Project', () => {
    const url = new URL(queryUrl('all', { mode: 'all', clauses: [] }, { sort: 'due', dir: 'asc', group: 'when', quick: true }), 'http://x')
    expect([url.searchParams.get('project'), url.searchParams.get('quick'), url.searchParams.get('group')]).toEqual(['all', '1', 'when'])
    expect(new URL(queryUrl(3, { mode: 'all', clauses: [] }, { sort: 'due', dir: 'asc' }), 'http://x').searchParams.has('quick')).toBe(false)
    const today = '2026-12-02'
    const when = (dueDate: string | null, status = 'todo') => rowKeys('when', row(1, { dueDate, status }), today)
    expect([when('2026-12-01'), when(today), when('2026-12-08'), when('2027-02-01'), when(null), when('2026-12-01', 'done')]).toEqual([['overdue'], ['today'], ['next-7-days'], ['later'], ['none'], ['earlier']])
    expect(rowKeys('project', row(1, { project: 2 }))).toEqual([2])
    expect([groupLabel('when', 'next-7-days', options), groupLabel('when', 'none', options), groupLabel('project', 2, options)]).toEqual(['Next 7 days', 'No due date', 'Tools'])
    const groups = groupRows('project', [row(1), row(2, { project: 2 })], [{ key: 2, count: 4 }, { key: 1, count: 1 }], options)
    expect(groups.map((g) => [g.label, g.count])).toEqual([['Tools', 4], ['Game', 1]])
  })
})

let host: HTMLDivElement
let root: Root
const urls: string[] = []
const replaceState = vi.spyOn(window.history, 'replaceState')
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})
beforeEach(() => {
  urls.length = 0
  params.value = new URLSearchParams()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url)
    const body = { rows: [row(1, { dueDate: '2000-01-01' }), row(2, { project: 2, projectName: 'Tools' })], nextCursor: null, total: 2, groups: new URL(url, 'http://x').searchParams.get('group') === 'status' ? [{ key: 'todo', count: 2 }] : [{ key: 'overdue', count: 1 }, { key: 'none', count: 1 }], quick: { overdue: 1, today: 0, next7Days: 3, inProgress: 2, inReview: 0, blocked: 1 } }
    return new Response(JSON.stringify(body))
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})
const mount = async (query = '') => {
  params.value = new URLSearchParams(query)
  await act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, React.createElement(TaskBrowser, { projectId: 1, options, mine: true }))))
  await act(async () => void (await new Promise((r) => setTimeout(r, 0))))
}
const q = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)

describe('the My tasks board', () => {
  it('offers List and Board, with columns by status or by When only', async () => {
    await mount('v=1&layout=board')
    expect(q('[data-testid="task-layout"]')).not.toBeNull()
    expect([...document.querySelectorAll<HTMLOptionElement>('[data-testid="board-by"] option')].map((o) => o.value)).toEqual(['status', 'when'])
    expect(document.querySelectorAll('[data-testid="board-column"]')).toHaveLength(7)
    expect(document.querySelector('[data-column="todo"] [data-testid="board-move"]')).not.toBeNull()
    expect(new URL(urls.at(-1)!, 'http://x').searchParams.get('group')).toBe('status')
  })

  it('shows the When columns without moving anything: no drag, no Move menu, and the project on each card', async () => {
    await mount('v=1&layout=board&by=when')
    expect([...document.querySelectorAll('[data-testid="board-column"]')].map((c) => c.getAttribute('data-column'))).toEqual(['overdue', 'today', 'next-7-days', 'later', 'none'])
    const cards = [...document.querySelectorAll<HTMLElement>('[data-testid="board-card"]')]
    expect(cards.length).toBe(2)
    expect(cards.every((c) => c.getAttribute('draggable') === 'false')).toBe(true)
    expect(document.querySelector('[data-testid="board-move"]')).toBeNull()
    expect(document.body.textContent).toContain('follow each task’s due date')
    expect(document.body.textContent).toContain('Tools')
    expect(new URL(urls.at(-1)!, 'http://x').searchParams.get('group')).toBe('when')
  })

  it('falls back to status columns for a choice this page does not offer', async () => {
    await mount('v=1&layout=board&by=assignee')
    expect(new URL(urls.at(-1)!, 'http://x').searchParams.get('group')).toBe('status')
  })
})

describe('the My tasks page', () => {
  it('asks for every project, my open tasks grouped by when, with the quick counts', async () => {
    await mount()
    const url = new URL(urls[0]!, 'http://x')
    expect(url.pathname).toBe('/runtime/tasks/query')
    expect([url.searchParams.get('project'), url.searchParams.get('group'), url.searchParams.get('quick')]).toEqual(['all', 'when', '1'])
    expect(JSON.parse(url.searchParams.get('filter')!).clauses).toEqual([
      { field: 'assignee', op: 'is', value: 'me' },
      { field: 'status', op: 'is-not', value: 'done' },
      { field: 'status', op: 'is-not', value: 'cancelled' },
    ])
  })

  it('names the project on each row and groups under When', async () => {
    await mount()
    expect([...document.querySelectorAll('[data-testid="task-project"]')].map((c) => c.textContent)).toEqual(['Game', 'Tools'])
    expect([...document.querySelectorAll('[data-testid="task-group-row"]')].map((c) => c.textContent)).toEqual(['Overdue (1)', 'No due date (1)'])
  })

  it('shows each chip with its count, and a chip is a pressed filter clause', async () => {
    await mount()
    const chips = [...document.querySelectorAll<HTMLElement>('[data-testid="quick-filters"] button')]
    expect(chips.map((c) => c.textContent?.replace(/ /g, ' '))).toEqual(['1 Overdue', '0 Today', '3 Next 7 days', '2 In progress', '0 In review', '1 Blocked'])
    expect(chips[0]!.getAttribute('aria-pressed')).toBe('false')
    replaceState.mockClear()
    await act(async () => chips[0]!.click())
    const next = String(replaceState.mock.calls.at(-1)![2])
    expect(next).toContain('/tasks/mine?')
    expect(next).toContain('v=1')
    expect(decodeURIComponent(next)).toContain('due:is:overdue')
  })
})
