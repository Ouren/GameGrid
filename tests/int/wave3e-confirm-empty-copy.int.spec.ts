// @vitest-environment jsdom
/**
 * Wave 3E checks:
 * - Shared <ConfirmAction> two-step confirmation, keyboard focus entry, Escape cancel & focus restoration
 * - Standardized <EmptyState> backwards compatibility + compact/title support
 * - Adoption of <ConfirmAction> across DeleteEntity, ReviewQueueList, HighlightsSettings, WaiversPanel, NoteThread, TaskList, TaskDetail
 * - Collapsible "New queue" form on ReviewQueueList
 * - Anti-slop copy / <Hint> sweep across AuditsView, TaskBoard, TaskBrowser, TaskSettings, FileBrowser (preserving Wave 2A Q/Inspector and files-count)
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerRefresh: vi.fn(),
  routerReplace: vi.fn(),
  prefsSet: vi.fn(),
  highlights: [] as unknown[],
  deleteFacts: vi.fn(),
  deleteAsset: vi.fn(),
  deleteVersion: vi.fn(),
  removeFileFromAsset: vi.fn(),
  createReviewPlaylistAction: vi.fn(),
  deleteReviewPlaylistAction: vi.fn(),
  deleteNote: vi.fn(),
  apiSend: vi.fn(),
  browserQuery: vi.fn(),
  browserTree: vi.fn(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.routerPush, refresh: mocks.routerRefresh, replace: mocks.routerReplace }),
  usePathname: () => '/tasks',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({ default: (props: React.ComponentProps<'a'>) => React.createElement('a', props) }))
vi.mock('@/prefs/PrefsProvider', async () => {
  const { DEFAULT_PREFS } = await import('@/prefs/schema')
  return {
    usePrefs: () => ({
      prefs: { ...DEFAULT_PREFS, highlights: mocks.highlights },
      set: mocks.prefsSet,
      setColumns: () => {},
    }),
  }
})
vi.mock('@/components/app/entityActions', () => ({
  deleteFacts: (...a: unknown[]) => mocks.deleteFacts(...a),
  deleteAsset: (...a: unknown[]) => mocks.deleteAsset(...a),
  deleteVersion: (...a: unknown[]) => mocks.deleteVersion(...a),
  removeFileFromAsset: (...a: unknown[]) => mocks.removeFileFromAsset(...a),
}))
vi.mock('@/components/app/reviewQueueActions', () => ({
  createReviewPlaylistAction: (...a: unknown[]) => mocks.createReviewPlaylistAction(...a),
  deleteReviewPlaylistAction: (...a: unknown[]) => mocks.deleteReviewPlaylistAction(...a),
}))
vi.mock('@/components/app/noteActions', () => ({
  createNote: vi.fn(async () => ({ ok: true, id: 1 })),
  editNote: vi.fn(async () => ({ ok: true })),
  deleteNote: (...a: unknown[]) => mocks.deleteNote(...a),
}))
vi.mock('@/components/app/taskApi', () => ({
  apiSend: (...a: unknown[]) => mocks.apiSend(...a),
  moveTask: vi.fn(async () => ({ ok: true, doc: {} })),
}))
vi.mock('@/components/app/auditActions', () => ({
  setAfterScan: vi.fn(async () => ({ ok: true })),
  setLargeFileLimits: vi.fn(async () => ({ ok: true })),
}))
vi.mock('@/components/app/taskSettingsActions', () => ({
  setReviewToTask: vi.fn(async () => ({ ok: true })),
}))
vi.mock('@/components/app/assetActions', () => ({
  searchFilesToAdd: vi.fn(async () => []),
}))
vi.mock('@/components/app/browserActions', () => ({
  browserQuery: (...a: unknown[]) => mocks.browserQuery(...a),
  browserTree: (...a: unknown[]) => mocks.browserTree(...a),
  browserInvalidate: vi.fn(async () => {}),
}))
vi.mock('@/components/app/useRuntimeEvents', () => ({ useRuntimeEvents: () => {} }))
vi.mock('@/components/app/runtimeActivity', () => ({ useVisibleFiles: () => {}, FocusReporter: () => null, useModalPause: () => {} }))
vi.mock('@/components/app/RichTextEditor', () => ({
  RichTextEditor: ({ submitLabel }: { submitLabel: string }) => React.createElement('div', { 'data-testid': 'rte-stub' }, submitLabel),
  RichTextView: ({ doc }: { doc: unknown }) => React.createElement('div', { 'data-testid': 'rtv-stub' }, JSON.stringify(doc)),
}))

import { AuditsView } from '@/components/app/AuditsView'
import { ConfirmAction } from '@/components/app/ConfirmAction'
import { DeleteEntity, RemoveAssetFile } from '@/components/app/DeleteEntity'
import { EmptyState } from '@/components/app/EmptyState'
import { FileBrowser } from '@/components/app/FileBrowser'
import { HighlightsSettings } from '@/components/app/HighlightsSettings'
import { NoteThread } from '@/components/app/NoteThread'
import { ReviewQueueList } from '@/components/app/ReviewQueueList'
import { TaskBoard } from '@/components/app/TaskBoard'
import { TaskBrowser } from '@/components/app/TaskBrowser'
import { TaskDetail } from '@/components/app/TaskDetail'
import { TaskList } from '@/components/app/TaskList'
import { TaskSettings } from '@/components/app/TaskSettings'
import { WaiversPanel } from '@/components/app/WaiversPanel'
import { TaskSyncProvider } from '@/components/tasks/sync/TaskSync'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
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

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.clearAllMocks()
  mocks.highlights = []
  mocks.browserQuery.mockResolvedValue({ total: 0, engineHidden: 0, offset: 0, rows: [], facets: { types: [], statuses: [] } })
  mocks.browserTree.mockResolvedValue({ sources: [], dirs: [], gameMaker: false })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})

const mount = (node: React.ReactElement) =>
  act(async () => {
    root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node))
  })
const tick = (ms = 10) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const byId = <T extends HTMLElement = HTMLElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`)
const click = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull()
  await act(async () => el!.click())
  await tick()
}
const pressEscape = async (el: HTMLElement | null) => {
  expect(el).not.toBeNull()
  await act(async () => {
    el!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  await tick()
}

describe('ConfirmAction', () => {
  it('arms inline, focuses Keep safely, cancels on Escape and restores focus to trigger', async () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    await mount(
      React.createElement(ConfirmAction, {
        label: 'Delete',
        prompt: 'Delete this item?',
        onConfirm,
        onCancel,
        triggerTestId: 'ca-trigger',
        panelTestId: 'ca-panel',
        confirmTestId: 'ca-confirm',
        cancelTestId: 'ca-keep',
      }),
    )

    expect(byId('ca-panel')).toBeNull()
    await click(byId('ca-trigger'))

    expect(byId('ca-panel')).not.toBeNull()
    expect(document.activeElement).toBe(byId('ca-keep'))
    expect(onConfirm).not.toHaveBeenCalled()

    await pressEscape(byId('ca-keep'))
    expect(byId('ca-panel')).toBeNull()
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(byId('ca-trigger'))
  })

  it('calls onConfirm and stays armed when onConfirm returns false', async () => {
    const onConfirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await mount(
      React.createElement(ConfirmAction, {
        label: 'Delete',
        prompt: 'Sure?',
        onConfirm,
        triggerTestId: 'ca-trigger',
        panelTestId: 'ca-panel',
        confirmTestId: 'ca-confirm',
        cancelTestId: 'ca-keep',
      }),
    )

    await click(byId('ca-trigger'))
    await click(byId('ca-confirm'))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(byId('ca-panel')).not.toBeNull()

    await click(byId('ca-confirm'))
    expect(onConfirm).toHaveBeenCalledTimes(2)
    expect(byId('ca-panel')).toBeNull()
  })

  it('respects async onRequestOpen returning false without arming', async () => {
    const onRequestOpen = vi.fn().mockResolvedValueOnce(false)
    await mount(
      React.createElement(ConfirmAction, {
        label: 'Delete…',
        prompt: 'Sure?',
        onRequestOpen,
        onConfirm: vi.fn(),
        triggerTestId: 'ca-trigger',
        panelTestId: 'ca-panel',
      }),
    )
    await click(byId('ca-trigger'))
    expect(onRequestOpen).toHaveBeenCalledTimes(1)
    expect(byId('ca-panel')).toBeNull()
  })
})

describe('EmptyState', () => {
  it('preserves backwards-compatible { icon, children, action, testId } rendering and supports title + compact', async () => {
    await mount(
      React.createElement(
        EmptyState,
        { icon: 'source', testId: 'empty-basic', action: React.createElement('button', { type: 'button' }, 'Add') },
        'No folders yet.',
      ),
    )
    const el = byId('empty-basic')!
    expect(el.classList.contains('gg-empty')).toBe(true)
    expect(el.textContent).toContain('No folders yet.')
    expect(el.querySelector('img[aria-hidden="true"]')?.getAttribute('data-icon')).toBe('source')
    expect(el.querySelector('.gg-empty-action button')?.textContent).toBe('Add')

    await mount(React.createElement(EmptyState, { icon: 'tasks', title: 'Empty', compact: true, testId: 'empty-compact' }, 'Nothing here.'))
    const compact = byId('empty-compact')!
    expect(compact.textContent).toContain('Empty')
    expect(compact.textContent).toContain('Nothing here.')
    expect(compact.querySelector('img')?.getAttribute('width')).toBe('20')
  })
})

describe('DeleteEntity and RemoveAssetFile', () => {
  it('preserves testids and cancels on Escape restoring focus to trigger', async () => {
    mocks.deleteFacts.mockResolvedValue({ versions: 1, reviews: 0, publishes: 0, notes: 0, tags: 0, tasks: 0 })
    await mount(React.createElement(DeleteEntity, { kind: 'asset', id: 10, name: 'Hero' }))

    await click(byId('asset-delete'))
    expect(byId('asset-delete-ask')).not.toBeNull()
    expect(byId('asset-delete-confirm')?.textContent).toBe('Yes, delete asset')
    expect(byId('asset-delete-keep')?.textContent).toBe('Keep')
    expect(document.activeElement).toBe(byId('asset-delete-ask'))

    await pressEscape(byId('asset-delete-ask'))
    expect(byId('asset-delete-ask')).toBeNull()
    expect(document.activeElement).toBe(byId('asset-delete'))
  })

  it('RemoveAssetFile arms and confirms with preserved testids', async () => {
    mocks.removeFileFromAsset.mockResolvedValue({ ok: true })
    await mount(React.createElement(RemoveAssetFile, { assetId: 2, fileId: 9, name: 'hero.png' }))
    await click(byId('asset-file-remove'))
    expect(byId('asset-file-ask')?.textContent).toContain('hero.png')
    await click(byId('asset-file-confirm'))
    expect(mocks.removeFileFromAsset).toHaveBeenCalledWith(2, 9)
  })
})

describe('ReviewQueueList', () => {
  it('collapses the New queue form by default, renders EmptyState when empty, and requires two-step confirm to delete', async () => {
    mocks.deleteReviewPlaylistAction.mockResolvedValue({ ok: true })
    await mount(React.createElement(ReviewQueueList, { queues: [], recentVersions: [] }))

    expect(byId('review-queue-create-form')).toBeNull()
    expect(byId('review-queues-empty')?.classList.contains('gg-empty')).toBe(true)
    expect(byId('review-queues-empty')?.textContent).toContain('No review queues yet.')

    await click(byId('review-queue-new-toggle'))
    expect(byId('review-queue-create-form')).not.toBeNull()

    await mount(
      React.createElement(ReviewQueueList, {
        queues: [
          {
            playlist: { id: 7, name: 'Prop Dailies', kind: 'dynamic', projectId: 1, filter: { review: 'pending' }, versionIds: [], updatedAt: '' },
            resolvedCount: 3,
          },
        ],
        recentVersions: [],
      }),
    )

    await click(byId('review-queue-delete-7'))
    expect(mocks.deleteReviewPlaylistAction).not.toHaveBeenCalled()
    expect(byId('review-queue-delete-confirm-7')).not.toBeNull()

    await pressEscape(byId('review-queue-delete-keep-7'))
    expect(mocks.deleteReviewPlaylistAction).not.toHaveBeenCalled()

    await click(byId('review-queue-delete-7'))
    await click(byId('review-queue-delete-confirm-7'))
    expect(mocks.deleteReviewPlaylistAction).toHaveBeenCalledWith(7)
  })
})

describe('HighlightsSettings', () => {
  it('renders EmptyState with no Hint, requires two-step confirm to delete a rule, and preserves Colour label', async () => {
    await mount(React.createElement(HighlightsSettings))
    expect(byId('highlights-empty')?.classList.contains('gg-empty')).toBe(true)
    expect(host.querySelector('.gg-hint')).toBeNull()

    await click(byId('highlight-add'))
    expect(host.textContent).toContain('Colour')

    mocks.highlights = [
      { id: 'r1', name: 'Large textures', when: { mode: 'all', clauses: [] }, style: { icon: 'warn', word: 'Heavy', color: 'orange' } },
    ]
    await mount(React.createElement(HighlightsSettings))

    await click(byId('highlight-delete'))
    expect(mocks.prefsSet).not.toHaveBeenCalled()
    expect(byId('highlight-delete-confirm')).not.toBeNull()

    await pressEscape(byId('highlight-delete-keep'))
    expect(mocks.prefsSet).not.toHaveBeenCalled()

    await click(byId('highlight-delete'))
    await click(byId('highlight-delete-confirm'))
    expect(mocks.prefsSet).toHaveBeenCalledWith('highlights', [])
  })
})

describe('WaiversPanel and AuditsView', () => {
  it('WaiversPanel uses EmptyState when empty and two-step ConfirmAction when removing a waiver', async () => {
    let list: unknown[] = []
    const deleted: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === 'DELETE') {
          deleted.push(url)
          list = []
          return new Response(JSON.stringify({ removed: 1 }))
        }
        return new Response(JSON.stringify({ waivers: list, nextCursor: null }))
      }),
    )

    await mount(React.createElement(WaiversPanel, { projectId: 1, titles: { portability: 'Portability' }, version: 0, onChanged: () => {} }))
    await tick()
    expect(byId('waivers-empty')?.classList.contains('gg-empty')).toBe(true)
    expect(host.querySelector('.gg-hint')).toBeNull()

    list = [{ id: 12, auditId: 'portability', code: 'reserved', fileId: 3, sourceId: '1', path: 'CON.png', reason: 'ok', at: '2026-12-01T00:00:00Z', active: true }]
    await mount(React.createElement(WaiversPanel, { projectId: 1, titles: { portability: 'Portability' }, version: 1, onChanged: () => {} }))
    await tick()

    await click(byId('waiver-remove'))
    expect(deleted).toEqual([])
    expect(byId('waiver-remove-confirm')).not.toBeNull()

    await pressEscape(byId('waiver-remove-keep'))
    expect(deleted).toEqual([])

    await click(byId('waiver-remove'))
    await click(byId('waiver-remove-confirm'))
    expect(deleted).toEqual(['/runtime/audits/waivers/12'])
  })

  it('AuditsView omits the redundant top Hint', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/waivers')) return new Response(JSON.stringify({ waivers: [], nextCursor: null }))
        return new Response(JSON.stringify({ audits: [{ id: 'naming', title: 'Naming', question: 'Do names match?', cheap: true, afterScan: false, lastRun: null }] }))
      }),
    )
    await mount(React.createElement(AuditsView, { projectId: 1 }))
    await tick()
    expect(host.querySelector('.gg-hint')).toBeNull()
    expect(byId('audit-card')).not.toBeNull()
  })
})

describe('NoteThread, TaskList, TaskBoard, TaskBrowser, TaskDetail, TaskSettings, FileBrowser', () => {
  const options = { profiles: [{ id: 1, name: 'Ada' }], labels: [], milestones: [], assets: [], versions: [], projects: [{ id: 1, name: 'Demo' }] }

  it('NoteThread renders EmptyState without Hint and supports Escape on delete confirm', async () => {
    mocks.deleteNote.mockResolvedValue({ ok: true })
    await mount(React.createElement(NoteThread, { targetType: 'assets', targetId: 1, notes: [], me: 1 }))
    expect(byId('note-empty')?.classList.contains('gg-empty')).toBe(true)
    expect(host.querySelector('.gg-hint')).toBeNull()

    await mount(
      React.createElement(NoteThread, {
        targetType: 'assets',
        targetId: 1,
        notes: [{ id: 4, parentId: null, body: { type: 'doc', content: [] }, deleted: false, authorId: 1, authorName: 'Ada', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' }],
        me: 1,
      }),
    )
    await click(byId('note-delete'))
    expect(byId('note-delete-confirm')).not.toBeNull()
    await pressEscape(byId('note-delete-keep'))
    expect(byId('note-delete-confirm')).toBeNull()
    expect(mocks.deleteNote).not.toHaveBeenCalled()
  })

  it('TaskList uses EmptyState and two-step ConfirmAction with Escape', async () => {
    mocks.apiSend.mockResolvedValue({ ok: true })
    await mount(React.createElement(TaskList, { projectId: 1, tasks: [], assets: [], versions: [], defs: [] }))
    expect(byId('task-empty')?.classList.contains('gg-empty')).toBe(true)
    expect(host.querySelector('.gg-hint')).toBeNull()

    await mount(
      React.createElement(TaskList, {
        projectId: 1,
        tasks: [{ id: 5, title: 'Fix LOD', owner: '', status: 'todo', assetId: null, versionId: null, customFields: {} }],
        assets: [],
        versions: [],
        defs: [],
      }),
    )
    await click(byId('task-delete'))
    expect(byId('task-delete-confirm')).not.toBeNull()
    await pressEscape(byId('task-delete-keep'))
    expect(byId('task-delete-confirm')).toBeNull()
    expect(mocks.apiSend).not.toHaveBeenCalled()
  })

  it('TaskBoard omits Hint on status columns and TaskBrowser uses EmptyState', async () => {
    await mount(React.createElement(TaskBoard, { by: 'status', rows: [], counts: [], options, onMoved: () => {}, onStale: () => {} }))
    expect(host.querySelector('.gg-hint')).toBeNull()

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: [], nextCursor: null, total: 0 }))))
    await mount(React.createElement(TaskBrowser, { projectId: 1, options }))
    await tick()
    expect(byId('task-empty')?.classList.contains('gg-empty')).toBe(true)
    expect(byId('task-empty-add')).not.toBeNull()
    expect(host.querySelector('.gg-hint')).toBeNull()
  })

  it('TaskDetail omits Hint and uses ConfirmAction for Delete task', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ sync: null, item: null }))))
    const task = {
      id: 9,
      ref: 1,
      title: 'Rig boss',
      status: 'todo',
      priority: 'none',
      dueDate: '',
      startDate: '',
      effort: '',
      projectId: 1,
      assignees: [],
      labels: [],
      milestoneId: null,
      assetId: null,
      versionId: null,
      files: [],
      description: null,
      owner: '',
      customFields: {},
      updatedAt: '2026-12-01T00:00:00Z',
    }
    await mount(
      React.createElement(
        TaskSyncProvider,
        { taskId: 9, projectId: 1, profiles: options.profiles },
        React.createElement(TaskDetail, { task, options, defs: [] }),
      ),
    )
    await tick()
    expect(host.querySelector('.gg-hint')).toBeNull()
    await click(byId('task-delete'))
    expect(byId('task-delete-confirm')).not.toBeNull()
    await pressEscape(byId('task-delete-keep'))
    expect(byId('task-delete-confirm')).toBeNull()
  })

  it('TaskSettings uses EmptyState for empty labels and milestones and keeps Colour', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/api/projects/')) return new Response(JSON.stringify({ settings: { tasks: { reviewToTask: true } } }))
        return new Response(JSON.stringify({ docs: [] }))
      }),
    )
    await mount(React.createElement(TaskSettings, { projectId: 1, projectName: 'Demo' }))
    await tick()
    expect(byId('task-labels-empty')?.classList.contains('gg-empty')).toBe(true)
    expect(byId('task-milestones-empty')?.classList.contains('gg-empty')).toBe(true)
    expect(host.querySelector('.gg-hint')).toBeNull()
    expect(host.textContent).toContain('colour')
  })

  it('FileBrowser uses EmptyState, cleans files-count copy, and keeps Wave 2A Inspector toggle intact', async () => {
    await mount(React.createElement(FileBrowser))
    await tick()
    expect(byId('files-empty')?.classList.contains('gg-empty')).toBe(true)
    expect(byId('files-empty-sources')?.getAttribute('href')).toBe('/sources')
    expect(byId('files-count')?.textContent).toContain('0 files')
    expect(byId('files-count')?.textContent).not.toContain('Code files are not listed.')
    expect(byId('files-inspector-toggle')?.getAttribute('aria-keyshortcuts')).toBe('q')
  })
})
