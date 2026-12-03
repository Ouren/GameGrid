// @vitest-environment jsdom
/**
 * Dragged column widths live in the profile's preferences: a separator on every heading but the last, widths saved only
 * after a real drag (a click saves nothing), a reset that sticks, a heading name that does not change, the saved widths
 * written as a style rule for the first paint, and the same for the Files list header. Modules under test:
 * ColumnResizer.tsx, and `columns` in src/prefs/schema.ts. Layout is faked, since jsdom measures nothing.
 */
import React, { act } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ usePathname: () => '/files/12' }))
vi.mock('@/prefs/PrefsProvider', async () => {
  const react = await import('react')
  const Ctx = react.createContext<unknown>(null)
  return { usePrefs: () => react.useContext(Ctx), TestPrefs: Ctx }
})

import { ColumnResizer, GridColumnHandle, columnsCss, useGridColumns } from '@/components/app/ColumnResizer'
import { MAX_PREFS_BYTES, parsePrefs } from '@/prefs/schema'
import * as provider from '@/prefs/PrefsProvider'

const TestPrefs = (provider as unknown as { TestPrefs: React.Context<unknown> }).TestPrefs
type Columns = Record<string, number[]>

let host: HTMLDivElement
let mount: HTMLDivElement
let root: Root
let columns: Columns
const saves: Columns[] = []

/** The preferences the components read, with a setColumns that stores and re-renders like the real provider. */
function Prefs({ children }: { children: React.ReactNode }) {
  const [value, setValue] = React.useState<Columns>({})
  React.useEffect(() => {
    columns = value
  })
  const api = { prefs: { columns: value }, setColumns: (next: Columns) => (saves.push(next), setValue(next)) }
  return React.createElement(TestPrefs.Provider, { value: api }, children)
}

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
beforeEach(() => {
  columns = {}
  saves.length = 0
  host = document.body.appendChild(document.createElement('div'))
  host.innerHTML = `<main><table aria-label="Things"><thead><tr><th>Name <span aria-hidden="true">▲</span></th><th>Path</th><th>Size</th></tr></thead><tbody><tr><td>a</td><td>b</td><td>c</td></tr></tbody></table></main>`
  host.querySelector('table')!.getBoundingClientRect = () => ({ width: 600 }) as DOMRect
  host.querySelectorAll('th').forEach((th) => (th.getBoundingClientRect = () => ({ width: 200 }) as DOMRect))
  mount = host.appendChild(document.createElement('div'))
  root = createRoot(mount)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const render = async () => await act(async () => root.render(React.createElement(Prefs, null, React.createElement(ColumnResizer))))
const handles = () => [...host.querySelectorAll<HTMLElement>('[data-testid="column-resize"]')]
const fire = (el: Element, type: string, init: MouseEventInit = {}) => act(async () => void el.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, ...init })))
const key = (el: Element, k: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })))
const KEY = '/files/#|a:Things'

describe('a table heading', () => {
  it('gets a separator on every heading but the last, labelled with the heading words and not the sort arrow', async () => {
    await render()
    expect(handles().map((h) => h.getAttribute('aria-label'))).toEqual(['Resize column Name', 'Resize column Path'])
  })

  it('keeps its own accessible name, and the separator has no spoken value of its own', async () => {
    await render()
    expect(host.querySelector('th')!.getAttribute('aria-label')).toBe('Name')
    expect(handles()[0]!.getAttribute('aria-valuetext')).toBe('')
  })

  it('reports the left column as a whole-number percent once reached', async () => {
    await render()
    await act(async () => handles()[0]!.focus())
    const h = handles()[0]!
    expect([h.getAttribute('aria-valuenow'), h.getAttribute('aria-valuemin'), h.getAttribute('aria-valuemax')]).toEqual(['33', '8', '59'])
  })
})

