// @vitest-environment jsdom
/**
 * The file page's right-hand tabbed Details pane (FileTabsRight): Inspect (default), Links (N),
 * and Tasks (N), keeping inactive panels mounted via display: none and preserving D00/D05/D06 invariants.
 */
import fs from 'fs'
import path from 'path'
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/components/app/tagActions', () => ({ addTag: async () => {}, hideTag: async () => {}, resetTag: async () => {} }))

import { FileTabsRight } from '@/components/app/FileTabsRight'
import { GodotFactsCard } from '@/components/app/GodotFactsCard'
import { StaleBadge } from '@/components/app/LinkedFiles'
import { QuakeFactsCard } from '@/components/app/QuakeFactsCard'
import { NOTHING_REFERS, UsedByPanel, UsesPanel } from '@/components/app/ReferencePanels'
import { TagEditor } from '@/components/app/TagEditor'
import { UnrealFactsCard } from '@/components/app/UnrealFactsCard'

let host: HTMLDivElement
let root: Root

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  })) as never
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

const isHiddenPanel = (el: Element | null) => (el as HTMLElement | null)?.style.display === 'none'

describe('FileTabsRight', () => {
  it('defaults to Inspect with TagEditor, engine facts cards, import card, metadata-block, and uses file-side-tab-* without touching file-tab-*', async () => {
    await mount(
      React.createElement(FileTabsRight, {
        pinned: React.createElement(StaleBadge),
        linksCount: 2,
        tasksCount: 1,
        inspect: React.createElement(
          React.Fragment,
          null,
          React.createElement(TagEditor, {
            fileId: 1,
            tags: [{ name: 'godot', source: 'derived', overridden: false }],
            hidden: [],
          }),
          React.createElement(
            'section',
            { 'data-testid': 'godot-import-card' },
            React.createElement(GodotFactsCard, {
              facts: { title: 'Godot import record', rows: [{ label: 'Importer', value: 'texture' }], nodeTypes: [], warnings: [] },
            }),
          ),
          React.createElement(UnrealFactsCard, {
            facts: { title: 'Unreal asset', rows: [{ label: 'Class', value: 'StaticMesh' }], items: [], warnings: [] },
          }),
          React.createElement(QuakeFactsCard, {
            facts: { title: 'Quake map', rows: [{ label: 'Format', value: 'Valve 220' }], notes: [], warnings: [] },
          }),
          React.createElement('div', { 'data-testid': 'metadata-block' }, 'stored metadata'),
        ),
        links: React.createElement(UsesPanel, {
          rows: [
            {
              id: '1',
              kind: 'uses',
              state: 'ok',
              via: null,
              ambiguous: false,
              target: { id: '7', name: 'hero.png', relPath: 'art/hero.png', assetType: 'png', status: 'present' },
              targetPath: 'art/hero.png',
              targetKey: null,
            },
          ],
        }),
        tasks: React.createElement('div', { 'data-testid': 'tasks-slot' }, 'Task items'),
      }),
    )

    const inspectTab = document.querySelector('[data-testid="file-side-tab-inspect"]')
    const linksTab = document.querySelector('[data-testid="file-side-tab-links"]')
    const tasksTab = document.querySelector('[data-testid="file-side-tab-tasks"]')

    expect(inspectTab?.getAttribute('aria-selected')).toBe('true')
    expect(linksTab?.getAttribute('aria-selected')).toBe('false')
    expect(tasksTab?.getAttribute('aria-selected')).toBe('false')
    expect(linksTab?.textContent).toBe('Links (2)')
    expect(tasksTab?.textContent).toBe('Tasks (1)')

    // Must never reuse FileTabs.tsx's file-tab-* namespace.
    expect(document.querySelectorAll('[data-testid^="file-tab-"]')).toHaveLength(0)

    // Pinned bar is rendered above the tabs.
    expect(document.querySelector('[data-testid="file-side-pinned"] [data-testid="stale-badge"]')).not.toBeNull()

    // Default Inspect panel is active and visible with all inspect widgets.
    const inspectPanel = document.querySelector('[data-testid="file-side-panel-inspect"]')
    const linksPanel = document.querySelector('[data-testid="file-side-panel-links"]')
    const tasksPanel = document.querySelector('[data-testid="file-side-panel-tasks"]')

    expect(isHiddenPanel(inspectPanel)).toBe(false)
    expect(inspectPanel?.querySelector('[data-testid="tag-add-input"]')).not.toBeNull()
    expect(inspectPanel?.querySelector('[data-testid="godot-import-card"]')).not.toBeNull()
    expect(inspectPanel?.querySelector('[data-testid="godot-facts"]')).not.toBeNull()
    expect(inspectPanel?.querySelector('[data-testid="unreal-facts"]')).not.toBeNull()
    expect(inspectPanel?.querySelector('[data-testid="quake-facts"]')).not.toBeNull()
    expect(inspectPanel?.querySelector('[data-testid="metadata-block"]')).not.toBeNull()

    // Inactive panels remain mounted in DOM hidden via display: none.
    expect(linksPanel?.querySelector('[data-testid="uses-panel"]')).not.toBeNull()
    expect(tasksPanel?.querySelector('[data-testid="tasks-slot"]')).not.toBeNull()
    expect(isHiddenPanel(linksPanel)).toBe(true)
    expect(isHiddenPanel(tasksPanel)).toBe(true)
  })

  it('appends + on lower-bound Links counts and keeps Links mounted at 0 count (showUsedBy & code files)', async () => {
    await mount(
      React.createElement(FileTabsRight, {
        linksCount: 5002,
        linksCountIsLowerBound: true,
        tasksCount: 3,
        inspect: React.createElement('div', null, 'inspect'),
        links: React.createElement('div', null, 'links'),
        tasks: React.createElement('div', null, 'tasks'),
      }),
    )
    expect(document.querySelector('[data-testid="file-side-tab-links"]')?.textContent).toBe('Links (5002+)')
    expect(document.querySelector('[data-testid="file-side-tab-tasks"]')?.textContent).toBe('Tasks (3)')

    act(() => root.unmount())
    host.remove()

    // D05: Links tab stays rendered & mounted even when linksCount is 0 (e.g. showUsedBy with 0 refs or a code file).
    await mount(
      React.createElement(FileTabsRight, {
        linksCount: 0,
        linksCountIsLowerBound: false,
        tasksCount: 0,
        inspect: React.createElement('div', null, 'Code files are tracked, not previewed.'),
        links: React.createElement(UsedByPanel, {
          fileId: 42,
          used: { rows: [], total: 0, byKind: {}, totalIsLowerBound: false },
        }),
        tasks: React.createElement('div', null, 'No tasks'),
      }),
    )

    const linksTab = document.querySelector('[data-testid="file-side-tab-links"]') as HTMLButtonElement | null
    expect(linksTab).not.toBeNull()
    expect(linksTab?.textContent).toBe('Links (0)')

    await act(async () => {
      linksTab!.click()
    })

    const linksPanel = document.querySelector('[data-testid="file-side-panel-links"]')
    expect(isHiddenPanel(linksPanel)).toBe(false)
    expect(linksPanel?.querySelector('[data-testid="used-by-panel"]')?.textContent).toContain(NOTHING_REFERS)
    expect(linksPanel?.textContent?.toLowerCase()).not.toContain('unused')
  })

  it('switches cleanly between Inspect, Links, and Tasks while keepMounted preserves DOM and input state', async () => {
    await mount(
      React.createElement(FileTabsRight, {
        linksCount: 1,
        tasksCount: 2,
        inspect: React.createElement('input', { 'data-testid': 'draft-inspect', defaultValue: '' }),
        links: React.createElement('div', { 'data-testid': 'links-body' }, 'Linked refs'),
        tasks: React.createElement('input', { 'data-testid': 'draft-tasks', defaultValue: '' }),
      }),
    )

    const inspectTab = document.querySelector('[data-testid="file-side-tab-inspect"]') as HTMLButtonElement
    const linksTab = document.querySelector('[data-testid="file-side-tab-links"]') as HTMLButtonElement
    const tasksTab = document.querySelector('[data-testid="file-side-tab-tasks"]') as HTMLButtonElement
    const inspectPanel = document.querySelector('[data-testid="file-side-panel-inspect"]')
    const linksPanel = document.querySelector('[data-testid="file-side-panel-links"]')
    const tasksPanel = document.querySelector('[data-testid="file-side-panel-tasks"]')

    const inspectInput = document.querySelector('[data-testid="draft-inspect"]') as HTMLInputElement
    inspectInput.value = 'hero-tag'

    await act(async () => {
      tasksTab.click()
    })
    expect(tasksTab.getAttribute('aria-selected')).toBe('true')
    expect(isHiddenPanel(tasksPanel)).toBe(false)
    expect(isHiddenPanel(inspectPanel)).toBe(true)
    expect(isHiddenPanel(linksPanel)).toBe(true)

    const tasksInput = document.querySelector('[data-testid="draft-tasks"]') as HTMLInputElement
    tasksInput.value = 'Fix UVs'

    await act(async () => {
      linksTab.click()
    })
    expect(linksTab.getAttribute('aria-selected')).toBe('true')
    expect(isHiddenPanel(linksPanel)).toBe(false)
    expect(isHiddenPanel(tasksPanel)).toBe(true)
    expect(isHiddenPanel(inspectPanel)).toBe(true)

    await act(async () => {
      inspectTab.click()
    })
    expect(inspectTab.getAttribute('aria-selected')).toBe('true')
    expect(isHiddenPanel(inspectPanel)).toBe(false)

    // Both inputs survived tab switches without unmounting.
    expect((document.querySelector('[data-testid="draft-inspect"]') as HTMLInputElement).value).toBe('hero-tag')
    expect((document.querySelector('[data-testid="draft-tasks"]') as HTMLInputElement).value).toBe('Fix UVs')
  })

  it('wires /files/[id]/page.tsx with FileTabsRight while preserving D06 (QuakeLinks on left) and audit cleanups', () => {
    const source = fs.readFileSync(path.resolve('src/app/(frontend)/files/[id]/page.tsx'), 'utf8')
    expect(source).toContain('<FileTabsRight')
    expect(source).toContain('linksCountIsLowerBound={used.totalIsLowerBound}')

    // D06: QuakeLinks / QuakeLinksLoader stay in the left main pane above FileTabs (not inside linksContent).
    const linksBlockStart = source.indexOf('const linksContent =')
    const tasksBlockStart = source.indexOf('const tasksContent =')
    const linksSlice = source.slice(linksBlockStart, tasksBlockStart)
    expect(linksSlice).not.toContain('QuakeLinks')
    expect(linksSlice).not.toContain('godot-import-card')

    const inspectBlockStart = source.indexOf('const inspectContent =')
    const inspectSlice = source.slice(inspectBlockStart, linksBlockStart)
    expect(inspectSlice).toContain('godot-import-card')

    const mainStart = source.indexOf('<FocusReporter')
    const fileTabsPos = source.indexOf('<FileTabs', mainStart)
    const quakeLinksPos = source.indexOf('<QuakeLinks view={links.view} />', mainStart)
    expect(quakeLinksPos).toBeGreaterThan(mainStart)
    expect(quakeLinksPos).toBeLessThan(fileTabsPos)

    // Audit cleanups: redundant Preview heading removed and audio heading capitalized.
    expect(source).not.toContain('id="preview-h"')
    expect(source).not.toContain('>audio<')
    expect(source).toContain('>Audio<')
  })
})
