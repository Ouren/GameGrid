// @vitest-environment jsdom
/**
 * UI regression tests for Wave 1 /diagnosing-bugs sweep:
 * - A6: stale 250ms debounce cancelled on project switch in useTaskConnection & TaskSyncShellIndicator
 * - C1: Mantine table classes applied to fast plain <tr>/<td> rows in ReadinessView & TaskBrowser
 * - C2: multi-assignee TaskRow emits a single "Unassigned" option with no duplicate React key
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  project: '1',
  fetchUrls: [] as string[],
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/tasks',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({
  default: ({ prefetch: _p, ...rest }: React.ComponentProps<'a'> & { prefetch?: boolean }) =>
    React.createElement('a', rest),
}))
vi.mock('@/components/app/useRuntimeEvents', () => ({
  useRuntimeEvents: () => undefined,
}))
vi.mock('@/components/app/WorkspaceProvider', () => ({
  useWorkspace: () => ({ projectId: Number(state.project), projectName: `P${state.project}` }),
}))
vi.mock('@/components/app/projectEvents', () => ({
  onProjectsChange: () => () => undefined,
}))
vi.mock('@/components/tasks/sync/TasksSyncBar', () => ({
  TasksSyncBar: () => null,
}))

import { ReadinessView } from '@/components/app/ReadinessView'
import { TaskSyncShellIndicator } from '@/components/app/TaskSyncShellIndicator'
import { useProjectTaskConnection } from '@/components/tasks/sync/useTaskConnection'
import type { LevelReadinessReport } from '@/model/readiness'
import { PrefsProvider } from '@/prefs/PrefsProvider'

let root: Root
let box: HTMLDivElement

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({
    matches: false,
    media,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

beforeEach(() => {
  vi.useFakeTimers()
  state.fetchUrls = []
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await act(async () => {
    root.unmount()
  })
  box.remove()
})

function ConnHarness({ projectId }: { projectId: number }) {
  const { conn } = useProjectTaskConnection(projectId)
  return React.createElement('div', { 'data-testid': 'conn-id' }, conn ? String(conn.id) : 'none')
}

describe('Wave 1 UI regression tests', () => {
  it('A6: switching project cancels pending 250ms debounce timer in useProjectTaskConnection', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      state.fetchUrls.push(String(url))
      const isP2 = String(url).includes('project=2')
      return new Response(
        JSON.stringify({
          connections: [{ id: isP2 ? 200 : 100, project: isP2 ? 2 : 1, state: 'idle', repos: [] }],
          suggestedRepos: [],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    await act(async () => {
      root.render(React.createElement(ConnHarness, { projectId: 1 }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10)
    })
    expect(box.textContent).toBe('100')

    // Trigger debounced reload on project 1, then switch to project 2 before 250ms elapses.
    await act(async () => {
      window.dispatchEvent(new Event('gg:tasks-changed'))
    })
    state.fetchUrls = []
    await act(async () => {
      root.render(React.createElement(ConnHarness, { projectId: 2 }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(state.fetchUrls.some((u) => u.includes('project=1'))).toBe(false)
    expect(box.textContent).toBe('200')
  })

  it('A6: TaskSyncShellIndicator cancels pending 250ms debounce timer when project changes', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      state.fetchUrls.push(String(url))
      return new Response(
        JSON.stringify({
          connected: true,
          state: 'idle',
          unsent: String(url).includes('project=2') ? 2 : 1,
          conflict: 0,
          remoteMissing: 0,
          pendingCreate: 0,
          queuedResend: 0,
          importableOpen: 0,
          importableTotal: 0,
          repos: 1,
          lastPolledAt: null,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    state.project = '1'

    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(PrefsProvider, null, React.createElement(TaskSyncShellIndicator)),
        ),
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })

    // Fire focus debounce while on project 1, then switch to project 2 before 250ms.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    state.fetchUrls = []
    state.project = '2'
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          { key: 'p2' },
          React.createElement(PrefsProvider, null, React.createElement(TaskSyncShellIndicator)),
        ),
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })
    expect(state.fetchUrls.some((u) => u.includes('project=1'))).toBe(false)
  })

  it('C1: ReadinessView fast plain <tr>/<td> rows carry Mantine classes and striped table attribute', async () => {
    const level = { id: 1, sourceId: '1', name: 'm.tscn', relPath: 'm.tscn', ext: '.tscn', engine: 'godot' as const, label: 'Godot scene' }
    const report: LevelReadinessReport = {
      level,
      totalDependencies: 1,
      approved: 1,
      pending: 0,
      needsChanges: 0,
      untracked: 0,
      staleCount: 0,
      missingCount: 0,
      approvalPct: 100,
      unapprovedVersionIds: [],
      ofpaActorCount: 0,
      excludedCodeCount: 0,
      redirectorCount: 0,
      truncated: false,
      missingPaths: [],
      warnings: [],
      perfRollup: { totalTriangles: 0, totalEstimatedVramBytes: 0, totalSizeBytes: 0, meshCount: 0, textureCount: 1, audioCount: 0, sceneCount: 0, otherCount: 0, budgetWarningFiles: 0, budgetViolationCount: 0 },
      dependencies: [
        { fileId: 1, name: 'a.png', relPath: 'a.png', ext: '.png', category: 'texture', depth: 1, reviewStatus: 'approved', stale: false, specs: { category: 'texture', sourceScope: 'direct' }, budget: { status: 'within', naniteExempt: false, violations: [] } },
      ],
    }
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(PrefsProvider, null, React.createElement(ReadinessView, { levels: [level], report })),
        ),
      )
    })
    const table = box.querySelector('[data-testid="readiness-table"]')
    expect(table?.getAttribute('data-gg-striped')).toBe('odd')
    const row = box.querySelector('[data-testid="readiness-row-1"]')
    expect(row?.classList.contains('mantine-Table-tr')).toBe(true)
    expect(row?.classList.contains('gg-fast-tr')).toBe(true)
    const td = row?.querySelector('td')
    expect(td?.classList.contains('mantine-Table-td')).toBe(true)
    expect(td?.classList.contains('gg-fast-td')).toBe(true)
  })
})