describe('dragging', () => {
  it('saves once, when the pointer is let go after a real drag, and not while it moves', async () => {
    await render()
    const h = handles()[0]!
    await fire(h, 'pointerdown', { clientX: 100 })
    await fire(h, 'pointermove', { clientX: 140 })
    await fire(h, 'pointermove', { clientX: 160 })
    expect(saves).toHaveLength(0)
    expect(Number.parseFloat(host.querySelector('th')!.style.width)).toBeGreaterThan(33.4)
    await fire(h, 'pointerup', { clientX: 160 })
    expect(saves).toHaveLength(1)
    const widths = saves[0]![KEY]!
    expect(widths).toHaveLength(3)
    expect(Math.round(widths.reduce((a, b) => a + b, 0))).toBe(100)
    expect(widths[0]).toBeGreaterThan(33.4)
  })

  it('saves nothing for a click, for a wobble under the slop, or for another mouse button', async () => {
    await render()
    const h = handles()[0]!
    await fire(h, 'pointerdown', { clientX: 100 })
    await fire(h, 'pointerup', { clientX: 100 })
    await fire(h, 'pointerdown', { clientX: 100 })
    await fire(h, 'pointermove', { clientX: 101 })
    await fire(h, 'pointerup', { clientX: 101 })
    await fire(h, 'pointerdown', { clientX: 100, button: 2 })
    await fire(h, 'pointermove', { clientX: 160, button: 2 })
    await fire(h, 'pointerup', { clientX: 160, button: 2 })
    expect(saves).toHaveLength(0)
    expect(host.querySelector('th')!.style.width).toBe('')
    expect(host.querySelector('table')!.style.tableLayout).toBe('')
  })

  it('does not start a sort: a press on the separator never reaches the heading, and a click on a sort button changes no width', async () => {
    host.querySelector('thead tr')!.innerHTML = '<th><button type="button" data-testid="sort">Name</button></th><th>Path</th><th>Size</th>'
    host.querySelectorAll('th').forEach((th) => (th.getBoundingClientRect = () => ({ width: 200 }) as DOMRect))
    await render()
    const th = host.querySelector('th')!
    const reached = vi.fn()
    th.addEventListener('pointerdown', reached)
    await fire(handles()[0]!, 'pointerdown', { clientX: 100 })
    await fire(handles()[0]!, 'pointerup', { clientX: 100 })
    expect(reached).not.toHaveBeenCalled()
    await fire(host.querySelector('[data-testid="sort"]')!, 'click')
    expect(saves).toHaveLength(0)
    expect(th.style.width).toBe('')
  })

  it('moves width with the arrow keys and saves each step; Home and a double-click put the table back', async () => {
    await render()
    const h = handles()[0]!
    await key(h, 'ArrowRight')
    expect(saves).toHaveLength(1)
    expect(columns[KEY]![0]).toBeGreaterThan(33.4)
    await key(h, 'Home')
    expect(columns).toEqual({})
    expect(host.querySelector('th')!.style.width).toBe('')
    await key(h, 'ArrowRight')
    expect(Object.keys(columns)).toEqual([KEY])
    await fire(h, 'dblclick')
    expect(columns).toEqual({})
  })

  it('hands over to the saved widths: the rule is written and the dragging widths are cleared', async () => {
    await render()
    await key(handles()[0]!, 'ArrowRight')
    expect(host.querySelector('th')!.style.width).toBe('')
    expect(document.querySelector('style[data-testid="column-widths"]')!.textContent).toContain('main table[aria-label="Things"]')
  })
})

const HAS3 = ':has(>thead>tr:first-child>:nth-child(3):last-child)'

describe('the first paint', () => {
  it('writes the saved widths as a rule for this page, with nothing for another page', () => {
    const saved = { [KEY]: [20, 30, 50], '/tasks|a:Tasks': [60, 40] }
    const css = columnsCss('/files/#', saved)
    expect(css).toContain(`main table[aria-label="Things"]${HAS3}{table-layout:fixed}`)
    expect(css).toContain(`main table[aria-label="Things"]${HAS3}>thead>tr:first-child>:nth-child(2){width:30% !important}`)
    expect(css).not.toContain('Tasks')
    const html = renderToStaticMarkup(React.createElement(TestPrefs.Provider, { value: { prefs: { columns: saved }, setColumns: () => {} } }, React.createElement(ColumnResizer)))
    expect(html).toContain('width:20% !important')
  })

  it('gates every rule on the table having exactly as many headings as widths were saved', () => {
    // jsdom cannot evaluate :has() with a child combinator, so the rule text is checked (a browser run covers the match).
    const gate = (n: number) => `:has(>thead>tr:first-child>:nth-child(${n}):last-child)`
    const three = columnsCss('/files/#', { [KEY]: [20, 30, 50] }).trim().split(String.fromCharCode(10))
    expect(three).toHaveLength(4)
    expect(three.every((rule) => rule.includes(gate(3)))).toBe(true)
    const two = columnsCss('/files/#', { [KEY]: [40, 60] }).trim().split(String.fromCharCode(10))
    expect(two.every((rule) => rule.includes(gate(2)) && !rule.includes(gate(3)))).toBe(true)
  })

  it('cannot be broken out of by a name from the preferences', () => {
    const css = columnsCss('/p', { '/p|a:x"]{}</style><script>alert(1)</script>': [10, 90] })
    expect(css).not.toContain('</style')
    expect(css).not.toContain('<script')
    expect(css).not.toMatch(/\[aria-label="x"\]/)
  })
})

