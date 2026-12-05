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

describe('the search clause and URL state', () => {
  it('is added, replaced and removed without touching other conditions', () => {
    const a = withTaskSearch(base, '  rust ')
    expect(a.clauses).toEqual([base.clauses[0], { field: 'text', op: 'contains', value: 'rust' }])
    expect(taskSearchText(a)).toBe('rust')
    const b = withTaskSearch(a, 'oil')
    expect(b.clauses).toHaveLength(2)
    expect(taskSearchText(b)).toBe('oil')
    expect(withTaskSearch(b, '   ').clauses).toEqual(base.clauses)
  })

  it('serializes search as ?q= and reads both ?q= and legacy text filter clauses', () => {
    const qs = writeTaskState({ filter: withTaskSearch(base, 'rust'), layout: 'list', sort: { key: 'updated', dir: 'desc' }, boardBy: 'status' })
    const out = new URLSearchParams(qs)
    expect(out.get('q')).toBe('rust')
    expect(out.getAll('c')).toEqual(['status:is:done'])
    expect(taskSearchText(readTaskState(out).filter)).toBe('rust')
    expect(taskSearchText(readTaskState(new URLSearchParams('c=text:contains:legacy')).filter)).toBe('legacy')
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
