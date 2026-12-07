// @vitest-environment jsdom
/**
 * The Search box in the Tasks filter row. Typing updates the `?q=` URL parameter (without custom window events),
 * the URL state helpers preserve every other condition, and reloads with `?q=` restore the input value.
 * Modules under test: TaskSearch.tsx and TaskBrowser.tsx (readTaskState, writeTaskState, taskSearchText, withTaskSearch).
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ query: '' }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(nav.query), usePathname: () => '/tasks', useRouter: () => ({ push: () => {}, refresh: () => {} }) }))

import { readTaskState, taskSearchText, withTaskSearch, writeTaskState } from '@/components/app/TaskBrowser'
import { TaskSearch } from '@/components/app/TaskSearch'

const base = { mode: 'all' as const, clauses: [{ field: 'status' as const, op: 'is' as const, value: 'done' }] }

describe('the search field and URL state', () => {
  it('is added, replaced and removed without touching clauses or mode', () => {
    const a = withTaskSearch(base, '  rust ')
    expect(a.clauses).toEqual(base.clauses)
    expect(a.search).toBe('rust')
    expect(taskSearchText(a)).toBe('rust')
    const b = withTaskSearch(a, 'oil')
    expect(b.clauses).toEqual(base.clauses)
    expect(taskSearchText(b)).toBe('oil')
    const cleared = withTaskSearch(b, '   ')
    expect(cleared.clauses).toEqual(base.clauses)
    expect(cleared.search).toBeUndefined()
    expect(taskSearchText(cleared)).toBe('')

    const anyGroup = {
      mode: 'any' as const,
      clauses: [
        { field: 'status' as const, op: 'is' as const, value: 'todo' },
        { field: 'status' as const, op: 'is' as const, value: 'in-progress' },
      ],
    }
    const anyWithSearch = withTaskSearch(anyGroup, 'boss')
    expect(anyWithSearch).toEqual({ ...anyGroup, search: 'boss' })
  })

  it('serializes search as ?q=, preserves mode=any, and keeps legacy all-mode ?c=text:contains compatible', () => {
    const qs = writeTaskState({ filter: withTaskSearch(base, 'rust'), layout: 'list', sort: { key: 'updated', dir: 'desc' }, boardBy: 'status' })
    const out = new URLSearchParams(qs)
    expect(out.get('q')).toBe('rust')
    expect(out.getAll('c')).toEqual(['status:is:done'])
    expect(taskSearchText(readTaskState(out).filter)).toBe('rust')

    const anyQs = writeTaskState({
      filter: withTaskSearch(
        {
          mode: 'any',
          clauses: [
            { field: 'status', op: 'is', value: 'todo' },
            { field: 'priority', op: 'is', value: 'high' },
          ],
        },
        'rig',
      ),
      layout: 'list',
      sort: { key: 'updated', dir: 'desc' },
      boardBy: 'status',
    })
    const anyRead = readTaskState(new URLSearchParams(anyQs)).filter
    expect(anyRead).toEqual({
      mode: 'any',
      clauses: [
        { field: 'status', op: 'is', value: 'todo' },
        { field: 'priority', op: 'is', value: 'high' },
      ],
      search: 'rig',
    })

    // Legacy ?c=text:contains in 'all' mode migrates into top-level search; explicit 'any' text chips stay in clauses.
    const legacy = readTaskState(new URLSearchParams('c=text:contains:legacy')).filter
    expect(taskSearchText(legacy)).toBe('legacy')
    expect(legacy.clauses).toEqual([])
    const anyTextChip = readTaskState(new URLSearchParams('mode=any&c=status:is:done&c=text:contains:keep')).filter
    expect(taskSearchText(anyTextChip)).toBe('')
    expect(anyTextChip.clauses).toHaveLength(2)

    // Invalid ?q= values are ignored safely rather than breaking filter parsing.
    expect(readTaskState(new URLSearchParams(`q=${'a'.repeat(201)}`)).filter.search).toBeUndefined()
    expect(readTaskState(new URLSearchParams('q=bad\u0000text')).filter.search).toBeUndefined()
  })
})

let host: HTMLDivElement | undefined
let root: Root | undefined
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})
afterEach(() => {
  if (root) act(() => root!.unmount())
  host?.remove()
  root = host = undefined
  vi.useRealTimers()
})
const mount = (onChange?: (text: string) => void) => {
  host = document.createElement('div')
  document.body.append(host)
  const r = createRoot(host)
  root = r
  act(() => r.render(React.createElement(MantineProvider, { env: 'test' }, React.createElement(TaskSearch, onChange ? { onChange } : undefined))))
}
const box = () => document.querySelector<HTMLInputElement>('[data-testid="task-search"]')!
const type = (text: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  act(() => {
    set.call(box(), text)
    box().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('the Search box', () => {
  it('updates ?q= after a short pause, and Enter triggers at once without submitting outer forms', () => {
    nav.query = ''
    window.history.replaceState(null, '', '/tasks')
    vi.useFakeTimers()
    mount()
    type('graffiti')
    expect(window.location.search).toBe('')
    act(() => void vi.advanceTimersByTime(300))
    expect(window.location.search).toBe('?q=graffiti')
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => void box().dispatchEvent(enter))
    expect(enter.defaultPrevented).toBe(true)
  })

  it('starts with the search in the ?q= URL parameter', () => {
    nav.query = 'q=rust'
    mount()
    expect(box().value).toBe('rust')
  })
})
