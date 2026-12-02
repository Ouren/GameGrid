// @vitest-environment jsdom
/**
 * "Add filter" folds its fields out beside the button, in the same row (they wrap under it only when there is no
 * room), puts the focus on Field, and Esc closes it and gives the focus back to the button. Both bars: the Files
 * FilterBar and the TaskFilterBar.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { FilterBar } from '@/components/app/FilterBar'
import { TaskFilterBar } from '@/components/app/TaskFilterBar'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (node: React.ReactNode) => act(async () => root.render(React.createElement(MantineProvider, null, node)))
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!
const key = (el: Element, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))

const cases = [
  { name: 'Files', add: 'filter-add', field: 'filter-field', bar: () => React.createElement(FilterBar, { group: { mode: 'all', clauses: [] }, onChange: () => {} }) },
  { name: 'Tasks', add: 'task-filter-add', field: 'task-filter-field', bar: () => React.createElement(TaskFilterBar, { group: { mode: 'all', clauses: [] }, onChange: () => {}, options: { profiles: [], labels: [], milestones: [], assets: [], versions: [], projects: [] } }) },
] as const

describe.each(cases)('$name: Add filter', (c) => {
  it('opens the fields in the same row as the button, with the focus on Field', async () => {
    await draw(c.bar())
    expect(host.querySelector('form')).toBeNull()
    await act(async () => void byId(c.add).click())
    const form = host.querySelector('form')!
    expect(form).not.toBeNull()
    // The form is a sibling of the button inside one wrapping row, not a block under it.
    expect(form.parentElement).toBe(byId(c.add).parentElement)
    expect(form.className).toContain('gg-filter-form')
    expect(document.activeElement).toBe(byId(c.field))
  })

  it('closes on Esc and returns the focus to the button', async () => {
    await draw(c.bar())
    await act(async () => void byId(c.add).click())
    await key(byId(c.field), 'Escape')
    expect(host.querySelector('form')).toBeNull()
    expect(document.activeElement).toBe(byId(c.add))
    expect(byId(c.add).getAttribute('aria-expanded')).toBe('false')
  })
})
