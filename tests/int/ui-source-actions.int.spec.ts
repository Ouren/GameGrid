// @vitest-environment jsdom
/** Unit tests for /sources folder actions: unassigning from a project and inline-confirmed safe removal. */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { GitRepos } from '@/components/app/GitRepos'
import { RemoveSourceButton, removeSourceSentence } from '@/components/app/RemoveSourceButton'
import { SOURCES_CHANGED } from '@/components/app/sourceLinks'
import { SourceProject } from '@/components/app/SourceProject'

const runtimeListeners = new Set<(e: { name: string }) => void>()
vi.mock('@/components/app/useRuntimeEvents', () => ({
  useRuntimeEvents: (fn: (e: { name: string }) => void) => {
    React.useEffect(() => {
      runtimeListeners.add(fn)
      return () => {
        runtimeListeners.delete(fn)
      }
    }, [fn])
  },
}))

let refreshes = 0
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: () => {
      refreshes += 1
    },
  }),
}))

let route: (url: string, init?: RequestInit) => Response
const calls: { url: string; method: string; body: unknown }[] = []

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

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
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return route(String(url), init)
  }) as typeof fetch
})

let root: Root
let box: HTMLDivElement

  beforeEach(() => {
  calls.length = 0
  refreshes = 0
  runtimeListeners.clear()
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})

afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})

const wait = (ms = 10) => act(async () => new Promise<void>((r) => setTimeout(r, ms)))
const mount = async (node: React.ReactElement) => {
  await act(async () => root.render(React.createElement(MantineProvider, null, node)))
  await wait()
}
const one = (tid: string): HTMLElement => {
  const el = document.querySelector<HTMLElement>(`[data-testid="${tid}"]`)
  if (!el) throw new Error(`missing [data-testid="${tid}"]`)
  return el
}
const all = (tid: string): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${tid}"]`))
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click()
  })
  await wait()
}

describe('removeSourceSentence', () => {
  it('always reassures that disk files are untouched and lists indexed and preserved counts', () => {
    const empty = removeSourceSentence('Art', { files: 0, gitRepos: 0, linkedAssets: 0, linkedVersions: 0, linkedTasks: 0 })
    expect(empty).toContain('Stop watching and remove indexed entries from GameGrid? Nothing in your folder on disk is touched.')
    expect(empty).toContain('Removes 0 indexed files for Art from GameGrid.')

    const single = removeSourceSentence('SFX', { files: 1, gitRepos: 1, linkedAssets: 1, linkedVersions: 0, linkedTasks: 0 })
    expect(single).toContain('Removes 1 indexed file and 1 Git repository for SFX from GameGrid.')
    expect(single).toContain('1 asset stays in GameGrid without links to these files.')

    const rich = removeSourceSentence('Characters', { files: 14, gitRepos: 2, linkedAssets: 2, linkedVersions: 3, linkedTasks: 1 })
    expect(rich).toContain('Removes 14 indexed files and 2 Git repositories for Characters from GameGrid.')
    expect(rich).toContain('2 assets, 3 versions, and 1 task stay in GameGrid without links to these files.')
  })
})

describe('SourceProject unassigning', () => {
  const choose = async (select: HTMLSelectElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, value)
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await wait()
  }

  it('unassigns an assigned folder with project: null', async () => {
    route = () => json({}, 200)
    await mount(
      React.createElement(SourceProject, {
        sourceId: '7',
        sourceName: 'Art',
        projectId: 3,
        projects: [
          { id: 3, name: 'Demo' },
          { id: 4, name: 'Other' },
        ],
      }),
    )

    const select = one('source-project') as HTMLSelectElement
    expect(Array.from(select.options).map((o) => [o.value, o.textContent])).toEqual([
      ['', 'Unassigned'],
      ['3', 'Demo'],
      ['4', 'Other'],
    ])
    expect(all('source-unassigned')).toHaveLength(0)

    await choose(select, '')
    expect(calls.at(-1)).toEqual({ url: '/api/folder-sources/7', method: 'PATCH', body: { project: null } })
    expect(select.value).toBe('')
    const badge = one('source-unassigned')
    expect(badge.textContent).toContain('Unassigned')
    expect(badge.style.color).toBe('var(--gg-warn)')
    expect(one('source-project-message').textContent).toBe('Unassigned from project.')
    expect(refreshes).toBe(1)
  })

  it('reverts selection and alerts when unassigning fails', async () => {
    route = () => json({}, 500)
    await mount(
      React.createElement(SourceProject, {
        sourceId: '7',
        sourceName: 'Art',
        projectId: 3,
        projects: [{ id: 3, name: 'Demo' }],
      }),
    )
    await choose(one('source-project') as HTMLSelectElement, '')
    expect((one('source-project') as HTMLSelectElement).value).toBe('3')
    expect(all('source-unassigned')).toHaveLength(0)
    expect(one('source-project-message').getAttribute('role')).toBe('alert')
    expect(one('source-project-message').textContent).toContain('Could not change')
    expect(refreshes).toBe(0)
  })

  it('syncs with external projectId changes even when reverting to a previously left project', async () => {
    route = () => json({}, 200)
    const projects = [
      { id: 1, name: 'One' },
      { id: 2, name: 'Two' },
    ]
    await mount(React.createElement(SourceProject, { sourceId: '7', sourceName: 'Art', projectId: 1, projects }))
    const select = one('source-project') as HTMLSelectElement
    await choose(select, '2')
    expect(select.value).toBe('2')

    // Server refresh brings prop up to date with 2.
    await mount(React.createElement(SourceProject, { sourceId: '7', sourceName: 'Art', projectId: 2, projects }))
    expect(select.value).toBe('2')

    // Later, projectId reverts externally back to 1 (e.g., reassignment/deletion).
    await mount(React.createElement(SourceProject, { sourceId: '7', sourceName: 'Art', projectId: 1, projects }))
    expect(select.value).toBe('1')
  })
})

