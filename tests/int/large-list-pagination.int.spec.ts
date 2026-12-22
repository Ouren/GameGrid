// @vitest-environment jsdom
/**
 * Verifies large-list progressive pagination and filter/level reset in AssetMatrix and ReadinessView.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}))
vi.mock('next/link', () => ({
  default: ({ prefetch: _p, ...rest }: React.ComponentProps<'a'> & { prefetch?: boolean }) =>
    React.createElement('a', rest),
}))
vi.mock('@/components/app/pipelineActions', () => ({
  applyPipelineTemplateAction: vi.fn(async () => ({ ok: true, created: 0 })),
}))
vi.mock('@/components/app/reviewQueueActions', () => ({
  createReviewPlaylistAction: vi.fn(async () => ({ ok: true, id: 1 })),
}))

import { AssetMatrix, MATRIX_PAGE_SIZE, type MatrixAssetRow } from '@/components/app/AssetMatrix'
import { READINESS_PAGE_SIZE, ReadinessView } from '@/components/app/ReadinessView'
import { DEFAULT_PIPELINE_CONFIG } from '@/model/pipelineSchema'
import type { LevelCandidate, LevelReadinessReport, ReadinessDependency } from '@/model/readiness'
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
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  box.remove()
})

const byTestId = (id: string) => box.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const countRows = (prefix: string) => box.querySelectorAll(`[data-testid^="${prefix}"]`).length

function makeAssets(count: number): MatrixAssetRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    name: `Asset ${i + 1}`,
    assetType: i < 150 ? 'prop' : 'character',
    status: 'todo',
  }))
}

function makeReport(levelId: number, depCount: number): LevelReadinessReport {
  const level: LevelCandidate = {
    id: levelId,
    sourceId: '1',
    name: `level_${levelId}.tscn`,
    relPath: `levels/level_${levelId}.tscn`,
    ext: '.tscn',
    engine: 'godot',
    label: 'Godot scene',
  }
  const dependencies: ReadinessDependency[] = Array.from({ length: depCount }, (_, i) => ({
    fileId: i + 1,
    name: `file_${i + 1}.png`,
    relPath: `tex/file_${i + 1}.png`,
    ext: '.png',
    category: 'texture',
    depth: 1,
    reviewStatus: i % 2 === 0 ? 'approved' : 'pending',
    versionId: i + 1000,
    stale: i % 5 === 0,
    specs: { category: 'texture', sourceScope: 'direct', width: 64, height: 64 },
    budget: { status: 'within', naniteExempt: false, violations: [] },
  }))
  return {
    level,
    totalDependencies: depCount,
    approved: Math.ceil(depCount / 2),
    pending: Math.floor(depCount / 2),
    needsChanges: 0,
    untracked: 0,
    staleCount: Math.ceil(depCount / 5),
    missingCount: 0,
    approvalPct: 50,
    unapprovedVersionIds: [],
    ofpaActorCount: 0,
    excludedCodeCount: 0,
    redirectorCount: 0,
    truncated: false,
    missingPaths: [],
    warnings: [],
    perfRollup: {
      totalTriangles: 0,
      totalEstimatedVramBytes: 0,
      totalSizeBytes: 0,
      meshCount: 0,
      textureCount: depCount,
      audioCount: 0,
      sceneCount: 0,
      otherCount: 0,
      budgetWarningFiles: 0,
      budgetViolationCount: 0,
    },
    dependencies,
  }
}

describe('AssetMatrix pagination', () => {
  it('pages rows by MATRIX_PAGE_SIZE, expands with Show more / Show all, and resets on filter change', async () => {
    const assets = makeAssets(250)
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(AssetMatrix, {
            assets,
            pipeline: DEFAULT_PIPELINE_CONFIG,
            tasks: [],
            versions: [],
          }),
        ),
      )
    })

    expect(countRows('matrix-row-')).toBe(MATRIX_PAGE_SIZE)
    expect(byTestId('matrix-pagination')?.textContent).toContain(`Showing ${MATRIX_PAGE_SIZE} of 250 assets`)
    expect(byTestId('matrix-show-all')?.textContent).toContain('Show all (250)')

    await act(async () => {
      byTestId('matrix-show-more')!.click()
    })
    expect(countRows('matrix-row-')).toBe(200)
    expect(byTestId('matrix-pagination')?.textContent).toContain('Showing 200 of 250 assets')
    expect(byTestId('matrix-show-all')).toBeNull()

    await act(async () => {
      byTestId('matrix-show-more')!.click()
    })
    expect(countRows('matrix-row-')).toBe(250)
    expect(byTestId('matrix-pagination')).toBeNull()

    // Changing filter resets pagination back to MATRIX_PAGE_SIZE (prop has 150 items).
    const filter = byTestId('matrix-type-filter') as HTMLSelectElement
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
      setter.call(filter, 'prop')
      filter.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(countRows('matrix-row-')).toBe(MATRIX_PAGE_SIZE)
    expect(byTestId('matrix-pagination')?.textContent).toContain(`Showing ${MATRIX_PAGE_SIZE} of 150 assets`)
  })

  it('expands all rows immediately via Show all when more than one page remains', async () => {
    const assets = makeAssets(250)
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(AssetMatrix, {
            assets,
            pipeline: DEFAULT_PIPELINE_CONFIG,
            tasks: [],
            versions: [],
          }),
        ),
      )
    })

    await act(async () => {
      byTestId('matrix-show-all')!.click()
    })
    expect(countRows('matrix-row-')).toBe(250)
    expect(byTestId('matrix-pagination')).toBeNull()
  })
})

describe('ReadinessView pagination', () => {
  it('pages dependencies by READINESS_PAGE_SIZE, expands with Show more / Show all, and resets on filter or level change', async () => {
    const report1 = makeReport(1, 250)
    const report2 = makeReport(2, 220)
    const levels = [report1.level, report2.level]

    const renderReport = (report: LevelReadinessReport) =>
      act(async () => {
        root.render(
          React.createElement(
            MantineProvider,
            null,
            React.createElement(
              PrefsProvider,
              null,
              React.createElement(ReadinessView, { levels, report }),
            ),
          ),
        )
      })

    await renderReport(report1)
    expect(countRows('readiness-row-')).toBe(READINESS_PAGE_SIZE)
    expect(byTestId('readiness-pagination')?.textContent).toContain(`Showing ${READINESS_PAGE_SIZE} of 250 dependencies`)
    expect(byTestId('readiness-show-all')?.textContent).toContain('Show all (250)')

    await act(async () => {
      byTestId('readiness-show-more')!.click()
    })
    expect(countRows('readiness-row-')).toBe(200)
    expect(byTestId('readiness-pagination')?.textContent).toContain('Showing 200 of 250 dependencies')
    expect(byTestId('readiness-show-all')).toBeNull()

    await act(async () => {
      byTestId('readiness-show-more')!.click()
    })
    expect(countRows('readiness-row-')).toBe(250)
    expect(byTestId('readiness-pagination')).toBeNull()

    // Switching level resets back to READINESS_PAGE_SIZE.
    await renderReport(report2)
    expect(countRows('readiness-row-')).toBe(READINESS_PAGE_SIZE)
    expect(byTestId('readiness-pagination')?.textContent).toContain(`Showing ${READINESS_PAGE_SIZE} of 220 dependencies`)

    // Expanding via Show all then switching filter resets back to READINESS_PAGE_SIZE (attention has > 100 items).
    await act(async () => {
      byTestId('readiness-show-all')!.click()
    })
    expect(countRows('readiness-row-')).toBe(220)
    expect(byTestId('readiness-pagination')).toBeNull()

    const attentionRadio = box.querySelector<HTMLInputElement>('input[type="radio"][value="attention"]')
    expect(attentionRadio).not.toBeNull()
    await act(async () => {
      attentionRadio!.click()
    })
    expect(countRows('readiness-row-')).toBe(READINESS_PAGE_SIZE)
  })
})
