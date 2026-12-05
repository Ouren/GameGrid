// @vitest-environment jsdom
/**
 * Bidirectional file-task linking and honest search errors (Task 5):
 * - FileTaskLink / linkFilesToTask links a file to an existing task idempotently
 * - TaskPicker marks already-linked tasks as "Already linked"
 * - SelectionBar "Link to task…" links multiple selected files in one PATCH
 * - TaskPicker and FilePicker show "Search failed." + Try again on error, never "No ... match."
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const searchFiles = vi.fn()
vi.mock('@/components/app/assetActions', () => ({
  suggestAssetFromFiles: vi.fn(async () => ({ name: 'hero', type: 'other', bySchema: false })),
  createAssetFromFiles: vi.fn(),
  listAssets: vi.fn(async () => []),
  addVersionToAsset: vi.fn(),
  searchFilesToAdd: (q: string) => searchFiles(q),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/components/tasks/sync/TaskSync', () => ({
  useTaskSync: () => ({ sync: null, view: null, data: null, notes: {}, unmatched: [], bodyLocked: null, optionsOf: () => undefined, clearNotice: () => {}, reload: async () => {}, resolve: async () => {}, registerBeforeSend: () => () => {} }),
}))

import { SelectionBar } from '@/components/app/SelectionBar'
import { linkFilesToTask } from '@/components/app/taskApi'
import { FilePicker } from '@/components/app/TaskDetail'
import { FileTaskLink, TaskPicker } from '@/components/app/TaskPicker'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  searchFiles.mockReset()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const draw = (node: React.ReactElement) => act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node)))
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click())

describe('linkFilesToTask & file-page TaskPicker', () => {
  it('links a file to an existing task from FileTaskLink and stays idempotent on repeat', async () => {
    const taskFiles = new Map<number, number[]>([[11, [2]]])
    const patches: unknown[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.startsWith('/runtime/tasks/query')) {
        return new Response(JSON.stringify({ rows: [{ id: 11, title: 'Rig hero', status: 'todo', priority: 'none', dueDate: null, milestone: null, asset: null, version: null, assignees: [], labels: [], fileCount: 1, updatedAt: '2026-12-01T00:00:00.000Z' }], nextCursor: null, total: 1 }))
      }
      if (url.startsWith('/api/tasks/11') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ doc: { id: 11, files: taskFiles.get(11) ?? [] } }))
      }
      if (url.startsWith('/api/tasks/11') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { files: number[] }
        patches.push(body)
        taskFiles.set(11, body.files)
        return new Response(JSON.stringify({ doc: { id: 11, files: body.files } }))
      }
      return new Response('{}', { status: 404 })
    })

    await draw(React.createElement(FileTaskLink, { fileId: 5, projectId: 1, linkedTaskIds: [] }))
    await click(byId('file-link-task-open'))
    await settle()
    expect(byId('task-picker-results')!.textContent).toContain('Rig hero')
    await click(byId('task-picker-pick'))
    await settle()

    expect(patches).toEqual([{ files: [2, 5] }])
    expect(byId('task-picker-already')!.textContent).toBe('Already linked')
    expect(byId('file-link-task-message')!.textContent).toContain('Linked to task.')

    const again = await linkFilesToTask(11, [5])
    expect(again).toEqual({ added: 0, already: 1 })
    expect(patches).toHaveLength(1)
  })

  it('links 3 selected files from SelectionBar', async () => {
    const patches: { files: number[] }[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.startsWith('/runtime/tasks/query')) {
        return new Response(JSON.stringify({ rows: [{ id: 12, title: 'Texturing pass', status: 'in-progress', priority: 'none', dueDate: null, milestone: null, asset: null, version: null, assignees: [], labels: [], fileCount: 0, updatedAt: '2026-12-01T00:00:00.000Z' }], nextCursor: null, total: 1 }))
      }
      if (url.startsWith('/api/tasks/12') && (!init?.method || init.method === 'GET')) {
        return new Response(JSON.stringify({ doc: { id: 12, files: [] } }))
      }
      if (url.startsWith('/api/tasks/12') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { files: number[] }
        patches.push(body)
        return new Response(JSON.stringify({ doc: { id: 12, files: body.files } }))
      }
      return new Response('{}', { status: 404 })
    })

    const onClear = vi.fn()
    await draw(React.createElement(SelectionBar, { selected: [10, 11, 12], onClear }))
    await click(byId('link-task-open'))
    await settle()
    await click(byId('task-picker-pick'))
    await settle()

    expect(patches).toEqual([{ files: [10, 11, 12] }])
    expect(byId('selection-message')!.textContent).toContain('Linked 3 files to the task.')
    expect(onClear).toHaveBeenCalledTimes(1)
  })
})

describe('honest search errors in TaskPicker and FilePicker', () => {
  it('TaskPicker shows Search failed and Try again when fetch rejects, never No tasks match', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new Error('network down')
    })
    await draw(React.createElement(TaskPicker, { onPick: () => {} }))
    await settle()

    expect(byId('task-picker-error')!.textContent).toContain('Search failed.')
    expect(byId('task-picker-retry')!.textContent).toBe('Try again')
    expect(host.textContent).not.toContain('No tasks match.')
  })

  it('FilePicker shows Search failed and Try again when searchFilesToAdd rejects, never No files match', async () => {
    searchFiles.mockRejectedValue(new Error('db failed'))
    await draw(React.createElement(FilePicker, { files: [], onChange: () => {} }))
    await click(byId('task-file-search-submit'))
    await settle()

    expect(byId('file-picker-error')!.textContent).toContain('Search failed.')
    expect(byId('file-picker-retry')!.textContent).toBe('Try again')
    expect(host.textContent).not.toContain('No files match.')
  })
})
