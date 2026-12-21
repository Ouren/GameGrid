// @vitest-environment jsdom
/**
 * Unit and interactive component tests for the Dependency Graph upgrade:
 * computeImpactChain (including cycles), filterDependencyGraph, and DependencyGraph UI.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const pushMock = vi.fn()

vi.mock('next/link', () => ({
  default: (props: React.ComponentProps<'a'>) => React.createElement('a', props),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}))

import { DependencyGraph } from '@/components/app/DependencyGraph'
import { WorkspaceGraphClient } from '@/components/app/WorkspaceGraphClient'
import {
  computeImpactChain,
  dependencyEdgeKey,
  filterDependencyGraph,
} from '@/components/app/dependencyGraphLayout'
import type { DependencyGraphResult } from '@/model/dependencyGraph'

function makeSampleGraph(): DependencyGraphResult {
  return {
    rootId: '3',
    direction: 'both',
    maxDepth: 2,
    upstreamCount: 2,
    downstreamCount: 2,
    missingCount: 1,
    truncated: false,
    nodes: [
      { id: '1', fileId: '1', name: 'Level.tscn', relPath: 'scenes/Level.tscn', assetType: 'scene', kind: 'scene', depth: -2, missing: false, ambiguous: false },
      { id: '2', fileId: '2', name: 'Hero.tscn', relPath: 'prefabs/Hero.tscn', assetType: 'scene', kind: 'scene', depth: -1, missing: false, ambiguous: true },
      { id: '3', fileId: '3', name: 'Hero.tres', relPath: 'materials/Hero.tres', assetType: 'material', kind: 'other', depth: 0, missing: false, ambiguous: false },
      { id: '4', fileId: '4', name: 'Albedo.png', relPath: 'textures/Albedo.png', assetType: 'image', kind: 'image', depth: 1, missing: false, ambiguous: false },
      { id: 'missing:textures/Bump.png', fileId: null, name: 'Bump.png', relPath: 'textures/Bump.png', assetType: 'unknown', kind: 'other', depth: 1, missing: true, ambiguous: false },
      { id: '6', fileId: '6', name: 'Isolated.png', relPath: 'textures/Isolated.png', assetType: 'image', kind: 'image', depth: 1, missing: false, ambiguous: false },
    ],
    edges: [
      { id: 'e1', from: '1', to: '2', kind: 'scene', kindLabel: 'Scene', via: 'path', ambiguous: false },
      { id: 'e2', from: '2', to: '3', kind: 'material', kindLabel: 'Material', via: 'key', ambiguous: true },
      { id: 'e3', from: '3', to: '4', kind: 'texture', kindLabel: 'Texture', via: 'key', ambiguous: false },
      { id: 'e4', from: '3', to: 'missing:textures/Bump.png', kind: 'texture', kindLabel: 'Texture', via: '', ambiguous: false },
    ],
  }
}

describe('computeImpactChain', () => {
  it('computes full transitive upstream and downstream sets and edge keys', () => {
    const graph = makeSampleGraph()
    const chain = computeImpactChain(graph, '3')
    expect([...chain.upstreamNodes].sort()).toEqual(['1', '2'])
    expect([...chain.downstreamNodes].sort()).toEqual(['4', 'missing:textures/Bump.png'])
    expect(chain.upstreamEdges.has(dependencyEdgeKey(graph.edges[0]))).toBe(true)
    expect(chain.upstreamEdges.has(dependencyEdgeKey(graph.edges[1]))).toBe(true)
    expect(chain.downstreamEdges.has(dependencyEdgeKey(graph.edges[2]))).toBe(true)
    expect(chain.downstreamEdges.has(dependencyEdgeKey(graph.edges[3]))).toBe(true)
    expect(chain.upstreamNodes.has('6')).toBe(false)
    expect(chain.downstreamNodes.has('6')).toBe(false)
  })

  it('handles cycles and self-loops cleanly without infinite traversal', () => {
    const cyclic: DependencyGraphResult = {
      rootId: 'a',
      direction: 'both',
      maxDepth: 3,
      upstreamCount: 1,
      downstreamCount: 2,
      missingCount: 0,
      truncated: false,
      nodes: [
        { id: 'a', fileId: '1', name: 'A', relPath: 'A', assetType: 'scene', kind: 'scene', depth: 0, missing: false, ambiguous: false },
        { id: 'b', fileId: '2', name: 'B', relPath: 'B', assetType: 'scene', kind: 'scene', depth: 1, missing: false, ambiguous: false },
        { id: 'c', fileId: '3', name: 'C', relPath: 'C', assetType: 'scene', kind: 'scene', depth: 2, missing: false, ambiguous: false },
      ],
      edges: [
        { id: '1', from: 'a', to: 'b', kind: 'scene', kindLabel: 'Scene', via: 'path', ambiguous: false },
        { id: '2', from: 'b', to: 'c', kind: 'scene', kindLabel: 'Scene', via: 'path', ambiguous: false },
        { id: '3', from: 'c', to: 'a', kind: 'scene', kindLabel: 'Scene', via: 'path', ambiguous: false },
        { id: '4', from: 'a', to: 'a', kind: 'scene', kindLabel: 'Scene', via: 'path', ambiguous: false },
      ],
    }

    const chain = computeImpactChain(cyclic, 'a')
    expect([...chain.upstreamNodes].sort()).toEqual(['b', 'c'])
    expect([...chain.downstreamNodes].sort()).toEqual(['b', 'c'])
    expect(chain.upstreamNodes.has('a')).toBe(false)
    expect(chain.downstreamNodes.has('a')).toBe(false)
  })
})

describe('filterDependencyGraph', () => {
  it('returns all nodes and edges when no filter is set', () => {
    const graph = makeSampleGraph()
    const res = filterDependencyGraph(graph, { query: '', status: 'all', edgeKind: 'all' })
    expect(res.matchCount).toBe(graph.nodes.length)
    expect(res.visibleEdgeKeys.size).toBe(graph.edges.length)
  })

  it('filters by query, status, and edge kind', () => {
    const graph = makeSampleGraph()

    const byQuery = filterDependencyGraph(graph, { query: 'bump' })
    expect(byQuery.matchCount).toBe(1)
    expect(byQuery.matchingNodeIds.has('missing:textures/Bump.png')).toBe(true)
    expect(byQuery.visibleEdgeKeys.has(dependencyEdgeKey(graph.edges[3]))).toBe(true)

    const byMissing = filterDependencyGraph(graph, { status: 'missing' })
    expect([...byMissing.matchingNodeIds]).toEqual(['missing:textures/Bump.png'])
    expect(byMissing.visibleEdgeKeys.size).toBe(1)

    const byAmbiguous = filterDependencyGraph(graph, { status: 'ambiguous' })
    expect([...byAmbiguous.matchingNodeIds]).toEqual(['2'])

    const byKind = filterDependencyGraph(graph, { edgeKind: 'material' })
    expect([...byKind.matchingNodeIds].sort()).toEqual(['2', '3'])
    expect([...byKind.visibleEdgeKeys]).toEqual([dependencyEdgeKey(graph.edges[1])])

    const combined = filterDependencyGraph(graph, { query: 'hero', edgeKind: 'texture' })
    expect([...combined.matchingNodeIds]).toEqual(['3'])
    expect(combined.visibleEdgeKeys.size).toBe(2)
  })
})

let host: HTMLDivElement
let root: Root

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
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

beforeEach(() => {
  pushMock.mockReset()
})

afterEach(() => {
  if (root) act(() => root.unmount())
  host?.remove()
  vi.unstubAllGlobals()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
})

const mount = async (node: React.ReactNode) => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => {
    root.render(
      React.createElement(
        MantineProvider,
        { env: 'test' } as React.ComponentProps<typeof MantineProvider>,
        node,
      ),
    )
  })
}

const flushFetch = async () => {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('DependencyGraph interactive UI', () => {
  it('opens, filters nodes, highlights impact chains, opens files, and re-centers with breadcrumbs', async () => {
    const sample = makeSampleGraph()
    const recentered: DependencyGraphResult = {
      ...sample,
      rootId: '2',
      nodes: sample.nodes.map((n) => ({
        ...n,
        depth: n.id === '2' ? 0 : n.id === '1' ? -1 : 1,
      })),
    }

    const fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => (url.includes('/files/2/graph') ? recentered : sample),
    }))
    vi.stubGlobal('fetch', fetchMock)

    await mount(React.createElement(DependencyGraph, { fileId: '3' }))

    expect(document.querySelector('[data-testid="dependency-graph"]')).not.toBeNull()
    const toggle = document.querySelector('[data-testid="dependency-graph-toggle"]') as HTMLButtonElement
    expect(toggle).not.toBeNull()
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      toggle.click()
    })
    await flushFetch()

    expect(fetchMock).toHaveBeenCalledWith('/files/3/graph?dir=both&depth=2', expect.anything())
    expect(document.querySelector('[data-testid="dependency-graph-summary"]')?.textContent).toContain('Used by 2')
    const fullView = document.querySelector('[data-testid="dependency-graph-full-view"]') as HTMLAnchorElement
    expect(fullView?.getAttribute('href')).toBe('/graph?fileId=3')

    // Edge-kind selector appears because multiple edge kinds exist.
    expect(document.querySelector('select[aria-label="Filter edge kind"]')).not.toBeNull()

    // Search filters nodes and updates match count.
    const searchInput = document.querySelector('input[aria-label="Search graph nodes"]') as HTMLInputElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(searchInput, 'Bump')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(document.querySelector('[data-testid="dependency-graph-match-count"]')?.textContent).toBe('1 match')
    expect(document.querySelector('[data-node-id="1"]')?.getAttribute('data-dimmed')).toBe('true')
    expect(document.querySelector('[data-node-id="missing:textures/Bump.png"]')?.getAttribute('data-dimmed')).toBe('false')

    // Clear search before testing selection & impact chain.
    const clearSearch = document.querySelector('button[aria-label="Clear node search"]') as HTMLButtonElement
    await act(async () => {
      clearSearch.click()
    })

    // Click root node (3) to inspect its upstream and downstream impact chain.
    const node3 = document.querySelector('[data-node-id="3"]') as SVGGElement
    await act(async () => {
      node3.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.querySelector('[data-node-id="1"]')?.getAttribute('data-highlight')).toBe('upstream')
    expect(document.querySelector('[data-node-id="4"]')?.getAttribute('data-highlight')).toBe('downstream')
    expect(document.querySelector('[data-node-id="6"]')?.getAttribute('data-dimmed')).toBe('true')
    expect(document.querySelector('[data-testid="inspector-upstream-count"]')?.textContent).toBe('Upstream: 2')
    expect(document.querySelector('[data-testid="inspector-downstream-count"]')?.textContent).toBe('Downstream: 2')

    // Click Hero.tscn (2) and verify Open file link + Re-center action.
    const node2 = document.querySelector('[data-node-id="2"]') as SVGGElement
    await act(async () => {
      node2.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(document.querySelector('[data-testid="inspector-open-file-btn"]')?.getAttribute('href')).toBe('/files/2')

    // Double-click navigable node opens /files/2.
    await act(async () => {
      node2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    })
    expect(pushMock).toHaveBeenCalledWith('/files/2')

    // Re-center graph on Hero.tscn (2).
    const recenterBtn = document.querySelector('[data-testid="inspector-recenter-btn"]') as HTMLButtonElement
    await act(async () => {
      recenterBtn.click()
    })
    await flushFetch()

    expect(fetchMock).toHaveBeenCalledWith('/files/2/graph?dir=both&depth=2', expect.anything())
    const trail = document.querySelector('[data-testid="dependency-graph-trail"]')
    expect(trail?.textContent).toContain('Hero.tres')
    expect(trail?.textContent).toContain('Hero.tscn')

    // Clicking the breadcrumb entry jumps back to Hero.tres (3).
    const backBtn = trail?.querySelector('button') as HTMLButtonElement
    await act(async () => {
      backBtn.click()
    })
    await flushFetch()
    expect(fetchMock).toHaveBeenLastCalledWith('/files/3/graph?dir=both&depth=2', expect.anything())
  })

  it('supports fullScreen mode and keyboard zoom controls', async () => {
    const sample = makeSampleGraph()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => sample,
      })),
    )

    await mount(React.createElement(DependencyGraph, { fileId: '3', defaultOpen: true, fullScreen: true }))
    await flushFetch()

    expect(document.querySelector('[data-testid="dependency-graph-toggle"]')).toBeNull()
    expect(document.querySelector('[data-testid="dependency-graph-full-view"]')).toBeNull()

    const viewport = document.querySelector('[data-testid="dependency-graph-viewport"]') as HTMLDivElement
    const svg = viewport.querySelector('svg') as SVGSVGElement
    expect(svg.style.transform).toContain('scale(1)')

    await act(async () => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }))
    })
    expect(svg.style.transform).toContain('scale(1.25)')

    await act(async () => {
      viewport.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }))
    })
    expect(svg.style.transform).toContain('scale(1)')
  })

  it('recovers selection and scope when rerendered with unconnected files from another project', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          rootId: '20',
          direction: 'both',
          maxDepth: 2,
          nodes: [{ id: '20', fileId: '20', name: 'Solo.png', relPath: 'Solo.png', assetType: 'image', kind: 'image', depth: 0, missing: false, ambiguous: false }],
          edges: [],
          upstreamCount: 0,
          downstreamCount: 0,
          missingCount: 0,
          truncated: false,
        }),
      })),
    )

    await mount(
      React.createElement(WorkspaceGraphClient, {
        files: [
          { id: '1', name: 'Hero.tscn', relPath: 'scenes/Hero.tscn', assetType: 'scene', outgoingCount: 1, incomingCount: 0, totalRefs: 1 },
          { id: '2', name: 'Loose.png', relPath: 'art/Loose.png', assetType: 'image', outgoingCount: 0, incomingCount: 0, totalRefs: 0 },
        ],
        initialFileId: '1',
      }),
    )
    await flushFetch()

    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          { env: 'test' } as React.ComponentProps<typeof MantineProvider>,
          React.createElement(WorkspaceGraphClient, {
            files: [
              { id: '20', name: 'Solo.png', relPath: 'Solo.png', assetType: 'image', outgoingCount: 0, incomingCount: 0, totalRefs: 0 },
            ],
            initialFileId: '20',
          }),
        ),
      )
    })
    await flushFetch()

    expect(document.body.textContent).toContain('Solo.png')
    expect(document.body.textContent).toContain('1 file')
    expect(document.body.textContent).not.toContain('No files match this filter.')
  })
})
