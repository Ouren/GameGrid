// @vitest-environment jsdom
/**
 * Wave 2A: Poster-First /files Split Inspector & Quick-Look (`Q` shortcut)
 * - DB-only GET /files/[id]/inspector route + hard code-file refusal + zero getFilePagePreview calls
 * - `Q` shortcut toggle vs `Space` row-selection preservation + zero prefs writes on stepping
 * - 180 ms selection debounce + AbortController + monotonic reqSeq stale-response drop + debounced useFocusFile
 * - Unmount-on-close + zero useModalPause(true) on docked inspector + single-write optimistic rollback on busy/error
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { DatabaseBusyError, DatabaseClosingError } from '@/lib/singleWriter'

// ---- Hoisted mocks shared across route + component tests ----
const mocks = vi.hoisted(() => ({
  getAppPayload: vi.fn(),
  getFilePagePreview: vi.fn(),
  getFilePageWithLinks: vi.fn(),
  browserQuery: vi.fn(),
  browserTree: vi.fn(),
  browserInvalidate: vi.fn(async () => {}),
  changeReview: vi.fn(),
  prefsSet: vi.fn(),
  modalPauseCalls: [] as boolean[],
  focusFileCalls: [] as (number | null)[],
  navQuery: '',
  navParams: new URLSearchParams(''),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: () => {},
    push: () => {},
    replace: (url: string) => {
      const idx = url.indexOf('?')
      mocks.navQuery = idx >= 0 ? url.slice(idx + 1) : ''
      mocks.navParams = new URLSearchParams(mocks.navQuery)
    },
  }),
  usePathname: () => '/files',
  useSearchParams: () => mocks.navParams,
}))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/lib/getAppPayload', () => ({ getAppPayload: (...a: unknown[]) => mocks.getAppPayload(...a) }))
vi.mock('@/preview/filePage', () => ({
  getFilePagePreview: (...a: unknown[]) => mocks.getFilePagePreview(...a),
  getFilePageWithLinks: (...a: unknown[]) => mocks.getFilePageWithLinks(...a),
}))
vi.mock('@/prefs/PrefsProvider', async () => {
  const { DEFAULT_PREFS } = await import('@/prefs/schema')
  return {
    usePrefs: () => ({
      prefs: DEFAULT_PREFS,
      set: (...a: unknown[]) => mocks.prefsSet(...a),
      setColumns: () => {},
    }),
  }
})
vi.mock('@/components/app/browserActions', () => ({
  browserQuery: (...a: unknown[]) => mocks.browserQuery(...a),
  browserTree: (...a: unknown[]) => mocks.browserTree(...a),
  browserInvalidate: () => mocks.browserInvalidate(),
}))
vi.mock('@/components/app/useRuntimeEvents', () => ({ useRuntimeEvents: () => {} }))
vi.mock('@/components/app/reviewActions', () => ({
  changeReview: (...a: unknown[]) => mocks.changeReview(...a),
}))
vi.mock('@/components/app/tagActions', () => ({
  addTag: vi.fn(async () => {}),
  hideTag: vi.fn(async () => {}),
  resetTag: vi.fn(async () => {}),
}))
vi.mock('@/components/app/runtimeActivity', () => ({
  useVisibleFiles: () => {},
  FocusReporter: () => null,
  useModalPause: (open: boolean) => {
    mocks.modalPauseCalls.push(open)
  },
  useFocusFile: (fileId: number | null) => {
    React.useEffect(() => {
      if (fileId === null) return
      mocks.focusFileCalls.push(fileId)
      return () => {
        mocks.focusFileCalls.push(null)
      }
    }, [fileId])
  },
}))

import { GET as getInspector } from '@/app/(frontend)/files/[id]/inspector/route'
import { FileBrowser } from '@/components/app/FileBrowser'
import {
  FileBrowserInspector,
  FOCUS_DEBOUNCE_MS,
  INSPECTOR_DEBOUNCE_MS,
  type FileInspectorData,
} from '@/components/app/FileBrowserInspector'

const makeInspectorPayload = (overrides: Partial<FileInspectorData> = {}): FileInspectorData => ({
  id: 10,
  sourceId: '1',
  name: 'hero_albedo.png',
  relPath: 'textures/hero_albedo.png',
  ext: 'png',
  assetType: 'texture',
  class: 'asset',
  status: 'present',
  size: 204800,
  mtimeMs: 1700000000000,
  isCode: false,
  thumbnailUrl: '/files/10/thumbnail',
  subtype: null,
  kindHint: null,
  engineHint: null,
  tags: [{ name: 'character', source: 'derived', overridden: false }],
  hiddenTags: ['auto-noise'],
  latestVersion: {
    id: 77,
    number: 2,
    label: 'Hero v2',
    reviewStatus: 'pending',
    assetId: 5,
    assetName: 'Hero',
  },
  specs: {
    category: 'texture',
    sourceScope: 'direct',
    width: 1024,
    height: 1024,
    sizeBytes: 204800,
  },
  budgetEval: {
    status: 'within',
    naniteExempt: false,
    violations: [],
  },
  facts: [],
  gamemakerView: null,
  ...overrides,
})

const makeRows = () => [
  {
    id: 10,
    sourceId: '1',
    name: 'hero_albedo.png',
    relPath: 'textures/hero_albedo.png',
    ext: 'png',
    assetType: 'texture',
    class: 'asset',
    status: 'present',
    size: 204800,
    mtimeMs: 1700000000000,
    tags: [],
  },
  {
    id: 11,
    sourceId: '1',
    name: 'prop_crate.glb',
    relPath: 'models/prop_crate.glb',
    ext: 'glb',
    assetType: 'mesh',
    class: 'asset',
    status: 'present',
    size: 512000,
    mtimeMs: 1700000001000,
    tags: [],
  },
  {
    id: 12,
    sourceId: '1',
    name: 'level01.tscn',
    relPath: 'scenes/level01.tscn',
    ext: 'tscn',
    assetType: 'scene',
    class: 'asset',
    status: 'present',
    size: 4096,
    mtimeMs: 1700000002000,
    tags: [],
  },
]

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
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.getAppPayload.mockReset()
  mocks.getFilePagePreview.mockReset()
  mocks.getFilePageWithLinks.mockReset()
  mocks.browserQuery.mockReset()
  mocks.browserTree.mockReset()
  mocks.browserInvalidate.mockReset()
  mocks.browserInvalidate.mockResolvedValue(undefined)
  mocks.changeReview.mockReset()
  mocks.prefsSet.mockReset()
  mocks.modalPauseCalls.length = 0
  mocks.focusFileCalls.length = 0
  mocks.navQuery = ''
  mocks.navParams = new URLSearchParams('')

  const rows = makeRows()
  mocks.browserQuery.mockResolvedValue({
    total: rows.length,
    engineHidden: 0,
    offset: 0,
    rows,
    facets: { types: ['mesh', 'scene', 'texture'], statuses: ['present'] },
  })
  mocks.browserTree.mockResolvedValue({
    sources: [{ id: '1', name: 'Art', count: rows.length }],
    dirs: [],
    gameMaker: false,
  })

  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const render = (node: React.ReactElement) =>
  act(async () => {
    root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node))
  })
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
const flushMicrotasks = () => act(async () => void (await Promise.resolve()))

// =============================================================================
// 1. DB-only GET /files/[id]/inspector route + code-file refusal
// =============================================================================
describe('GET /files/[id]/inspector (DB-only route)', () => {
  function makeFakePayload(fixtures: {
    files: Record<number, Record<string, unknown>>
    metadata?: Record<string, Record<string, unknown>[]>
    versions?: Record<number, Record<string, unknown>[]>
    assets?: Record<number, Record<string, unknown>>
    tags?: Record<number, { id: number; name: string }>
    tagAssignments?: { targetKey: string; tag: number; analyzer: string }[]
    tagOverrides?: { targetKey: string; tag: number; action: 'add' | 'remove' }[]
    folderSources?: Record<number, Record<string, unknown>>
    projects?: Record<number, Record<string, unknown>>
    throwOnFindByID?: Error
  }) {
    const tags = fixtures.tags ?? {}
    return {
      findByID: vi.fn(async ({ collection, id }: { collection: string; id: number | string }) => {
        if (fixtures.throwOnFindByID) throw fixtures.throwOnFindByID
        const numId = Number(id)
        if (collection === 'files') return fixtures.files[numId] ?? null
        if (collection === 'assets') return fixtures.assets?.[numId] ?? null
        if (collection === 'folder-sources') return fixtures.folderSources?.[numId] ?? null
        if (collection === 'projects') return fixtures.projects?.[numId] ?? null
        return null
      }),
      find: vi.fn(async ({ collection, where }: { collection: string; where?: Record<string, unknown> }) => {
        if (collection === 'versions') {
          const filesIn = (where as { files?: { in?: number[] } } | undefined)?.files?.in ?? []
          const fileId = Number(filesIn[0])
          return { docs: fixtures.versions?.[fileId] ?? [] }
        }
        if (collection === 'file-metadata') {
          const fileId = String((where as { fileRecordId?: { equals?: string } } | undefined)?.fileRecordId?.equals ?? '')
          return { docs: fixtures.metadata?.[fileId] ?? [] }
        }
        if (collection === 'tags') {
          const ids = ((where as { id?: { in?: (string | number)[] } } | undefined)?.id?.in ?? []).map(Number)
          return { docs: ids.map((tid) => tags[tid]).filter(Boolean) }
        }
        if (collection === 'tag-assignments') {
          const keys = (where as { targetKey?: { in?: string[] } } | undefined)?.targetKey?.in ?? []
          const docs = (fixtures.tagAssignments ?? [])
            .filter((a) => keys.includes(a.targetKey))
            .map((a) => ({ ...a, tag: tags[a.tag] ?? a.tag }))
          return { docs }
        }
        if (collection === 'tag-overrides') {
          const and = (where as { and?: Record<string, unknown>[] } | undefined)?.and
          if (and) {
            const targetKey = (and[0] as { targetKey?: { equals?: string } }).targetKey?.equals
            const action = (and[1] as { action?: { equals?: string } }).action?.equals
            const docs = (fixtures.tagOverrides ?? [])
              .filter((o) => o.targetKey === targetKey && o.action === action)
              .map((o) => ({ ...o, tag: tags[o.tag] ?? o.tag }))
            return { docs }
          }
          const keys = (where as { targetKey?: { in?: string[] } } | undefined)?.targetKey?.in ?? []
          const docs = (fixtures.tagOverrides ?? [])
            .filter((o) => keys.includes(o.targetKey))
            .map((o) => ({ ...o, tag: tags[o.tag] ?? o.tag }))
          return { docs }
        }
        if (collection === 'folder-sources') {
          // Return empty sources list so getActiveBudgets stays purely DB-only without mounting disk paths.
          return { docs: [] }
        }
        if (collection === 'projects') {
          return { docs: Object.values(fixtures.projects ?? {}) }
        }
        return { docs: [] }
      }),
    }
  }

  it('never imports fs, FileAccess, sharedFileAccess, or disk-reading preview loaders', () => {
    const src = readFileSync(join(process.cwd(), 'src/app/(frontend)/files/[id]/inspector/route.ts'), 'utf8')
    expect(src).not.toMatch(/from\s+['"](?:node:)?fs/)
    expect(src).not.toContain('getFilePagePreview')
    expect(src).not.toContain('getFilePageWithLinks')
    expect(src).not.toContain('godotSceneSource')
    expect(src).not.toContain('quakeMapSource')
    expect(src).not.toContain('FileAccess')
    expect(src).not.toContain('sharedFileAccess')
  })

  it('returns 400 with Cache-Control: no-store for invalid ids and 404 for missing files', async () => {
    const payload = makeFakePayload({ files: {} })
    mocks.getAppPayload.mockResolvedValue(payload)

    for (const bad of ['abc', '-1', '0', '1.5', '']) {
      const res = await getInspector(new Request(`http://localhost/files/${bad}/inspector`), {
        params: Promise.resolve({ id: bad }),
      })
      expect(res.status, bad).toBe(400)
      expect(res.headers.get('cache-control')).toBe('no-store')
    }

    const missing = await getInspector(new Request('http://localhost/files/999999/inspector'), {
      params: Promise.resolve({ id: '999999' }),
    })
    expect(missing.status).toBe(404)
    expect(missing.headers.get('cache-control')).toBe('no-store')
    expect(mocks.getFilePagePreview).not.toHaveBeenCalled()
    expect(mocks.getFilePageWithLinks).not.toHaveBeenCalled()
  })

  it('returns DB-only file facts, thumbnailUrl, tags, hiddenTags, latestVersion, specs, budgetEval, and engine facts', async () => {
    const payload = makeFakePayload({
      files: {
        10: {
          id: 10,
          sourceId: '3',
          name: 'hero_albedo.png',
          relPath: 'textures/hero_albedo.png',
          ext: 'png',
          assetType: 'texture',
          class: 'asset',
          status: 'present',
          size: 409600,
          mtimeMs: 1700000000000,
        },
        12: {
          id: 12,
          sourceId: '3',
          name: 'level01.tscn',
          relPath: 'scenes/level01.tscn',
          ext: 'tscn',
          assetType: 'scene',
          class: 'asset',
          status: 'present',
          size: 2048,
          mtimeMs: 1700000005000,
        },
      },
      folderSources: {
        3: { id: 3, name: 'Art', project: 9 },
      },
      projects: {
        9: {
          id: 9,
          name: 'Demo',
          settings: { budgets: { texture: { maxWidth: 2048, maxHeight: 2048 } } },
        },
      },
      assets: {
        5: { id: 5, name: 'Hero' },
      },
      versions: {
        10: [{ id: 77, number: 2, asset: 5, reviewStatus: 'needs-changes', files: [10] }],
      },
      tags: {
        1: { id: 1, name: 'character' },
        2: { id: 2, name: 'auto-hidden' },
        3: { id: 3, name: 'hero-manual' },
      },
      tagAssignments: [
        { targetKey: 'files:10', tag: 1, analyzer: 'path' },
        { targetKey: 'files:10', tag: 2, analyzer: 'path' },
      ],
      tagOverrides: [
        { targetKey: 'files:10', tag: 2, action: 'remove' },
        { targetKey: 'files:10', tag: 3, action: 'add' },
      ],
      metadata: {
        '10': [
          { id: 1, fileRecordId: '10', analyzer: 'image', data: { width: 4096, height: 2048, hasAlpha: true } },
        ],
        '12': [
          {
            id: 2,
            fileRecordId: '12',
            analyzer: 'godot',
            data: {
              kind: 'scene',
              format: 3,
              rootName: 'Level01',
              rootType: 'Node3D',
              nodeCount: 14,
              nodeTypes: { MeshInstance3D: 6, Node3D: 8 },
            },
          },
        ],
      },
    })
    mocks.getAppPayload.mockResolvedValue(payload)

    const res = await getInspector(new Request('http://localhost/files/10/inspector'), {
      params: Promise.resolve({ id: '10' }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')

    const body = (await res.json()) as FileInspectorData
    expect(body.id).toBe(10)
    expect(body.name).toBe('hero_albedo.png')
    expect(body.isCode).toBe(false)
    expect(body.thumbnailUrl).toBe('/files/10/thumbnail')
    expect(body.tags.map((t) => t.name)).toEqual(['character', 'hero-manual'])
    expect(body.hiddenTags).toEqual(['auto-hidden'])
    expect(body.latestVersion).toEqual({
      id: 77,
      number: 2,
      label: 'Hero v2',
      reviewStatus: 'needs-changes',
      assetId: 5,
      assetName: 'Hero',
    })
    expect(body.specs.width).toBe(4096)
    expect(body.specs.height).toBe(2048)
    // Exceeds project maxWidth (2048) -> soft-warn budgetEval.
    expect(body.budgetEval?.status).toBe('warn')

    const godotRes = await getInspector(new Request('http://localhost/files/12/inspector'), {
      params: Promise.resolve({ id: '12' }),
    })
    expect(godotRes.status).toBe(200)
    const godotBody = (await godotRes.json()) as FileInspectorData
    const godotCard = godotBody.facts.find((f) => f.testId === 'godot-facts')
    expect(godotCard?.title).toBe('Godot scene')
    expect(godotCard?.rows.some((r) => r.label === 'Root node type' && r.value === 'Node3D')).toBe(true)
    expect(godotBody.engineHint).toBe('godot')

    expect(mocks.getFilePagePreview).not.toHaveBeenCalled()
    expect(mocks.getFilePageWithLinks).not.toHaveBeenCalled()
  })

  it('hard-refuses thumbnails, budgets, and engine facts for code files (isCode: true)', async () => {
    const payload = makeFakePayload({
      files: {
        50: {
          id: 50,
          sourceId: '3',
          name: 'player.cs',
          relPath: 'scripts/player.cs',
          ext: 'cs',
          assetType: 'script',
          class: 'code',
          status: 'present',
          size: 1200,
          mtimeMs: 1700000000000,
        },
      },
    })
    mocks.getAppPayload.mockResolvedValue(payload)

    const res = await getInspector(new Request('http://localhost/files/50/inspector'), {
      params: Promise.resolve({ id: '50' }),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')

    const body = (await res.json()) as FileInspectorData
    expect(body.isCode).toBe(true)
    expect(body.thumbnailUrl).toBeNull()
    expect(body.budgetEval).toBeNull()
    expect(body.facts).toEqual([])
    expect(body.gamemakerView).toBeNull()
    expect(body.engineHint).toBeNull()
    expect(mocks.getFilePagePreview).not.toHaveBeenCalled()
    expect(mocks.getFilePageWithLinks).not.toHaveBeenCalled()
  })

  it('returns 503 with Cache-Control: no-store when SQLite is busy or closing', async () => {
    mocks.getAppPayload.mockRejectedValueOnce(new DatabaseBusyError(30_000))
    const busy = await getInspector(new Request('http://localhost/files/10/inspector'), {
      params: Promise.resolve({ id: '10' }),
    })
    expect(busy.status).toBe(503)
    expect(busy.headers.get('cache-control')).toBe('no-store')

    mocks.getAppPayload.mockRejectedValueOnce(new DatabaseClosingError())
    const closing = await getInspector(new Request('http://localhost/files/10/inspector'), {
      params: Promise.resolve({ id: '10' }),
    })
    expect(closing.status).toBe(503)
    expect(closing.headers.get('cache-control')).toBe('no-store')
  })
})

// =============================================================================
// 2. Q shortcut toggle vs Space row-selection preservation + unmount-on-close
// =============================================================================
describe('FileBrowser Q shortcut, Space selection, and unmount-on-close', () => {
  it('toggles inspector with Q / button, keeps Space bound to row selection, unmounts on close, and never pauses background indexing or writes prefs', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(makeInspectorPayload()), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    await render(React.createElement(FileBrowser))
    await flushMicrotasks()
    await flushMicrotasks()

    // Core FileBrowser testids remain intact.
    expect(byId('files-table')).not.toBeNull()
    expect(byId('files-count')).not.toBeNull()
    expect(byId('files-engine')).not.toBeNull()
    expect(byId('files-group-sprites')).not.toBeNull()
    expect(byId('files-show-engine')).not.toBeNull()
    expect(byId('files-inspector-toggle')).not.toBeNull()
    expect(byId('files-inspector')).toBeNull()

    // Press Space on files-table: toggles row selection, must NOT open inspector.
    const table = byId('files-table')!
    await act(async () => {
      table.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    expect(byId('files-inspector')).toBeNull()
    const firstCheck = host.querySelector<HTMLInputElement>('[data-testid="file-select"]')
    if (firstCheck) {
      expect(firstCheck.checked).toBe(true)
    }

    // Pressing Q inside search input must NOT toggle the inspector.
    const searchInput = byId<HTMLInputElement>('files-filter-q')!
    await act(async () => {
      searchInput.focus()
      searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true, cancelable: true }))
    })
    expect(byId('files-inspector')).toBeNull()

    // Pressing Ctrl+Q must NOT toggle the inspector.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(byId('files-inspector')).toBeNull()

    // Pressing q opens the inspector.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true, cancelable: true }))
    })
    expect(byId('files-inspector')).not.toBeNull()
    expect(byId('files-inspector-toggle')!.getAttribute('aria-pressed')).toBe('true')

    // Space still toggles row selection while inspector is open and does NOT close inspector.
    await act(async () => {
      table.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
    })
    expect(byId('files-inspector')).not.toBeNull()
    if (firstCheck) {
      expect(firstCheck.checked).toBe(false)
    }

    // Step active row with ArrowDown -> zero prefs writes.
    await act(async () => {
      table.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(mocks.prefsSet).not.toHaveBeenCalled()

    // Docked inspector must NEVER call useModalPause(true).
    expect(mocks.modalPauseCalls.filter(Boolean)).toEqual([])

    // Uppercase Q closes AND explicitly unmounts the inspector from the entire document.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Q', bubbles: true, cancelable: true }))
    })
    expect(byId('files-inspector')).toBeNull()
    expect(document.querySelector('[data-testid="files-inspector"]')).toBeNull()
    expect(byId('files-inspector-toggle')!.getAttribute('aria-pressed')).toBe('false')

    // Clicking files-inspector-toggle opens and inspector-close unmounts it cleanly.
    await act(async () => {
      byId('files-inspector-toggle')!.click()
    })
    expect(byId('files-inspector')).not.toBeNull()
    await act(async () => {
      byId('inspector-close')!.click()
    })
    expect(byId('files-inspector')).toBeNull()
    expect(mocks.prefsSet).not.toHaveBeenCalled()
    expect(mocks.modalPauseCalls.filter(Boolean)).toEqual([])
  })
})

// =============================================================================
// 3. 180 ms debounce + AbortController + stale-response drop + debounced useFocusFile
// =============================================================================
describe('FileBrowserInspector debounce, AbortController, stale-response drop, and focus debouncing', () => {
  it('debounces rapid stepping by 180 ms and debounces useFocusFile by 250-300 ms, resetting on unmount', async () => {
    vi.useFakeTimers()
    const fetchedUrls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetchedUrls.push(String(url))
        const id = Number(String(url).match(/\/files\/(\d+)\/inspector/)?.[1] ?? 10)
        return new Response(JSON.stringify(makeInspectorPayload({ id, name: `file_${id}.png` })), { status: 200 })
      }),
    )

    const onClose = vi.fn()
    await render(React.createElement(FileBrowserInspector, { fileId: 10, onClose }))
    await act(async () => {
      vi.advanceTimersByTime(60)
    })
    await render(React.createElement(FileBrowserInspector, { fileId: 11, onClose }))
    await act(async () => {
      vi.advanceTimersByTime(60)
    })
    await render(React.createElement(FileBrowserInspector, { fileId: 12, onClose }))

    // Still inside the 180 ms debounce window after landing on 12 -> zero fetches, zero focus posts.
    await act(async () => {
      vi.advanceTimersByTime(INSPECTOR_DEBOUNCE_MS - 20)
    })
    expect(fetchedUrls).toEqual([])
    expect(mocks.focusFileCalls).toEqual([])

    // Advance past 180 ms -> ONLY file 12 is fetched.
    await act(async () => {
      vi.advanceTimersByTime(30)
    })
    await flushMicrotasks()
    expect(fetchedUrls).toEqual(['/files/12/inspector'])
    expect(byId('inspector-title')?.textContent).toBe('file_12.png')
    // Focus debounce (275 ms) has not fired yet.
    expect(mocks.focusFileCalls).toEqual([])

    // Advance past FOCUS_DEBOUNCE_MS -> useFocusFile fires once with 12.
    await act(async () => {
      vi.advanceTimersByTime(FOCUS_DEBOUNCE_MS - INSPECTOR_DEBOUNCE_MS + 20)
    })
    expect(mocks.focusFileCalls).toEqual([12])

    // Unmounting immediately clears focus to null.
    await act(async () => {
      root.unmount()
    })
    expect(mocks.focusFileCalls).toEqual([12, null])
  })

  it('aborts in-flight fetch on step and drops out-of-order stale responses', async () => {
    vi.useFakeTimers()
    const pending = new Map<
      number,
      { signal: AbortSignal | undefined; resolve: (res: Response) => void }
    >()

    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, init?: RequestInit) => {
        const id = Number(String(url).match(/\/files\/(\d+)\/inspector/)?.[1] ?? 10)
        return new Promise<Response>((resolve) => {
          pending.set(id, { signal: init?.signal ?? undefined, resolve })
        })
      }),
    )

    const onClose = vi.fn()
    await render(React.createElement(FileBrowserInspector, { fileId: 10, onClose }))
    await act(async () => {
      vi.advanceTimersByTime(INSPECTOR_DEBOUNCE_MS + 10)
    })
    expect(pending.has(10)).toBe(true)
    expect(pending.get(10)!.signal?.aborted).toBe(false)

    // Step to file 11 while file 10's fetch is still in-flight.
    await render(React.createElement(FileBrowserInspector, { fileId: 11, onClose }))
    expect(pending.get(10)!.signal?.aborted).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(INSPECTOR_DEBOUNCE_MS + 10)
    })
    expect(pending.has(11)).toBe(true)

    // Resolve file 11 first.
    await act(async () => {
      pending.get(11)!.resolve(new Response(JSON.stringify(makeInspectorPayload({ id: 11, name: 'fresh_11.glb' })), { status: 200 }))
    })
    await flushMicrotasks()
    expect(byId('inspector-title')?.textContent).toBe('fresh_11.glb')

    // Now resolve the stale file 10 response out of order -> MUST be ignored!
    await act(async () => {
      pending.get(10)!.resolve(new Response(JSON.stringify(makeInspectorPayload({ id: 10, name: 'stale_10.png' })), { status: 200 }))
    })
    await flushMicrotasks()
    expect(byId('inspector-title')?.textContent).toBe('fresh_11.glb')
  })
})

// =============================================================================
// 4. Poster-first rendering + single-write optimistic rollback on busy/error
// =============================================================================
describe('FileBrowserInspector poster-first rendering and review write safety', () => {
  it('renders cached thumbnail img without video/canvas, shows full preview link, and refuses img for code files', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/files/50/')) {
          return new Response(
            JSON.stringify(
              makeInspectorPayload({
                id: 50,
                name: 'player.cs',
                relPath: 'scripts/player.cs',
                ext: 'cs',
                assetType: 'script',
                class: 'code',
                isCode: true,
                thumbnailUrl: null,
                latestVersion: null,
                budgetEval: null,
              }),
            ),
            { status: 200 },
          )
        }
        return new Response(JSON.stringify(makeInspectorPayload()), { status: 200 })
      }),
    )

    const onClose = vi.fn()
    await render(React.createElement(FileBrowserInspector, { fileId: 10, onClose }))
    await act(async () => {
      vi.advanceTimersByTime(INSPECTOR_DEBOUNCE_MS + 10)
    })
    await flushMicrotasks()

    const img = host.querySelector<HTMLImageElement>('[data-testid="inspector-poster"] img')
    expect(img).not.toBeNull()
    expect(img!.getAttribute('src')).toBe('/files/10/thumbnail')
    expect(host.querySelector('video')).toBeNull()
    expect(host.querySelector('audio')).toBeNull()
    expect(host.querySelector('canvas')).toBeNull()
    expect(byId<HTMLAnchorElement>('inspector-open-full')?.getAttribute('href')).toBe('/files/10')
    expect(mocks.modalPauseCalls).toEqual([])

    // Switch to code file -> hard code-file refusal (no img rendered).
    await render(React.createElement(FileBrowserInspector, { fileId: 50, onClose }))
    await act(async () => {
      vi.advanceTimersByTime(INSPECTOR_DEBOUNCE_MS + 10)
    })
    await flushMicrotasks()

    expect(byId('inspector-poster')).toBeNull()
    expect(byId('inspector-poster-code')).not.toBeNull()
    expect(host.querySelector('img:not([data-testid="type-icon"])')).toBeNull()
    expect(host.querySelector('img[src*="/thumbnail"]')).toBeNull()
  })

  it('enforces one in-flight review write per file and rolls back optimistic UI cleanly on DatabaseBusyError / 503', async () => {
    vi.useFakeTimers()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(makeInspectorPayload()), { status: 200 })),
    )

    let rejectFirst!: (err: Error) => void
    mocks.changeReview.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          rejectFirst = reject
        }),
    )

    const onMutated = vi.fn()
    await render(React.createElement(FileBrowserInspector, { fileId: 10, onClose: vi.fn(), onMutated }))
    await act(async () => {
      vi.advanceTimersByTime(INSPECTOR_DEBOUNCE_MS + 10)
    })
    await flushMicrotasks()

    expect(byId('inspector-review-badge')?.getAttribute('data-status')).toBe('pending')

    // Click Approved -> optimistic UI updates immediately to approved and locks in-flight write.
    await act(async () => {
      byId<HTMLButtonElement>('inspector-review-approved')!.click()
    })
    expect(byId('inspector-review-badge')?.getAttribute('data-status')).toBe('approved')
    expect(byId<HTMLButtonElement>('inspector-review-needs-changes')!.disabled).toBe(true)

    // Attempt a second concurrent write for the same file -> ignored!
    await act(async () => {
      byId<HTMLButtonElement>('inspector-review-needs-changes')!.click()
    })
    expect(mocks.changeReview).toHaveBeenCalledTimes(1)
    expect(mocks.changeReview).toHaveBeenCalledWith(77, 'approved', '', false)

    // Simulate DatabaseBusyError -> optimistic UI rolls back cleanly to pending and displays alert.
    await act(async () => {
      rejectFirst(new DatabaseBusyError(30_000))
    })
    await flushMicrotasks()

    expect(byId('inspector-review-badge')?.getAttribute('data-status')).toBe('pending')
    expect(byId('inspector-review-error')?.textContent).toMatch(/busy/i)
    expect(onMutated).not.toHaveBeenCalled()

    // Now simulate a server { ok: false } response (e.g. 503/closing) -> also rolls back cleanly.
    mocks.changeReview.mockResolvedValueOnce({ ok: false, error: 'Database is busy (503).' })
    await act(async () => {
      byId<HTMLButtonElement>('inspector-review-needs-changes')!.click()
    })
    await flushMicrotasks()
    expect(byId('inspector-review-badge')?.getAttribute('data-status')).toBe('pending')
    expect(byId('inspector-review-error')?.textContent).toContain('503')

    // Retry succeeds -> updates persisted state to approved and notifies parent.
    mocks.changeReview.mockResolvedValueOnce({ ok: true, changed: true })
    await act(async () => {
      byId<HTMLButtonElement>('inspector-review-approved')!.click()
    })
    await flushMicrotasks()
    expect(byId('inspector-review-badge')?.getAttribute('data-status')).toBe('approved')
    expect(byId('inspector-review-error')).toBeNull()
    expect(onMutated).toHaveBeenCalledTimes(1)
  })
})
