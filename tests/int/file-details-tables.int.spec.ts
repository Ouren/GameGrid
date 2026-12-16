// @vitest-environment jsdom
/**
 * The Details panel on a file page is made of data tables: tags with their source and a Hide, Remove or Restore button, the
 * Uses and Used by lists grouped under heading rows, and harmonized facts card headings. Modules under test: TagEditor.tsx, ReferencePanels.tsx, QuakeFactsCard.tsx.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/components/app/tagActions', () => ({ addTag: async () => {}, hideTag: async () => {}, resetTag: async () => {} }))

import { FactsCard } from '@/components/app/FactsCard'
import { UsedByPanel, UsesPanel } from '@/components/app/ReferencePanels'
import { TagEditor } from '@/components/app/TagEditor'

let host: HTMLDivElement
let root: Root
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const mount = async (node: React.ReactNode) => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node)))
}

describe('the tags table', () => {
  it('lists each tag with its source and the right button, and the hidden ones under their own heading', async () => {
    await mount(React.createElement(TagEditor, { fileId: 1, tags: [{ name: 'godot', source: 'derived', overridden: false }, { name: 'boss', source: 'manual', overridden: false }], hidden: ['old'] }))
    const rows = [...document.querySelectorAll('[data-testid="tag-row"]')]
    expect(rows.map((r) => r.querySelector('td')!.textContent)).toEqual(['godot', 'boss'])
    expect(document.querySelector('[aria-label="Hide tag godot"]')).not.toBeNull()
    expect(document.querySelector('[aria-label="Remove tag boss"]')).not.toBeNull()
    expect(document.querySelector('[aria-label="Restore tag old"]')).not.toBeNull()
    expect(document.querySelector('th[scope="colgroup"]')!.textContent).toBe('Hidden by you (1)')
  })

  it('says so when there are no tags', async () => {
    await mount(React.createElement(TagEditor, { fileId: 1, tags: [], hidden: [] }))
    expect(document.body.textContent).toContain('No tags yet.')
    expect(document.querySelector('table')).toBeNull()
  })
})

describe('the Uses and Used by tables', () => {
  it('group rows under a heading row per kind, with the state in its own column', async () => {
    const target = { id: '7', name: 'hero.png', relPath: 'art/hero.png' }
    await mount(React.createElement(UsesPanel, { rows: [{ id: '1', kind: 'texture', state: 'ok', target, targetPath: 'art/hero.png', targetKey: null }, { id: '2', kind: 'texture', state: 'missing', target: null, targetPath: 'art/gone.png', targetKey: null }] as never }))
    expect(document.querySelectorAll('[data-testid="uses-item"]')).toHaveLength(2)
    expect(document.querySelectorAll('[data-testid="uses-group"] th[scope="colgroup"]')).toHaveLength(1)
    expect(document.querySelector('[data-testid="use-state"]')!.getAttribute('data-state')).toBe('missing')
  })

  it('says when nothing refers to the file', async () => {
    await mount(React.createElement(UsedByPanel, { fileId: 1, used: { rows: [], total: 0, byKind: {}, nextAfterId: null, totalIsLowerBound: false } as never }))
    expect(document.querySelector('[data-testid="used-by-panel"]')!.textContent).toContain('Nothing indexed refers to this file')
  })
})

describe('FactsCard for Quake facts', () => {
  it('renders an h3 heading while keeping its testid and accessible table names', async () => {
    await mount(
      React.createElement(FactsCard, {
        facts: { testId: 'quake-facts', title: 'Quake map', rows: [{ label: 'Format', value: 'Valve 220' }], notes: [], warnings: [], warningsHeading: 'Warnings' },
      }),
    )
    const mapCard = document.querySelector('[data-testid="quake-facts"]')!
    expect(mapCard.querySelector('h3')?.textContent).toBe('Quake map')
    expect(mapCard.querySelector('table[aria-label="Quake map facts"]')).not.toBeNull()

    act(() => root.unmount())
    host.remove()

    await mount(
      React.createElement(FactsCard, {
        facts: { testId: 'quake-facts', title: 'Quake texture file (WAD)', rows: [{ label: 'Type', value: 'WAD2' }], notes: [], warnings: [], warningsHeading: 'Warnings' },
      }),
    )
    const wadCard = document.querySelector('[data-testid="quake-facts"]')!
    expect(wadCard.querySelector('h3')?.textContent).toBe('Quake texture file (WAD)')
    expect(wadCard.querySelector('table[aria-label="Quake texture file (WAD) facts"]')).not.toBeNull()
  })
})
