// @vitest-environment jsdom
/** The saved-views menu: one toolbar button however many views there are; apply, find, rename, delete, save. */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { SavedViews } from '@/components/app/SavedViews'
import { MAX_VIEWS } from '@/prefs/filterState'
import type { SavedView } from '@/prefs/filterState'

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({ matches: false, media, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

let root: Root
beforeEach(() => {
  const box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const make = (n: number): SavedView[] => Array.from({ length: n }, (_, i) => ({ id: `v${i}`, name: `View ${i}`, layout: 'list', sort: { key: 'name', dir: 'asc' }, filters: { clauses: [] } }) as unknown as SavedView)
const applied: string[] = []
function Harness({ initial }: { initial: SavedView[] }) {
  const [views, setViews] = React.useState(initial)
  const [activeId, setActive] = React.useState<string | null>(null)
  const props: React.ComponentProps<typeof SavedViews> = {
    views,
    activeId,
    onChange: setViews,
    onApply: (v) => {
      applied.push(v.name)
      setActive(v.id)
    },
    snapshot: () => ({ layout: 'list', sort: { key: 'name', dir: 'asc' }, filters: { clauses: [] } }) as unknown as Omit<SavedView, 'id' | 'name'>,
  }
  return React.createElement(SavedViews, props)
}

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 250))))
const mount = async (initial: SavedView[]) => {
  applied.length = 0
  await act(async () => root.render(React.createElement(MantineProvider, null, React.createElement(Harness, { initial }))))
}
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
const one = (id: string) => all(id)[0]
const click = async (el: HTMLElement) => {
  await act(async () => el.click())
  await tick()
}
const type = async (input: HTMLElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('the saved-views menu', () => {
  it('takes one button on the page however many views there are', async () => {
    await mount(make(30))
    expect(one('view-menu').textContent).toContain('Saved views (30)')
    expect(all('view-item')).toHaveLength(0)
    await click(one('view-menu'))
    expect(all('view-item')).toHaveLength(30)
    expect(one('view-list').style.overflowY).toBe('auto')
  })

  it('finds a view by name, applies it, closes, and names it on the button', async () => {
    await mount(make(12))
    await click(one('view-menu'))
    await type(one('view-search'), 'zzz')
    expect(one('view-no-match')).toBeDefined()
    await type(one('view-search'), 'view 11')
    expect(all('view-item')).toHaveLength(1)
    await click(one('view-apply'))
    expect(applied).toEqual(['View 11'])
    expect(all('view-item')).toHaveLength(0)
    expect(one('view-menu').textContent).toContain('View: View 11')
  })

  it('deletes only after a confirmation, and keeps focus in the menu', async () => {
    await mount(make(2))
    await click(one('view-menu'))
    await click(one('view-delete'))
    expect(all('view-delete-confirm')).toHaveLength(1)
    expect(all('view-item')).toHaveLength(2)
    await click(one('view-delete-confirm'))
    expect(all('view-item')).toHaveLength(1)
    expect(one('saved-views').contains(document.activeElement)).toBe(true)
  })

  it('saves and renames, and says why a name or a 51st view is refused', async () => {
    await mount(make(MAX_VIEWS - 1))
    await click(one('view-menu'))
    await click(one('view-save'))
    await type(one('view-name'), 'view 0')
    await click(one('view-save-confirm'))
    expect(one('view-error').textContent).toContain('already exists')
    await type(one('view-name'), 'Mine')
    await click(one('view-save-confirm'))
    expect(all('view-item')).toHaveLength(MAX_VIEWS)
    await click(one('view-save'))
    await type(one('view-name'), 'One more')
    await click(one('view-save-confirm'))
    expect(one('view-limit-message').textContent).toBe('You can keep up to 50 saved views. Delete one first.')
    await click(all('view-rename')[0]!)
    await type(one('view-rename-input'), 'Renamed')
    await click(one('view-rename-confirm'))
    expect(all('view-item')[0]!.dataset.name).toBe('Renamed')
  })
})
