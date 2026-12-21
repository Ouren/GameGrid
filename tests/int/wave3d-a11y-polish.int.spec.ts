// @vitest-environment jsdom
/**
 * Wave 3D: A11y fixes, data consistency, BudgetStrip deduplication, unit preferences,
 * detail header icon standardization, and filtered /versions empty state.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getAppPayload: vi.fn(),
  currentProject: vi.fn(),
  currentProjectId: vi.fn(),
  projectHasFolders: vi.fn(),
  listProjectLevels: vi.fn(),
  evaluateLevelReadiness: vi.fn(),
  buildVersionsWhere: vi.fn(),
  fieldDefsFor: vi.fn(),
  loadNotes: vi.fn(),
  loadTaskData: vi.fn(),
  getPublishState: vi.fn(),
  publishHistory: vi.fn(),
  reviewHistory: vi.fn(),
  getActiveBudgets: vi.fn(),
  getFilePreviews: vi.fn(),
  taskSettings: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
}))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/lib/getAppPayload', () => ({ getAppPayload: (...a: unknown[]) => mocks.getAppPayload(...a) }))
vi.mock('@/runtime/workspaceContext', () => ({
  getRequestProject: (...a: unknown[]) => mocks.currentProject(...a),
  getRequestProjectId: (...a: unknown[]) => mocks.currentProjectId(...a),
  projectHasFolders: (...a: unknown[]) => mocks.projectHasFolders(...a),
}))
vi.mock('@/components/app/serverHelpers', () => ({
  fieldDefsFor: (...a: unknown[]) => mocks.fieldDefsFor(...a),
  loadNotes: (...a: unknown[]) => mocks.loadNotes(...a),
  loadTaskData: (...a: unknown[]) => mocks.loadTaskData(...a),
}))
vi.mock('@/model/readiness', () => ({
  listProjectLevels: (...a: unknown[]) => mocks.listProjectLevels(...a),
  evaluateLevelReadiness: (...a: unknown[]) => mocks.evaluateLevelReadiness(...a),
}))
vi.mock('@/model/versionQuery', () => ({
  VERSION_REVIEW_VALUES: ['pending', 'needs-changes', 'approved'] as const,
  buildVersionsWhere: (...a: unknown[]) => mocks.buildVersionsWhere(...a),
}))
vi.mock('@/model', () => ({
  getPublishState: (...a: unknown[]) => mocks.getPublishState(...a),
  publishHistory: (...a: unknown[]) => mocks.publishHistory(...a),
  reviewHistory: (...a: unknown[]) => mocks.reviewHistory(...a),
}))
vi.mock('@/model/budgetsActive', () => ({
  getActiveBudgets: (...a: unknown[]) => mocks.getActiveBudgets(...a),
}))
vi.mock('@/preview/filePage', () => ({
  getFilePreviews: (...a: unknown[]) => mocks.getFilePreviews(...a),
}))
vi.mock('@/tasks/actions', () => ({
  taskSettings: (...a: unknown[]) => mocks.taskSettings(...a),
}))
vi.mock('@/components/app/PreviewWithPrefs', () => ({
  PreviewWithPrefs: ({ source }: { source: { kind: string } }) =>
    React.createElement('div', { 'data-testid': 'mock-preview' }, source.kind),
}))
vi.mock('@/components/app/CompareWithPrefs', () => ({
  CompareWithPrefs: () => React.createElement('div', { 'data-testid': 'mock-compare' }),
}))
vi.mock('@/components/app/NoteThread', () => ({
  NoteThread: () => React.createElement('div', { 'data-testid': 'mock-notes' }),
}))
vi.mock('@/components/app/TaskList', () => ({
  TaskList: () => React.createElement('div', { 'data-testid': 'mock-tasks' }),
}))
vi.mock('@/components/app/BackLink', () => ({
  BackLink: ({ label }: { label: string }) => React.createElement('a', { href: '#' }, label),
  RememberList: () => null,
}))
vi.mock('@/components/app/ExportSummary', () => ({
  ExportSummary: () => null,
}))
vi.mock('@/components/app/FileThumb', () => ({
  FileThumb: () => null,
  firstFileId: () => null,
}))
vi.mock('@/components/app/SplitPane', () => ({
  SplitPane: ({ children, sideChildren }: { children: React.ReactNode; sideChildren: React.ReactNode }) =>
    React.createElement('div', null, children, sideChildren),
}))
vi.mock('@/components/app/VersionPanels', () => ({
  PublishPanel: () => React.createElement('div', { 'data-testid': 'mock-publish-panel' }),
  ReviewPanel: () => React.createElement('div', { 'data-testid': 'mock-review-panel' }),
}))
vi.mock('@/components/app/VersionLinkedTasks', () => ({
  VersionLinkedTasks: () => null,
}))
vi.mock('@/components/app/VersionFiles', () => ({
  AddFilesBox: () => null,
  RemoveFileButton: () => null,
}))
vi.mock('@/components/app/CompareAction', () => ({
  CompareAction: () => null,
}))
vi.mock('@/components/app/DeleteEntity', () => ({
  DeleteEntity: () => null,
  RemoveAssetFile: () => null,
}))
vi.mock('@/components/app/NewVersionForm', () => ({
  NewVersionForm: () => null,
}))
vi.mock('@/components/app/reviewActions', () => ({
  changeReview: vi.fn(async () => ({ ok: true })),
}))
vi.mock('@/components/app/reviewQueueActions', () => ({
  createReviewPlaylistAction: vi.fn(async () => ({ ok: true, id: 1 })),
  exportPlaylistSummaryAction: vi.fn(async () => ({ ok: true, filename: 'q.md', markdown: '', count: 0 })),
  loadReviewItemAction: vi.fn(async () => ({ ok: false, error: 'none' })),
}))
vi.mock('@/components/app/entityActions', () => ({
  assetRenameFacts: vi.fn(async () => ({ tasks: 0, linked: 0, versions: 0 })),
  updateAsset: vi.fn(async () => ({ ok: true })),
  updateVersion: vi.fn(async () => ({ ok: true })),
}))

import AssetPage from '@/app/(frontend)/assets/[id]/page'
import ReadinessPage from '@/app/(frontend)/readiness/page'
import VersionPage from '@/app/(frontend)/versions/[id]/page'
import VersionsPage from '@/app/(frontend)/versions/page'
import { VersionForm } from '@/components/app/EntityForms'
import { HistoryList } from '@/components/app/HistoryList'
import { ReadinessView } from '@/components/app/ReadinessView'
import { ReviewQueuePlayer } from '@/components/app/ReviewQueuePlayer'
import { SpecCard } from '@/components/app/SpecCard'
import { DEFAULT_BUDGETS, type BudgetEvaluation } from '@/model/budgets'
import type { FileSpecs } from '@/model/fileSpecs'
import type { PlaylistView } from '@/model/playlists'
import type { LevelCandidate, LevelReadinessReport } from '@/model/readiness'
import { PrefsProvider } from '@/prefs/PrefsProvider'
import type { ReviewItemData } from '@/components/app/reviewQueueActions'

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
  vi.clearAllMocks()
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))

async function renderWithPrefs(el: React.ReactElement, fileSize: 'iec' | 'si' = 'iec') {
  const prefsProps = {
    initialPrefs: { units: { length: 'm', fileSize } },
    profileId: '1',
  } as React.ComponentProps<typeof PrefsProvider>
  await act(async () => {
    root.render(
      React.createElement(
        MantineProvider,
        { env: 'test' } as React.ComponentProps<typeof MantineProvider>,
        React.createElement(PrefsProvider, { ...prefsProps, key: fileSize }, el),
      ),
    )
  })
  await tick()
}

const byTestId = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.querySelector<T>(`[data-testid="${id}"]`)
const allByTestId = <T extends HTMLElement = HTMLElement>(id: string) =>
  Array.from(document.querySelectorAll<T>(`[data-testid="${id}"]`))

const samplePlaylist: PlaylistView = {
  id: 7,
  projectId: 1,
  name: 'Character Dailies',
  kind: 'dynamic',
  filter: { review: 'pending' },
  versionIds: [10],
  updatedAt: '2026-12-01T10:00:00.000Z',
}

const warnBudget: BudgetEvaluation = {
  status: 'warn',
  naniteExempt: false,
  violations: [
    {
      code: 'vram',
      message: 'estimated VRAM exceeds budget',
      actual: '16 MB',
      limit: '8 MB',
      suggestion: 'Lower texture resolution or enable BC7 compression.',
    },
  ],
}

const sampleItem: ReviewItemData = {
  versionId: 10,
  versionNumber: 2,
  assetId: 5,
  assetName: 'Knight Armor',
  description: 'Updated roughness map',
  reviewStatus: 'pending',
  createTaskDefault: true,
  previewItems: [
    {
      id: 101,
      name: 'armor_albedo.png',
      relPath: 'art/armor_albedo.png',
      status: 'present',
      isCode: false,
      source: { kind: 'image', url: '/files/101/raw' },
      budget: warnBudget,
      previous: null,
    },
  ],
  truncatedCount: 0,
  budgetEvaluation: warnBudget,
  notes: [],
  me: 1,
}

describe('ReviewQueuePlayer a11y, glyphs, EmptyState, and BudgetStrip deduplication', () => {
  it('renders an h1 heading and EmptyState when the queue has no matching versions', async () => {
    await renderWithPrefs(
      React.createElement(ReviewQueuePlayer, {
        playlist: samplePlaylist,
        versionIds: [],
        initialItem: null,
      }),
    )

    const h1 = document.querySelector('h1')
    expect(h1?.textContent).toBe('Character Dailies')
    const empty = byTestId('review-queue-empty')
    expect(empty?.classList.contains('gg-empty')).toBe(true)
    expect(empty?.textContent).toContain('No versions match this review queue yet.')
    expect(empty?.querySelector('a[href="/review"]')?.textContent).toBe('Back to queues')
  })

  it('renders h1 heading, triangle Needs changes glyph, and only one canonical BudgetStrip inside VersionPreview', async () => {
    await renderWithPrefs(
      React.createElement(ReviewQueuePlayer, {
        playlist: samplePlaylist,
        versionIds: [10],
        initialItem: sampleItem,
      }),
    )

    const h1 = document.querySelector('h1')
    expect(h1?.textContent).toBe('Character Dailies')

    const needsChangesBtn = byTestId('review-action-needs-changes')
    expect(needsChangesBtn?.textContent).toContain('▲')
    expect(needsChangesBtn?.textContent).toContain('Needs changes (N)')
    expect(needsChangesBtn?.textContent).not.toContain('!')

    const budgetStrips = allByTestId('budget-strip')
    expect(budgetStrips).toHaveLength(1)
    expect(byTestId('version-preview')?.contains(budgetStrips[0]!)).toBe(true)
    expect(document.body.textContent).not.toContain('Version budgets')
  })
})

describe('HistoryList empty state accessibility', () => {
  it('exposes the visible empty state to assistive technology without aria-hidden', async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ events: [], nextBefore: null }), { status: 200 }),
    ) as typeof fetch

    await renderWithPrefs(
      React.createElement(HistoryList, {
        url: '/runtime/history?limit=50',
        emptyText: 'No recorded changes yet.',
      }),
    )

    const empty = byTestId('history-empty')
    expect(empty?.textContent).toBe('No recorded changes yet.')
    expect(empty?.getAttribute('aria-hidden')).toBeNull()
  })
})

describe('ReadinessView non-color review glyphs and fileSize units preference', () => {
  const levels: LevelCandidate[] = [
    { id: 1, sourceId: '1', name: 'main.tscn', relPath: 'levels/main.tscn', ext: '.tscn', engine: 'godot', label: 'Godot scene' },
  ]
  const okBudget: BudgetEvaluation = { status: 'within', naniteExempt: false, violations: [] }
  const report: LevelReadinessReport = {
    level: levels[0]!,
    totalDependencies: 4,
    approved: 1,
    pending: 1,
    needsChanges: 1,
    untracked: 1,
    staleCount: 1,
    missingCount: 0,
    approvalPct: 25,
    unapprovedVersionIds: [22, 23],
    ofpaActorCount: 0,
    excludedCodeCount: 0,
    redirectorCount: 0,
    truncated: false,
    missingPaths: [],
    warnings: [],
    perfRollup: {
      totalTriangles: 1200,
      totalEstimatedVramBytes: 2048,
      totalSizeBytes: 1_500_000,
      meshCount: 1,
      textureCount: 1,
      audioCount: 1,
      sceneCount: 1,
      otherCount: 0,
      budgetWarningFiles: 0,
      budgetViolationCount: 0,
    },
    dependencies: [
      {
        fileId: 11,
        name: 'hero.png',
        relPath: 'tex/hero.png',
        ext: '.png',
        category: 'texture',
        depth: 1,
        reviewStatus: 'approved',
        versionId: 21,
        stale: false,
        specs: { category: 'texture', sourceScope: 'direct', width: 64, height: 64, estimatedVramBytes: 2048 },
        budget: okBudget,
      },
      {
        fileId: 12,
        name: 'boss.glb',
        relPath: 'mesh/boss.glb',
        ext: '.glb',
        category: 'mesh',
        depth: 1,
        reviewStatus: 'pending',
        versionId: 22,
        stale: false,
        specs: { category: 'mesh', sourceScope: 'direct', triangles: 1200 },
        budget: okBudget,
      },
      {
        fileId: 13,
        name: 'sword.png',
        relPath: 'tex/sword.png',
        ext: '.png',
        category: 'texture',
        depth: 1,
        reviewStatus: 'needs-changes',
        versionId: 23,
        stale: true,
        staleReason: 'Changed after export',
        specs: { category: 'texture', sourceScope: 'direct', sizeBytes: 1500 },
        budget: okBudget,
      },
      {
        fileId: 14,
        name: 'sfx.wav',
        relPath: 'audio/sfx.wav',
        ext: '.wav',
        category: 'audio',
        depth: 2,
        reviewStatus: 'untracked',
        stale: false,
        specs: { category: 'audio', sourceScope: 'direct', sizeBytes: 1500 },
        budget: okBudget,
      },
    ],
  }

  it('renders explicit non-color review glyphs and respects IEC vs SI fileSize preference', async () => {
    await renderWithPrefs(React.createElement(ReadinessView, { levels, report }), 'iec')

    expect(byTestId('readiness-review-11')?.textContent).toContain('✓')
    expect(byTestId('readiness-review-11')?.textContent).toContain('Approved')
    expect(byTestId('readiness-review-12')?.textContent).toContain('○')
    expect(byTestId('readiness-review-12')?.textContent).toContain('Pending')
    expect(byTestId('readiness-review-13')?.textContent).toContain('▲')
    expect(byTestId('readiness-review-13')?.textContent).toContain('Needs changes')
    expect(byTestId('readiness-review-14')?.textContent).toContain('—')
    expect(byTestId('readiness-review-14')?.textContent).toContain('Untracked')

    expect(byTestId('readiness-total-vram')?.textContent).toBe('2.0 KiB')
    expect(byTestId('readiness-total-size')?.textContent).toBe('1.4 MiB')
    expect(byTestId('readiness-row-11')?.textContent).toContain('2.0 KiB VRAM')
    expect(byTestId('readiness-row-14')?.textContent).toContain('1.5 KiB')

    await renderWithPrefs(React.createElement(ReadinessView, { levels, report }), 'si')
    expect(byTestId('readiness-total-vram')?.textContent).toBe('2.0 kB')
    expect(byTestId('readiness-total-size')?.textContent).toBe('1.5 MB')
    expect(byTestId('readiness-row-11')?.textContent).toContain('2.0 kB VRAM')
    expect(byTestId('readiness-row-14')?.textContent).toContain('1.5 kB')
  })
})

describe('SpecCard fileSize preference routing', () => {
  const textureSpecs: FileSpecs = {
    category: 'texture',
    sourceScope: 'direct',
    width: 1024,
    height: 1024,
    estimatedVramBytes: 1_500_000,
  }

  it('formats estimated VRAM with IEC binary units or SI decimal units according to prefs.units.fileSize', async () => {
    await renderWithPrefs(React.createElement(SpecCard, { specs: textureSpecs }), 'iec')
    expect(byTestId('spec-card')?.textContent).toContain('1.4 MiB')

    await renderWithPrefs(React.createElement(SpecCard, { specs: textureSpecs }), 'si')
    expect(byTestId('spec-card')?.textContent).toContain('1.5 MB')
  })
})

describe('EntityForms VersionForm description input', () => {
  it('binds value and data-testid cleanly on VersionForm description field', async () => {
    await renderWithPrefs(
      React.createElement(VersionForm, {
        id: 42,
        description: 'LOD pass 2',
        customFields: {},
        defs: [],
      }),
    )

    const input = byTestId<HTMLInputElement>('version-edit-description')
    expect(input?.value).toBe('LOD pass 2')
  })
})

describe('VersionsPage filtered vs truly empty states', () => {
  it('shows No matching versions and Clear filters when filters yield zero matches', async () => {
    mocks.getAppPayload.mockResolvedValue({
      find: vi.fn(async () => ({ docs: [], totalDocs: 0 })),
    })
    mocks.currentProjectId.mockResolvedValue(1)
    mocks.buildVersionsWhere.mockResolvedValue({ empty: true, where: null })

    const el = await VersionsPage({ searchParams: Promise.resolve({ q: 'missing', review: 'approved' }) })
    await renderWithPrefs(el)

    const filteredEmpty = byTestId('versions-filtered-empty')
    expect(filteredEmpty?.textContent).toContain('No matching versions.')
    const clearBtn = byTestId('versions-clear-filters')
    expect(clearBtn?.textContent).toBe('Clear filters')
    expect(clearBtn?.getAttribute('href')).toBe('/versions')
    expect(byTestId('versions-empty')).toBeNull()
  })

  it('shows the repository empty state without Clear filters when no filters are active', async () => {
    mocks.getAppPayload.mockResolvedValue({
      find: vi.fn(async () => ({ docs: [], totalDocs: 0 })),
    })
    mocks.currentProjectId.mockResolvedValue(1)
    mocks.buildVersionsWhere.mockResolvedValue({ empty: false, where: { id: { greater_than: 0 } } })

    const el = await VersionsPage({ searchParams: Promise.resolve({}) })
    await renderWithPrefs(el)

    const empty = byTestId('versions-empty')
    expect(empty?.textContent).toContain('No versions yet.')
    expect(byTestId('versions-clear-filters')).toBeNull()
    expect(byTestId('versions-filtered-empty')).toBeNull()
  })
})

describe('Detail header icon sizes (32px), VersionPage BudgetStrip deduplication, and ReadinessPage empty state', () => {
  it('renders a 32px header icon on AssetPage', async () => {
    mocks.getAppPayload.mockResolvedValue({
      findByID: vi.fn(async () => ({
        id: 9,
        name: 'Hero Character',
        assetType: 'character',
        status: 'in-progress',
        files: [],
        lastVersionNumber: 0,
        customFields: {},
      })),
      find: vi.fn(async () => ({ docs: [] })),
    })
    mocks.loadNotes.mockResolvedValue({ notes: [], me: { id: 1, name: 'Dev' } })
    mocks.fieldDefsFor.mockResolvedValue([])
    mocks.loadTaskData.mockResolvedValue({ projectId: 1, tasks: [], assets: [], versions: [], defs: [] })

    const el = await AssetPage({ params: Promise.resolve({ id: '9' }) })
    await renderWithPrefs(el)

    const icon = document.querySelector<HTMLImageElement>('img[data-icon="asset"]')
    expect(icon?.getAttribute('width')).toBe('32')
    expect(icon?.getAttribute('height')).toBe('32')
  })

  it('renders a 32px header icon and only the single canonical BudgetStrip on VersionPage', async () => {
    const fileDoc = {
      id: 101,
      name: 'hero_albedo.png',
      relPath: 'art/hero_albedo.png',
      ext: '.png',
      assetType: 'image',
      class: 'asset',
      status: 'present',
      size: 2048,
    }
    mocks.getAppPayload.mockResolvedValue({
      findByID: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'versions') {
          return {
            id: 10,
            number: 2,
            asset: { id: 5, name: 'Hero' },
            description: 'Tweaked contrast',
            reviewStatus: 'pending',
            files: [101],
            customFields: {},
          }
        }
        return { id: 1, name: 'Demo' }
      }),
      find: vi.fn(async ({ collection }: { collection: string }) => {
        if (collection === 'files') return { docs: [fileDoc] }
        if (collection === 'file-metadata') {
          return {
            docs: [
              {
                fileRecordId: '101',
                analyzer: 'image',
                data: { width: 4096, height: 4096, format: 'png' },
                error: null,
              },
            ],
          }
        }
        return { docs: [] }
      }),
      count: vi.fn(async () => ({ totalDocs: 0 })),
    })
    mocks.loadNotes.mockResolvedValue({ notes: [], me: { id: 1, name: 'Dev' } })
    mocks.fieldDefsFor.mockResolvedValue([])
    mocks.loadTaskData.mockResolvedValue({ projectId: 1, tasks: [], assets: [], versions: [], defs: [] })
    mocks.reviewHistory.mockResolvedValue([])
    mocks.publishHistory.mockResolvedValue([])
    mocks.getPublishState.mockResolvedValue(new Map())
    mocks.getFilePreviews.mockResolvedValue(new Map([[101, { kind: 'image', url: '/files/101/raw' }]]))
    mocks.getActiveBudgets.mockResolvedValue({
      active: {
        ...DEFAULT_BUDGETS,
        texture: { ...DEFAULT_BUDGETS.texture, maxWidth: 2048, maxHeight: 2048, maxVramBytes: 1024 * 1024 },
      },
    })
    mocks.taskSettings.mockReturnValue({ reviewToTask: true })

    const el = await VersionPage({ params: Promise.resolve({ id: '10' }) })
    await renderWithPrefs(el)

    const icon = document.querySelector<HTMLImageElement>('img[data-icon="version"]')
    expect(icon?.getAttribute('width')).toBe('32')
    expect(icon?.getAttribute('height')).toBe('32')

    const strips = allByTestId('budget-strip')
    expect(strips).toHaveLength(1)
    expect(byTestId('version-preview')?.contains(strips[0]!)).toBe(true)
    expect(document.body.textContent).not.toContain('Version budgets')
    expect(document.body.textContent).not.toContain('Publish budgets')
  })

  it('renders EmptyState on ReadinessPage when no scenes or levels are indexed', async () => {
    mocks.currentProject.mockResolvedValue({ id: 1, name: 'Demo' })
    mocks.getAppPayload.mockResolvedValue({})
    mocks.projectHasFolders.mockResolvedValue(true)
    mocks.listProjectLevels.mockResolvedValue([])

    const el = await ReadinessPage({ searchParams: Promise.resolve({}) })
    await renderWithPrefs(el)

    const empty = byTestId('readiness-empty')
    expect(empty?.classList.contains('gg-empty')).toBe(true)
    expect(empty?.textContent).toContain('No scenes or levels')
  })
})