describe('the Files list header', () => {
  function Header({ show }: { show?: (w: number[] | null) => void }) {
    const colW = useGridColumns('files-list', 5)
    show?.(colW.widths)
    const measure = () => [200, 200, 100, 100, 200]
    return React.createElement(
      'div',
      { 'data-testid': 'files-header' },
      ...['Name', 'Path', 'Type', 'Size'].map((t, i) => React.createElement('div', { key: t }, React.createElement('button', { type: 'button' }, t), React.createElement(GridColumnHandle, { index: i, label: t, measure, widths: colW.widths, onPreview: colW.preview, onCommit: colW.commit }))),
    )
  }
  const renderHeader = async () => await act(async () => root.render(React.createElement(Prefs, null, React.createElement(Header))))

  it('has a separator on each resizable heading, and a drag saves once, under the list name', async () => {
    await renderHeader()
    expect(handles().map((h) => h.getAttribute('aria-label'))).toEqual(['Resize column Name', 'Resize column Path', 'Resize column Type', 'Resize column Size'])
    const h = handles()[1]!
    await fire(h, 'pointerdown', { clientX: 0 })
    await fire(h, 'pointermove', { clientX: 30 })
    expect(saves).toHaveLength(0)
    await fire(h, 'pointerup', { clientX: 30 })
    expect(saves).toHaveLength(1)
    expect(columns['files-list']).toEqual([200, 230, 70, 100, 200])
  })

  it('saves nothing for a click, and a double-click forgets the widths', async () => {
    await renderHeader()
    const h = handles()[0]!
    await fire(h, 'pointerdown', { clientX: 0 })
    await fire(h, 'pointerup', { clientX: 0 })
    expect(saves).toHaveLength(0)
    await key(h, 'ArrowRight')
    expect(columns['files-list']).toBeDefined()
    await fire(h, 'dblclick')
    expect(columns['files-list']).toBeUndefined()
  })

  it('reads saved widths on the very first render, so the server draws them too', () => {
    let seen: number[] | null = []
    const html = renderToStaticMarkup(React.createElement(TestPrefs.Provider, { value: { prefs: { columns: { 'files-list': [1, 2, 3, 4, 5] } }, setColumns: () => {} } }, React.createElement(Header, { show: (w: number[] | null) => void (seen = w) })))
    expect(seen).toEqual([1, 2, 3, 4, 5])
    expect(html).toContain('aria-valuenow="7"')
  })
})

describe('the stored widths', () => {
  it('keeps valid entries, drops bad ones, and the last 100 keys', () => {
    const raw: Record<string, unknown> = { good: [10, 90], ['x'.repeat(201)]: [1, 2], one: [5], text: 'no', neg: [-1, 2], many: Array.from({ length: 21 }, () => 5) }
    for (let i = 0; i < 150; i++) raw[`k${i}`] = [1, 2]
    const out = parsePrefs({ columns: raw }).columns
    const keys = Object.keys(out)
    expect(keys).toHaveLength(100)
    expect(keys.at(-1)).toBe('k149')
    expect(out.good).toBeUndefined()
    expect(out.neg).toBeUndefined()
  })

  it('is empty for anything that is not a record, and the worst case stays well under the preferences limit', () => {
    expect(parsePrefs({ columns: 'nope' }).columns).toEqual({})
    expect(parsePrefs({ columns: [1] }).columns).toEqual({})
    const worst = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`${i}`.padEnd(200, 'x'), Array.from({ length: 20 }, () => 99999.99)]))
    expect(JSON.stringify(parsePrefs({ columns: worst }).columns).length).toBeLessThan(MAX_PREFS_BYTES / 1.5)
  })
})