describe('RemoveSourceButton', () => {
  const samplePreview = {
    sourceId: 7,
    name: 'Art',
    files: 12,
    gitRepos: 1,
    linkedAssets: 2,
    linkedVersions: 1,
    linkedTasks: 0,
  }

  it('loads dry-run counts, cancels on Escape or Keep with focus return, and deletes on confirmation', async () => {
    route = (_url, init) => {
      if ((init?.method ?? 'GET') === 'DELETE') return json({ removed: true, sourceId: 7, counts: samplePreview })
      return json(samplePreview)
    }

    await mount(React.createElement(RemoveSourceButton, { sourceId: '7', sourceName: 'Art' }))
    await click(one('source-remove'))

    expect(calls).toEqual([{ url: '/runtime/folder-sources/7', method: 'GET', body: undefined }])
    const panel = one('source-remove-ask')
    expect(document.activeElement).toBe(panel)
    const summary = one('source-remove-summary').textContent ?? ''
    expect(summary).toContain('Stop watching and remove indexed entries from GameGrid? Nothing in your folder on disk is touched.')
    expect(summary).toContain('12 indexed files and 1 Git repository')
    expect(summary).toContain('2 assets and 1 version stay in GameGrid without links to these files.')

    // Escape closes without calling DELETE and restores focus to Remove.
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await wait()
    expect(all('source-remove-ask')).toHaveLength(0)
    expect(document.activeElement).toBe(one('source-remove'))
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0)

    // Reopen and cancel via Keep button.
    await click(one('source-remove'))
    await click(one('source-remove-keep'))
    expect(all('source-remove-ask')).toHaveLength(0)
    expect(document.activeElement).toBe(one('source-remove'))
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(0)

    // Reopen and confirm removal.
    const onSourcesChanged = vi.fn()
    window.addEventListener(SOURCES_CHANGED, onSourcesChanged)
    await click(one('source-remove'))
    await click(one('source-remove-confirm'))
    window.removeEventListener(SOURCES_CHANGED, onSourcesChanged)
    expect(calls.at(-1)).toEqual({ url: '/runtime/folder-sources/7', method: 'DELETE', body: undefined })
    expect(all('source-remove-ask')).toHaveLength(0)
    expect(onSourcesChanged).toHaveBeenCalledTimes(1)
    expect(refreshes).toBe(1)
  })

  it('surfaces preview and delete errors as alerts without losing control', async () => {
    let previewOk = false
    let deleteStatus = 500
    route = (_url, init) => {
      if ((init?.method ?? 'GET') === 'DELETE') return json({ error: 'could not remove folder source' }, deleteStatus)
      return previewOk ? json({ ...samplePreview, files: 15 }) : json({ error: 'could not preview' }, 500)
    }

    await mount(React.createElement(RemoveSourceButton, { sourceId: '7', sourceName: 'Art' }))
    await click(one('source-remove'))
    expect(all('source-remove-ask')).toHaveLength(0)
    expect(one('source-remove-error').getAttribute('role')).toBe('alert')
    expect(one('source-remove-error').textContent).toContain('Could not check')

    previewOk = true
    await click(one('source-remove'))
    expect(one('source-remove-ask')).toBeDefined()

    await click(one('source-remove-confirm'))
    expect(one('source-remove-ask')).toBeDefined()
    expect(one('source-remove-error').getAttribute('role')).toBe('alert')
    expect(one('source-remove-error').textContent).toContain('Could not remove')
    expect(refreshes).toBe(0)

    deleteStatus = 404
    await click(one('source-remove-confirm'))
    expect(one('source-remove-error').textContent).toContain('already removed')
  })
})

describe('GitRepos live sync', () => {
  it('reloads repositories when SOURCES_CHANGED is dispatched or SSE reconnects', async () => {
    let docs = [{ id: 1, sourceId: '7', rootRelPath: 'Art/repo', defaultBranch: 'main' }]
    route = (url) => {
      if (url.startsWith('/runtime/status')) return json({ sources: [{ state: 'watching', phase: 'idle', git: { lastScanAt: '2026-12-07T00:00:00Z' } }] })
      if (url.startsWith('/api/git-repos')) return json({ docs })
      return json({})
    }

    await mount(React.createElement(GitRepos))
    expect(all('git-repos')).toHaveLength(1)
    expect(box.textContent).toContain('Art/repo')

    // Removing a folder source empties the repo list on SOURCES_CHANGED without waiting for page reload.
    docs = []
    await act(async () => {
      window.dispatchEvent(new Event(SOURCES_CHANGED))
    })
    await wait(30)
    expect(box.textContent).toContain('No git repositories found in your folders.')

    // Reconnecting the SSE stream reloads git repos again.
    docs = [{ id: 2, sourceId: '8', rootRelPath: 'SFX/repo', defaultBranch: 'main' }]
    await act(async () => {
      for (const listener of runtimeListeners) listener({ name: 'reconnected' })
    })
    await wait(30)
    expect(box.textContent).toContain('SFX/repo')
  })
})
