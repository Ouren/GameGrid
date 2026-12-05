// @vitest-environment jsdom
/**
 * Task 2: One SyncBadge everywhere + Tracker column & quick chips.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({
  query: '',
  searchParams: new URLSearchParams(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/tasks',
  useSearchParams: () => nav.searchParams,
}))

vi.mock('@/prefs/PrefsProvider', async () => {
  const { DEFAULT_PREFS } = await import('@/prefs/schema')
  return { usePrefs: () => ({ prefs: DEFAULT_PREFS, set: () => {} }) }
})

import { TaskBrowser } from '@/components/app/TaskBrowser'
import type { QueryRow } from '@/components/app/taskQueryView'
import { SyncBadge } from '@/components/tasks/sync/SyncBadge'

let root: Root

beforeAll(() => {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
})

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  nav.query = ''
  nav.searchParams = new URLSearchParams()
  window.history.replaceState(null, '', '/tasks')
  vi.spyOn(window.history, 'replaceState').mockImplementation((_state, _title, url) => {
    const next = typeof url === 'string' ? url : ''
    const qIndex = next.indexOf('?')
    nav.query = qIndex >= 0 ? next.slice(qIndex + 1) : ''
    nav.searchParams = new URLSearchParams(nav.query)
  })
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const mount = (node: React.ReactElement) =>
  act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node)))

const options = {
  profiles: [{ id: 1, name: 'Ada' }],
  labels: [],
  milestones: [],
  assets: [],
  versions: [],
  projects: [{ id: 1, name: 'Demo' }],
}

const baseRow = (id: number, sync: QueryRow['sync'] = null): QueryRow => ({
  id,
  title: `Task ${id}`,
  status: 'todo',
  priority: 'none',
  dueDate: null,
  milestone: null,
  asset: null,
  version: null,
  assignees: [],
  labels: [],
  fileCount: 0,
  updatedAt: '2026-12-04T00:00:00.000Z',
  sync,
})

describe('SyncBadge & Tracker column', () => {
  it('renders every badge state with glyph + words and respects describeTracker name', async () => {
    await mount(
      React.createElement(
        'div',
        null,
        React.createElement(SyncBadge, { sync: null }),
        React.createElement(SyncBadge, { sync: { kind: 'github', ref: '#12', state: 'in-step', url: 'https://github.com/example-owner/example-repo/issues/12' } }),
        React.createElement(SyncBadge, { sync: { kind: 'github', ref: '#13', state: 'unsent', url: 'https://github.com/example-owner/example-repo/issues/13' } }),
        React.createElement(SyncBadge, { sync: { kind: 'github', ref: '#13', state: 'unsent', queuedResend: true, url: 'https://github.com/example-owner/example-repo/issues/13' } }),
        React.createElement(SyncBadge, { sync: { kind: 'github', ref: '#14', state: 'conflict', url: 'https://github.com/example-owner/example-repo/issues/14' } }),
        React.createElement(SyncBadge, { sync: { kind: 'gitlab', ref: '#15', state: 'remote-missing', url: 'https://gitlab.com/o/r/-/issues/15' } }),
        React.createElement(SyncBadge, { sync: { kind: 'gitlab', ref: '', state: 'pending-create', url: '' } }),
      ),
    )

    const badges = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="sync-badge"]'))
    expect(badges).toHaveLength(7)
    expect(badges[0]!.dataset.state).toBe('local')
    expect(badges[0]!.textContent).toBe('Local')

    expect(badges[1]!.dataset.state).toBe('in-step')
    const link = badges[1]!.querySelector<HTMLAnchorElement>('a')
    expect(link).not.toBeNull()
    expect(link!.textContent).toBe('#12')
    expect(link!.getAttribute('rel')).toContain('noreferrer')

    expect(badges[2]!.dataset.state).toBe('unsent')
    expect(badges[2]!.textContent).toContain('#13 · Not sent')
    expect(badges[2]!.textContent).not.toContain('will ask to send when online')

    expect(badges[3]!.dataset.state).toBe('unsent')
    expect(badges[3]!.dataset.queuedResend).toBe('true')
    expect(badges[3]!.textContent).toContain('#13 · Not sent · will ask to send when online')

    expect(badges[4]!.dataset.state).toBe('conflict')
    expect(badges[4]!.textContent).toContain('#14 · Needs a choice')

    expect(badges[5]!.dataset.state).toBe('remote-missing')
    expect(badges[5]!.textContent).toContain('#15 · Gone on GitLab')
    expect(badges[5]!.textContent).not.toContain('GitHub')

    expect(badges[6]!.dataset.state).toBe('pending-create')
    expect(badges[6]!.textContent).toContain('Will create on GitLab')
  })

  it('shows Tracker column when connected and filters to unsent when clicking Not sent quick chip', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url)
      return new Response(
        JSON.stringify({
          rows: [baseRow(1, { kind: 'github', ref: '#12', state: 'unsent', url: 'https://github.com/example-owner/example-repo/issues/12' })],
          nextCursor: null,
          total: 1,
        }),
      )
    })

    await mount(React.createElement(TaskBrowser, { projectId: 1, options, hasConnection: true }))
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))))

    expect(document.querySelector('[data-testid="col-tracker"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="task-row-tracker"]')?.textContent).toContain('#12 · Not sent')

    const chip = document.querySelector<HTMLButtonElement>('[data-testid="quick-unsent"]')
    expect(chip).not.toBeNull()
    await act(async () => chip!.click())
    expect(decodeURIComponent(nav.query)).toContain('sync:is:unsent')

    await mount(React.createElement(TaskBrowser, { key: 'filtered', projectId: 1, options, hasConnection: true }))
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))))

    expect(urls.some((u) => decodeURIComponent(u).includes('"field":"sync"') && decodeURIComponent(u).includes('"value":"unsent"'))).toBe(true)
  })
})
