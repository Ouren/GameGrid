// @vitest-environment jsdom
/**
 * Tidying the Tasks and Files lists (Task 6):
 * - TaskSearch lives in TaskBrowser's filter row, writes ?q=, and restores from ?q=
 * - TaskBrowser list rows allow inline status changes (PATCH /api/tasks/:id once)
 * - Filtered-empty TaskBrowser renders Clear filters (data-testid="clear-filters")
 * - FileBrowser drops Sort select & Refresh button, adds Modified column (col-modified),
 *   shows Try again (files-retry) and FolderTree errors (tree-error), and links empty state to /sources
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => {
  let query = ''
  let cached = new URLSearchParams(query)
  return {
    get query() {
      return query
    },
    set query(next: string) {
      if (next !== query) {
        query = next
        cached = new URLSearchParams(next)
      }
    },
    params: () => cached,
  }
})
const queryMock = vi.hoisted(() => vi.fn())
const treeMock = vi.hoisted(() => vi.fn())

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: () => {},
    push: () => {},
    replace: (url: string) => {
      const idx = url.indexOf('?')
      nav.query = idx >= 0 ? url.slice(idx + 1) : ''
    },
  }),
  usePathname: () => '/tasks',
  useSearchParams: () => nav.params(),
}))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/prefs/PrefsProvider', async () => {
  const { DEFAULT_PREFS } = await import('@/prefs/schema')
  return { usePrefs: () => ({ prefs: DEFAULT_PREFS, set: () => {}, setColumns: () => {} }) }
})
vi.mock('@/components/app/browserActions', () => ({
  browserQuery: (...a: unknown[]) => queryMock(...a),
  browserTree: (...a: unknown[]) => treeMock(...a),
  browserInvalidate: vi.fn(async () => {}),
}))
vi.mock('@/components/app/useRuntimeEvents', () => ({ useRuntimeEvents: () => {} }))
vi.mock('@/components/app/runtimeActivity', () => ({ useVisibleFiles: () => {}, FocusReporter: () => null, useModalPause: () => {} }))

import { FileBrowser } from '@/components/app/FileBrowser'
import { TaskBrowser } from '@/components/app/TaskBrowser'

const options = {
  profiles: [{ id: 1, name: 'Ada' }, { id: 2, name: 'Bo' }],
  labels: [],
  milestones: [],
  assets: [],
  versions: [],
  projects: [{ id: 1, name: 'Demo' }],
}

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  nav.query = ''
  window.history.replaceState(null, '', '/tasks')
  queryMock.mockReset()
  treeMock.mockReset()
  queryMock.mockResolvedValue({ total: 0, engineHidden: 0, offset: 0, rows: [], facets: { types: [], statuses: [] } })
  treeMock.mockResolvedValue({ sources: [], dirs: [], gameMaker: false })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const draw = (node: React.ReactElement) => act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node)))
const byId = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`)
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))

describe('TaskBrowser tidy controls', () => {
  it('syncs search with ?q= in the URL and restores ?q= on mount', async () => {
    nav.query = 'q=rust'
    const queries: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      queries.push(url)
      return new Response(JSON.stringify({ rows: [], nextCursor: null, total: 0 }))
    })

    await draw(React.createElement(TaskBrowser, { projectId: 1, options }))
    await settle()

    const searchInput = byId<HTMLInputElement>('task-search')!
    expect(searchInput.value).toBe('rust')
    expect(decodeURIComponent(queries[0]!)).toContain('"search":"rust"')
    expect(decodeURIComponent(queries[0]!)).toContain('"clauses":[]')
    expect(byId('clear-filters')).not.toBeNull()

    vi.useFakeTimers()
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      set.call(searchInput, 'shader')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => void vi.advanceTimersByTime(300))
    expect(window.location.search).toBe('?q=shader')

    vi.useRealTimers()
    await act(async () => void byId('clear-filters')!.click())
    expect(window.location.search).toBe('')
  })

  it('inline status edit on a list row PATCHes /api/tasks/:id once', async () => {
    const calls: { url: string; method: string; body: unknown }[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.startsWith('/runtime/tasks/query')) {
        return new Response(
          JSON.stringify({
            rows: [{ id: 42, title: 'Fix collision', status: 'todo', priority: 'none', dueDate: null, milestone: null, asset: null, version: null, assignees: [1], labels: [], fileCount: 0, updatedAt: '2026-12-01T00:00:00.000Z', sync: null }],
            nextCursor: null,
            total: 1,
          }),
        )
      }
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
      return new Response(JSON.stringify({ doc: { id: 42, status: 'done', updatedAt: '2026-12-01T01:00:00.000Z' } }))
    })

    await draw(React.createElement(TaskBrowser, { projectId: 1, options }))
    await settle()

    const sel = byId<HTMLSelectElement>('task-row-status')!
    expect(sel.value).toBe('todo')
    await act(async () => {
      sel.value = 'done'
      sel.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()

    expect(calls).toEqual([{ url: '/api/tasks/42', method: 'PATCH', body: { status: 'done' } }])
    expect(byId<HTMLSelectElement>('task-row-status')!.value).toBe('done')
  })
})

describe('FileBrowser tidy controls and honest errors', () => {
  it('has no sort-select or files-refresh, has col-modified, and links empty state to Sources', async () => {
    await draw(React.createElement(FileBrowser))
    await settle()

    expect(byId('sort-select')).toBeNull()
    expect(byId('files-refresh')).toBeNull()
    expect(host.textContent).not.toContain('Sort by')
    expect(byId('col-modified')).not.toBeNull()
    expect(byId('sort-mtimeMs')).not.toBeNull()
    expect(byId('files-empty-sources')?.getAttribute('href')).toBe('/sources')
  })

  it('shows files-retry and tree-error when queries fail', async () => {
    queryMock.mockRejectedValueOnce(new Error('query boom'))
    treeMock.mockRejectedValueOnce(new Error('tree boom'))

    await draw(React.createElement(FileBrowser))
    await settle()

    expect(byId('files-count')!.textContent).toContain('Could not load files.')
    expect(byId('files-retry')).not.toBeNull()
    expect(byId('tree-error')!.textContent).toContain('Could not load folders.')
    expect(byId('tree-retry')).not.toBeNull()
  })
})
