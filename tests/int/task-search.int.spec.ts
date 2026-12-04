// @vitest-environment jsdom
/**
 * The Search box beside the new-task title bar. What it types becomes the list's "text contains" filter; the filter helpers
 * keep every other condition, and the box follows the page address. Modules under test: TaskSearch.tsx, and the search
 * helpers in TaskBrowser.tsx.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const nav = vi.hoisted(() => ({ query: '' }))
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(nav.query), usePathname: () => '/tasks', useRouter: () => ({ push: () => {}, refresh: () => {} }) }))

import { TASK_SEARCH_EVENT, taskSearchText, withTaskSearch } from '@/components/app/TaskBrowser'
import { TaskSearch } from '@/components/app/TaskSearch'

const base = { mode: 'all' as const, clauses: [{ field: 'status' as const, op: 'is' as const, value: 'done' }] }

describe('the search clause', () => {
  it('is added, replaced and removed without touching other conditions', () => {
    const a = withTaskSearch(base, '  rust ')
    expect(a.clauses).toEqual([base.clauses[0], { field: 'text', op: 'contains', value: 'rust' }])
    expect(taskSearchText(a)).toBe('rust')
    const b = withTaskSearch(a, 'oil')
    expect(b.clauses).toHaveLength(2)
    expect(taskSearchText(b)).toBe('oil')
    expect(withTaskSearch(b, '   ').clauses).toEqual(base.clauses)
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
const mount = () => {
  host = document.createElement('div')
  document.body.append(host)
  const r = createRoot(host)
  root = r
  act(() => r.render(React.createElement(MantineProvider, { env: 'test' }, React.createElement(TaskSearch))))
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
  it('sends what is typed to the list after a short pause, and Enter does not add a task', () => {
    nav.query = ''
    vi.useFakeTimers()
    const got: string[] = []
    const on = (e: Event) => got.push((e as CustomEvent<string>).detail)
    window.addEventListener(TASK_SEARCH_EVENT, on)
    mount()
    type('graffiti')
    expect(got).toEqual([])
    act(() => void vi.advanceTimersByTime(300))
    expect(got).toEqual(['graffiti'])
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => void box().dispatchEvent(enter))
    expect(enter.defaultPrevented).toBe(true)
    window.removeEventListener(TASK_SEARCH_EVENT, on)
  })

  it('starts with the search in the page address', () => {
    nav.query = 'c=text:contains:rust'
    mount()
    expect(box().value).toBe('rust')
  })
})
