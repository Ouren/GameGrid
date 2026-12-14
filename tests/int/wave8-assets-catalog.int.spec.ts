// @vitest-environment jsdom
/**
 * Wave 8 tests: interactive `AssetsTable` filter/sort/export catalog on `/assets`.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { AssetsTable, assetsToCsv, filterAndSortAssets, type AssetCatalogRow } from '@/components/app/AssetsTable'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

const SAMPLE_ROWS: AssetCatalogRow[] = [
  { id: 1, name: '=HeroSword', assetType: 'prop', status: 'approved', fileCount: 3, thumbFileId: 10 },
  { id: 2, name: '+GoblinIdle', assetType: 'animation', status: 'review', fileCount: 1, thumbFileId: 11 },
  { id: 3, name: 'AmbientForest', assetType: 'audio', status: 'todo', fileCount: 5, thumbFileId: null },
]

describe('filterAndSortAssets & assetsToCsv', () => {
  it('filters by query, type, and status and sorts cleanly', () => {
    expect(filterAndSortAssets(SAMPLE_ROWS, { query: 'goblin', type: '', status: '', sort: 'name' }).map((r) => r.id)).toEqual([2])
    expect(filterAndSortAssets(SAMPLE_ROWS, { query: '', type: 'prop', status: '', sort: 'name' }).map((r) => r.id)).toEqual([1])
    expect(filterAndSortAssets(SAMPLE_ROWS, { query: '', type: '', status: 'todo', sort: 'name' }).map((r) => r.id)).toEqual([3])
    expect(filterAndSortAssets(SAMPLE_ROWS, { query: '', type: '', status: '', sort: 'files' }).map((r) => r.id)).toEqual([3, 1, 2])
    expect(filterAndSortAssets(SAMPLE_ROWS, { query: '', type: '', status: '', sort: 'status' }).map((r) => r.id)).toEqual([1, 2, 3])
  })

  it('escapes CSV formula prefixes and outputs RFC 4180 CSV', () => {
    const csv = assetsToCsv(SAMPLE_ROWS)
    expect(csv.split('\n')[0]).toBe('"id","name","assetType","status","fileCount"')
    expect(csv).toContain('"\'=HeroSword"')
    expect(csv).toContain('"\'+GoblinIdle"')
  })
})

describe('AssetsTable interactive rendering', () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('filters rows live via search and type dropdown while preserving existing E2E testids', async () => {
    await act(async () => {
      root.render(React.createElement(MantineProvider, null, React.createElement(AssetsTable, { rows: SAMPLE_ROWS })))
    })

    expect(host.querySelector('[data-testid="assets-table"]')).not.toBeNull()
    expect(host.querySelectorAll('[data-testid="asset-row"]')).toHaveLength(3)

    const typeSel = host.querySelector<HTMLSelectElement>('[data-testid="assets-type-filter"]')!
    await act(async () => {
      typeSel.value = 'audio'
      typeSel.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(host.querySelectorAll('[data-testid="asset-row"]')).toHaveLength(1)
    expect(host.querySelector('[data-testid="asset-link"]')?.textContent).toBe('AmbientForest')
    expect(host.querySelector('[data-testid="assets-filter-count"]')?.textContent).toBe('Showing 1 of 3')
  })
})
