// @vitest-environment jsdom
/**
 * Every data table gets draggable column edges: a separator on each heading but the last, keyboard resizing that trades
 * width between neighbours, a saved width per page and table, and a way back to automatic widths. Module under test:
 * ColumnResizer.tsx. Layout is faked, since jsdom measures nothing.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/files/12' }))

import { ColumnResizer } from '@/components/app/ColumnResizer'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  localStorage.clear()
  host = document.body.appendChild(document.createElement('div'))
  host.innerHTML = `<main><table aria-label="Things"><thead><tr><th>Name</th><th>Path</th><th>Size</th></tr></thead><tbody><tr><td>a</td><td>b</td><td>c</td></tr></tbody></table></main>`
  const table = host.querySelector('table')!
  table.getBoundingClientRect = () => ({ width: 600 }) as DOMRect
  host.querySelectorAll('th').forEach((th) => (th.getBoundingClientRect = () => ({ width: 200 }) as DOMRect))
  root = createRoot(host.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const mount = async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await act(async () => root.render(React.createElement(ColumnResizer)))
}

describe('column resizing', () => {
  it('adds a separator to every heading but the last', async () => {
    await mount()
    const handles = [...host.querySelectorAll('[data-testid="column-resize"]')]
    expect(handles.map((h) => h.getAttribute('aria-label'))).toEqual(['Resize column Name', 'Resize column Path'])
  })

  it('moves width to the next column with the arrow keys, remembers it, and Home puts it back', async () => {
    await mount()
    const handle = host.querySelector<HTMLElement>('[data-testid="column-resize"]')!
    await act(async () => void handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
    const widths = [...host.querySelectorAll<HTMLElement>('th')].map((th) => Number.parseFloat(th.style.width))
    expect(widths[0]).toBeGreaterThan(33.4)
    expect(widths[1]).toBeLessThan(33.3)
    expect(Math.round(widths.reduce((a, b) => a + b, 0))).toBe(100)
    expect(host.querySelector('table')!.style.tableLayout).toBe('fixed')
    expect(JSON.parse(localStorage.getItem('gg.columns.v1')!)['/files/#|Things']).toHaveLength(3)
    await act(async () => void handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })))
    expect(host.querySelector('th')!.style.width).toBe('')
    expect(localStorage.getItem('gg.columns.v1')).toBe('{}')
  })

  it('never takes a column below its minimum', async () => {
    await mount()
    const handle = host.querySelector<HTMLElement>('[data-testid="column-resize"]')!
    for (let i = 0; i < 40; i++) await act(async () => void handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    const first = Number.parseFloat(host.querySelector('th')!.style.width)
    expect((first / 100) * 600).toBeGreaterThanOrEqual(47.9)
  })
})
