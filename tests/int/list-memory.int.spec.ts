// @vitest-environment jsdom
/**
 * "Back to files" (and tasks, versions) returns to the list as it was left: the list's last query is kept per list and
 * project for this window only. Modules under test: listMemory.ts and the Back link and hook in BackLink.tsx. A bad
 * or stale entry is never trusted.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

let currentSearch = ''
let currentPath = '/files'
vi.mock('next/navigation', () => ({
  usePathname: () => currentPath,
  useSearchParams: () => new URLSearchParams(currentSearch),
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
}))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
let project: number | null = 1
vi.mock('@/prefs/PrefsProvider', () => ({ usePrefs: () => ({ prefs: { currentProject: project }, ready: true }) }))

import { BackLink, RememberList } from '@/components/app/BackLink'
import { backHref, consumeRestore, forgetList, recallList, rememberList, validSearch } from '@/components/app/listMemory'

beforeAll(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true))

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  sessionStorage.clear()
  currentSearch = ''
  currentPath = '/files'
  project = 1
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const draw = (node: React.ReactNode) => act(async () => root.render(node))
const link = () => host.querySelector<HTMLAnchorElement>('[data-testid="back-link"]')!

describe('what is kept', () => {
  it('only plain query strings for the list', () => {
    expect(validSearch('?q=rock&folder=Art%2FProps')).toBe(true)
    expect(validSearch('')).toBe(true)
    for (const bad of ['q=rock', '?q=a b', '?x=<script>', '?a#frag', '?' + 'a'.repeat(2100), 5, null]) expect(validSearch(bad)).toBe(false)
  })

  it('is per list and per project, forgotten on request, and ignores a damaged entry', () => {
    rememberList('/files', 1, { search: '?q=rock' })
    rememberList('/tasks', 1, { search: '?status=todo' })
    expect(recallList('/files', 1)?.search).toBe('?q=rock')
    expect(recallList('/files', 2)).toBeNull() // another project
    expect(recallList('/tasks', 1)?.search).toBe('?status=todo')
    forgetList('/files', 1)
    expect(recallList('/files', 1)).toBeNull()
    sessionStorage.setItem('gg:list:1:/files', '{not json')
    expect(recallList('/files', 1)).toBeNull()
    sessionStorage.setItem('gg:list:1:/files', JSON.stringify({ search: 'javascript:alert(1)' }))
    expect(recallList('/files', 1)).toBeNull()
  })

  it('keeps where the list was and which row was opened, and gives a restore request out once', () => {
    rememberList('/files', 1, { search: '?q=rock', openedId: 12, scroll: 480, restore: true })
    expect(consumeRestore('/files', 1)).toMatchObject({ search: '?q=rock', openedId: 12, scroll: 480 })
    expect(consumeRestore('/files', 1)).toBeNull()
    expect(recallList('/files', 1)?.openedId).toBe(12)
  })

  it('builds the way back from it', () => {
    expect(backHref('/files', null)).toBe('/files')
    expect(backHref('/files', { search: '?q=rock' })).toBe('/files?q=rock')
    expect(backHref('/files', { search: '' })).toBe('/files')
  })
})

describe('the Back link', () => {
  it('goes to the plain list when nothing is remembered', async () => {
    await draw(React.createElement(BackLink, { list: '/files', label: 'Back to files' }))
    expect(link().getAttribute('href')).toBe('/files')
    expect(link().textContent).toContain('Back to files')
    expect(link().querySelector('svg')!.getAttribute('aria-hidden')).toBe('true')
  })

  it('goes to the list as it was left, and asks it to scroll back to the row', async () => {
    rememberList('/files', 1, { search: '?q=rock&folder=Art', openedId: 5 })
    await draw(React.createElement(BackLink, { list: '/files', label: 'Back to files' }))
    expect(link().getAttribute('href')).toBe('/files?q=rock&folder=Art')
    await act(async () => void link().click())
    expect(recallList('/files', 1)?.restore).toBe(true)
  })

  it('does not use another project’s memory', async () => {
    rememberList('/files', 2, { search: '?q=other' })
    await draw(React.createElement(BackLink, { list: '/files', label: 'Back to files' }))
    expect(link().getAttribute('href')).toBe('/files')
  })
})

describe('a list page records its query', () => {
  it('keeps the query it shows, and forgets it when the list is plain again (Clear filters)', async () => {
    currentSearch = 'q=rock&folder=Art'
    await draw(React.createElement(RememberList, { list: '/files' }))
    expect(recallList('/files', 1)?.search).toBe('?q=rock&folder=Art')
    currentSearch = ''
    await draw(React.createElement('div'))
    await draw(React.createElement(RememberList, { list: '/files' }))
    expect(recallList('/files', 1)).toBeNull()
  })

  it('does not forget while a Back is on its way to scroll to the row', async () => {
    rememberList('/files', 1, { search: '', openedId: 9, scroll: 100, restore: true })
    currentSearch = ''
    await draw(React.createElement(RememberList, { list: '/files' }))
    expect(recallList('/files', 1)?.openedId).toBe(9)
  })
})
