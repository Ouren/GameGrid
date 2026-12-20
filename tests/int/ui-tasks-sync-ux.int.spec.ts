// @vitest-environment jsdom
/**
 * UI tests for the upgraded sync & onboarding flows:
 * - TasksSyncBar (connected Sync/Import/Auto-sync, inline RepoPicker when signed in, hidden when no desktop broker)
 * - RepoPicker search filter preserving selection & suggested-repo ordering
 * - GithubServicePanel wizard defaults (`autoImport: 'open'`, `autoMapLogin: true`, Sync now)
 * - shellSyncLines importable & connectionAttention messages
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/tasks',
}))

import { forgetGithubStatus } from '@/components/app/useGithubStatus'
import { shellSyncLines } from '@/components/app/TaskSyncShellIndicator'
import { GithubServicePanel } from '@/components/setup/GithubServicePanel'
import { RepoPicker } from '@/components/tasks/github/RepoPicker'
import { TasksSyncBar } from '@/components/tasks/sync/TasksSyncBar'
import { formatSyncOutcome } from '@/components/tasks/sync/useTaskConnection'

let host: HTMLDivElement
let root: Root

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
})

beforeEach(() => {
  forgetGithubStatus()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const flushUi = async () => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 40))
  })
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20))
  })
}

const mount = async (el: React.ReactElement) => {
  await act(async () => {
    root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, el))
  })
  await flushUi()
}

const byTestId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)

describe('TasksSyncBar, RepoPicker, GithubServicePanel & shellSyncLines', () => {
  it('RepoPicker filters long repo lists without dropping checked selections, prioritizes suggested repos, and leaks no internal docs paths', async () => {
    const repoList = [
      { fullName: 'org/alpha', repoId: 1 },
      { fullName: 'org/bravo', repoId: 2 },
      { fullName: 'org/charlie', repoId: 3 },
      { fullName: 'org/delta', repoId: 4 },
      { fullName: 'org/echo', repoId: 5 },
      { fullName: 'org/zebra-game', repoId: 6 },
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ repos: repoList }), { status: 200 })),
    )
    const onSave = vi.fn(async () => undefined)

    await mount(
      React.createElement(RepoPicker, {
        chosen: [],
        suggestedRepos: ['org/zebra-game'],
        saveLabel: 'Connect',
        onSave,
      }),
    )

    const labels = Array.from(host.querySelectorAll('.mantine-Checkbox-label')).map((el) => el.textContent ?? '')
    expect(labels[0]).toContain('org/zebra-game')
    expect(labels[0]).toContain('matches project folder')

    // Tick the first repo, then filter to another repo and verify Save keeps the earlier checked repo
    const checkboxes = () => Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))
    await act(async () => checkboxes()[0]!.click())
    const filter = byTestId('tgh-repo-filter') as HTMLInputElement
    expect(filter).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filter, 'charlie')
      filter.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(checkboxes()).toHaveLength(1)
    await act(async () => byTestId('tgh-repos-save')!.click())
    expect(onSave).toHaveBeenCalledWith([{ fullName: 'org/zebra-game', repoId: 6 }])
    expect(host.textContent).not.toContain('docs/')
  })

  it('TasksSyncBar shows Sync now, Import N issues, and updates autoImport via PATCH with gg:tasks-changed', async () => {
    const conn = {
      id: 9,
      project: 5,
      accountId: 'github-app:default',
      repos: [{ fullName: 'studio/game', repoId: 44, sync: { lastSyncedAt: '2026-12-17T00:00:00Z', error: null, unread: false } }],
      pollSec: 300,
      loginMap: [],
      state: 'idle',
      lastPolledAt: '2026-12-17T00:00:00Z',
      lastError: null,
      autoImport: 'off',
      importable: { count: 4, capped: false, byRepo: { 'studio/game': 4 } },
    }
    const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/git/github/status')) {
        return new Response(JSON.stringify({ available: true, configured: true, signedIn: true, login: 'dev' }), { status: 200 })
      }
      if (url === '/runtime/task-connections?project=5') {
        return new Response(JSON.stringify({ connections: [conn], suggestedRepos: [] }), { status: 200 })
      }
      if (url === '/runtime/task-connections/9' && init?.method === 'PATCH') {
        return new Response(JSON.stringify({ connection: { ...conn, autoImport: 'open', importable: { count: 0, capped: false, byRepo: {} } }, imported: 4 }), { status: 200 })
      }
      if (url === '/runtime/task-connections/9/sync' && init?.method === 'POST') {
        return new Response(JSON.stringify({ connection: conn, result: { state: 'idle', items: 4, tasksChanged: 0, tasksImported: 0 } }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    let changedEvents = 0
    window.addEventListener('gg:tasks-changed', () => changedEvents++)

    await mount(React.createElement(TasksSyncBar, { projectId: 5 }))
    expect(byTestId('tasks-sync-bar')).not.toBeNull()
    expect(byTestId('tasks-import-now')?.textContent).toBe('Import 4 issues')

    const autoSelect = byTestId('tasks-auto-import') as HTMLSelectElement
    await act(async () => {
      autoSelect.value = 'open'
      autoSelect.dispatchEvent(new Event('change', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 20))
    })

    expect(fetchSpy).toHaveBeenCalledWith(
      '/runtime/task-connections/9',
      expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ autoImport: 'open' }) }),
    )
    expect(byTestId('tasks-sync-note')?.textContent).toContain('Imported 4 issues')
    expect(changedEvents).toBeGreaterThanOrEqual(1)
  })

  it('GithubServicePanel sends autoImport=open and autoMapLogin=true on wizard connect', async () => {
    const connAfter = {
      id: 12,
      project: 3,
      accountId: 'github-app:default',
      repos: [{ fullName: 'studio/game', repoId: 77 }],
      pollSec: 300,
      loginMap: [{ login: 'wiz', profile: 1 }],
      state: 'idle',
      lastPolledAt: '2026-12-17T00:00:00Z',
      lastError: null,
      autoImport: 'open',
      importable: { count: 0, capped: false, byRepo: {} },
    }
    const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/git/github/status')) {
        return new Response(
          JSON.stringify({ available: true, configured: true, signedIn: true, login: 'wiz', poller: 'idle', lastRunAt: null, lastError: null, storeProblem: false, pendingSignIn: null }),
          { status: 200 },
        )
      }
      if (url === '/runtime/task-connections?project=3') {
        return new Response(JSON.stringify({ connections: [], suggestedRepos: ['studio/game'] }), { status: 200 })
      }
      if (url.startsWith('/runtime/task-connections/repos')) {
        return new Response(JSON.stringify({ repos: [{ fullName: 'studio/game', repoId: 77 }] }), { status: 200 })
      }
      if (url === '/runtime/task-connections' && init?.method === 'POST') {
        return new Response(
          JSON.stringify({ connection: connAfter, added: ['studio/game'], sync: { state: 'idle', items: 3, tasksChanged: 0, tasksImported: 3 } }),
          { status: 201 },
        )
      }
      return new Response('{}', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const summarySpy = vi.fn()
    await mount(React.createElement(GithubServicePanel, { projectId: 3, projectName: 'Nova', onSummaryChange: summarySpy }))

    const autoImportSelect = byTestId('setup-github-auto-import') as HTMLSelectElement
    const autoMapCheck = byTestId('setup-github-auto-map') as HTMLInputElement
    expect(autoImportSelect.value).toBe('open')
    expect(autoMapCheck.checked).toBe(true)

    const repoCheck = host.querySelector<HTMLInputElement>('[data-testid="tgh-repo-picker"] input[type="checkbox"]')!
    await act(async () => repoCheck.click())
    await act(async () => {
      byTestId('tgh-repos-save')!.click()
      await new Promise((r) => setTimeout(r, 25))
    })

    const postCall = fetchSpy.mock.calls.find((c) => c[0] === '/runtime/task-connections' && c[1]?.method === 'POST')
    expect(postCall).toBeDefined()
    expect(JSON.parse(String(postCall![1]!.body))).toMatchObject({
      project: 3,
      autoImport: 'open',
      autoMapLogin: true,
      repos: [{ fullName: 'studio/game', repoId: 77 }],
    })
    expect(byTestId('setup-github-repo-note')?.textContent).toContain('3 imported')
    expect(byTestId('setup-github-sync-now')).not.toBeNull()
  })

  it('shellSyncLines reports connectionAttention and importable issues cleanly', () => {
    const lines = shellSyncLines({
      unsent: 0,
      conflict: 0,
      remoteMissing: 0,
      pendingCreate: 0,
      queuedResend: 0,
      importable: 5,
      connectionAttention: 'needs-signin',
    })
    expect(lines).toEqual([
      { key: 'attention', text: 'GitHub sign-in needed for issue sync', href: '/settings#h-gh' },
      { key: 'importable', text: '5 GitHub issues ready to import', href: '/tasks' },
    ])
  })

  it('formatSyncOutcome distinguishes 0-repo connect (undefined) from running sync (null) and surfaces sync errors', () => {
    expect(formatSyncOutcome(undefined, 'Connected GitHub.')).toEqual({ text: 'Connected GitHub.', bad: false })
    expect(formatSyncOutcome(undefined, 'Saved.', 2)).toEqual({ text: 'Saved. 2 imported into Tasks.', bad: false })
    expect(formatSyncOutcome(null, 'Synced:')).toEqual({ text: 'A sync is already running.', bad: false })
    expect(formatSyncOutcome({ state: 'error', error: 'network' }, 'Connected:')).toEqual({
      text: 'Connected: Could not read issues from GitHub.',
      bad: true,
    })
    expect(formatSyncOutcome(undefined, 'Saved.', 0, 'Sync busy')).toEqual({ text: 'Saved. Sync busy', bad: true })
  })

  it('TasksSyncBar scopes quick-import button to openCount and sends state=open', async () => {
    const conn = {
      id: 10,
      project: 6,
      accountId: 'github-app:default',
      repos: [{ fullName: 'studio/game', repoId: 44, sync: { lastSyncedAt: '2026-12-17T00:00:00Z', error: null, unread: false } }],
      pollSec: 300,
      loginMap: [],
      state: 'idle',
      lastPolledAt: '2026-12-17T00:00:00Z',
      lastError: null,
      autoImport: 'off',
      importable: { count: 405, openCount: 5, capped: false, byRepo: { 'studio/game': 405 }, openByRepo: { 'studio/game': 5 } },
    }
    const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/git/github/status')) {
        return new Response(JSON.stringify({ available: true, configured: true, signedIn: true, login: 'dev' }), { status: 200 })
      }
      if (url === '/runtime/task-connections?project=6') {
        return new Response(JSON.stringify({ connections: [conn], suggestedRepos: [] }), { status: 200 })
      }
      if (url === '/runtime/task-connections/10/import' && init?.method === 'POST') {
        return new Response(JSON.stringify({ count: 5, created: 5, skippedLinked: 0, capped: false, first: [] }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    await mount(React.createElement(TasksSyncBar, { projectId: 6 }))
    expect(byTestId('tasks-import-now')?.textContent).toBe('Import 5 issues')
    await act(async () => {
      byTestId('tasks-import-now')!.click()
      await new Promise((r) => setTimeout(r, 25))
    })
    const impCall = fetchSpy.mock.calls.find((c) => c[0] === '/runtime/task-connections/10/import')
    expect(impCall).toBeDefined()
    expect(JSON.parse(String(impCall![1]!.body))).toEqual({ filter: { state: 'open' }, dryRun: false })
  })

  it('GithubServicePanel commits pending checked repos via commitPendingRef on wizard Next', async () => {
    const connAfter = {
      id: 14,
      project: 4,
      accountId: 'github-app:default',
      repos: [{ fullName: 'studio/wizard', repoId: 88 }],
      pollSec: 300,
      loginMap: [],
      state: 'idle',
      lastPolledAt: '2026-12-17T00:00:00Z',
      lastError: null,
      autoImport: 'open',
      importable: { count: 0, openCount: 0, capped: false, byRepo: {}, openByRepo: {} },
    }
    const fetchSpy = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/git/github/status')) {
        return new Response(JSON.stringify({ available: true, configured: true, signedIn: true, login: 'wiz' }), { status: 200 })
      }
      if (url === '/runtime/task-connections?project=4') {
        return new Response(JSON.stringify({ connections: [], suggestedRepos: [] }), { status: 200 })
      }
      if (url.startsWith('/runtime/task-connections/repos')) {
        return new Response(JSON.stringify({ repos: [{ fullName: 'studio/wizard', repoId: 88 }] }), { status: 200 })
      }
      if (url === '/runtime/task-connections' && init?.method === 'POST') {
        return new Response(JSON.stringify({ connection: connAfter, added: ['studio/wizard'], sync: { state: 'idle', items: 1, tasksChanged: 0, tasksImported: 1 } }), { status: 201 })
      }
      return new Response('{}', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const summarySpy = vi.fn()
    const commitPendingRef: React.MutableRefObject<(() => Promise<boolean>) | null> = { current: null }
    await mount(React.createElement(GithubServicePanel, { projectId: 4, projectName: 'Nova', onSummaryChange: summarySpy, commitPendingRef }))
    summarySpy.mockClear()
    const repoCheck = host.querySelector<HTMLInputElement>('[data-testid="tgh-repo-picker"] input[type="checkbox"]')!
    await act(async () => repoCheck.click())
    expect(commitPendingRef.current).not.toBeNull()
    let saved = false
    await act(async () => {
      saved = await commitPendingRef.current!()
    })
    expect(saved).toBe(true)
    expect(fetchSpy.mock.calls.some((c) => c[0] === '/runtime/task-connections' && c[1]?.method === 'POST')).toBe(true)
    expect(summarySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        repos: ['studio/wizard'],
        autoImport: 'open',
        importedCount: 1,
      }),
    )
  })

  it('RepoPicker commitRef skips unchanged edits and saves clearing all chosen repos', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ repos: [{ fullName: 'org/alpha', repoId: 1 }] }), { status: 200 })),
    )
    const onSave = vi.fn(async () => undefined)
    const commitRef: React.MutableRefObject<(() => Promise<boolean>) | null> = { current: null }
    await mount(
      React.createElement(RepoPicker, {
        chosen: [{ fullName: 'org/alpha', repoId: 1 }],
        saveLabel: 'Save repos',
        onSave,
        commitRef,
      }),
    )
    let ok = false
    await act(async () => {
      ok = await commitRef.current!()
    })
    expect(ok).toBe(true)
    expect(onSave).not.toHaveBeenCalled()

    const cb = host.querySelector<HTMLInputElement>('[data-testid="tgh-repo-picker"] input[type="checkbox"]')!
    await act(async () => cb.click())
    await act(async () => {
      ok = await commitRef.current!()
    })
    expect(ok).toBe(true)
    expect(onSave).toHaveBeenCalledWith([])
  })
})
