// @vitest-environment jsdom
/**
 * Plan 3, Task 3 (UI): RepoLabelPicker suggests connected repository labels with plain-text names + swatches,
 * creates/ticks local project labels on pick, and reloads with refresh=1 when a Send returns label-gone.
 */
import { MantineProvider } from '@mantine/core'
import React, { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/tasks',
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('@/prefs/PrefsProvider', async () => {
  const { DEFAULT_PREFS } = await import('@/prefs/schema')
  return { usePrefs: () => ({ prefs: { ...DEFAULT_PREFS, taskForm: { moreOpen: true } }, set: () => {} }) }
})

import { NewTask } from '@/components/app/TaskList'
import { SendDock, TaskSyncProvider } from '@/components/tasks/sync/TaskSync'
import { RepoLabelPicker } from '@/components/tasks/tracker/RepoLabelPicker'

let root: Root

beforeAll(() => {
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
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const mount = (node: React.ReactElement) =>
  act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node)))

describe('RepoLabelPicker & label-gone reload', () => {
  it('lists repo labels as plain text with swatches, ticks/creates project labels, and reloads on label-gone', async () => {
    let repoLabels = [
      { name: '<b>bug</b>', color: 'd73a4a' },
      { name: 'art', color: '0075ca' },
      { name: 'stale-label', color: 'cccccc' },
    ]
    const seenUrls: string[] = []
    const createdBodies: unknown[] = []

    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      seenUrls.push(url)
      if (url.startsWith('/runtime/tasks/7/tracker/labels')) {
        return new Response(
          JSON.stringify({
            labels: repoLabels,
            repo: 'example-owner/example-repo',
            capabilities: { labels: 'apply' },
          }),
          { status: 200 },
        )
      }
      if (url === '/runtime/tasks/7/tracker') {
        return new Response(
          JSON.stringify({
            link: { syncState: 'linked', linkedAt: '2026-12-05T00:00:00Z', lastSyncedAt: '2026-12-05T00:00:00Z', lastError: null, connection: 1 },
            item: { repo: 'example-owner/example-repo', number: 5, kind: 'issue', state: 'open', title: 'Task 7', url: 'https://github.com/example-owner/example-repo/issues/5', labels: [], assignees: [], milestone: null, missing: false, body: null },
            pulls: [],
            commits: [],
            willClose: [],
            sync: {
              tracker: { kind: 'github', name: 'GitHub', itemNoun: 'issue', containerNoun: 'repository', capabilities: { customFields: true, milestones: true, labels: 'apply', assignees: true, comments: false, pullRequests: true, stepStatus: true, selfHosted: false, maxBody: 65536 }, label: '#5', repo: 'example-owner/example-repo', number: 5, url: 'https://github.com/example-owner/example-repo/issues/5' },
              lastRead: '2026-12-05T00:00:00Z',
              reachable: true,
              fields: { labels: { local: [{ id: 10, name: 'stale-label' }], remote: [], state: 'changed' } },
              pending: ['labels'],
              held: [],
              conflicts: [],
              canSend: { ok: true },
            },
          }),
          { status: 200 },
        )
      }
      if (url === '/runtime/task-connections?project=1') {
        return new Response(JSON.stringify({ connections: [] }), { status: 200 })
      }
      if (url === '/api/task-labels' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        createdBodies.push(body)
        return new Response(JSON.stringify({ doc: { id: 99, name: body.name, color: body.color } }), { status: 201 })
      }
      if (url === '/runtime/tasks/7/tracker/send' && init?.method === 'POST') {
        // Simulate label deleted on GitHub before Send!
        repoLabels = [
          { name: '<b>bug</b>', color: 'd73a4a' },
          { name: 'art', color: '0075ca' },
        ]
        return new Response(JSON.stringify({ kind: 'not-sent', reason: 'label-gone', held: [] }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    function Harness() {
      const [labels, setLabels] = useState([{ id: 10, name: 'stale-label', color: '#cccccc' }])
      const [chosen, setChosen] = useState<number[]>([10])
      return React.createElement(
        TaskSyncProvider,
        { taskId: 7, projectId: 1 },
        React.createElement(RepoLabelPicker, {
          projectId: 1,
          taskId: 7,
          labels,
          chosen,
          onToggle: (id: number, checked: boolean) => setChosen((prev) => (checked ? [...prev, id] : prev.filter((x) => x !== id))),
          onMade: (l: { id: number; name: string; color: string }) => {
            setLabels((prev) => [...prev, l])
            setChosen((prev) => [...prev, l.id])
          },
        }),
        React.createElement(SendDock),
      )
    }

    await mount(React.createElement(Harness))
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))))

    const container = document.querySelector<HTMLElement>('[data-testid="repo-labels"]')!
    expect(container).not.toBeNull()
    // Hostile label name rendered strictly as text, never HTML
    expect(container.querySelector('b')).toBeNull()
    const chips = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid="repo-label"]'))
    expect(chips.map((c) => c.dataset.labelName)).toEqual(['<b>bug</b>', 'art', 'stale-label'])
    expect(chips[2]!.getAttribute('aria-pressed')).toBe('true')

    // Picking 'art' creates a local project label with #0075ca and ticks it
    await act(async () => chips[1]!.click())
    await act(async () => void (await new Promise((r) => setTimeout(r, 10))))
    expect(createdBodies).toEqual([{ project: 1, name: 'art', color: '#0075ca' }])
    expect(container.querySelector<HTMLButtonElement>('[data-label-name="art"]')!.getAttribute('aria-pressed')).toBe('true')

    // Pressing Send receives not-sent: 'label-gone' -> picker immediately reloads with refresh=1 and drops 'stale-label'
    const sendBtn = document.querySelector<HTMLButtonElement>('[data-testid="send-button"]')!
    await act(async () => sendBtn.click())
    await act(async () => void (await new Promise((r) => setTimeout(r, 30))))

    expect(seenUrls.some((u) => u.includes('/runtime/tasks/7/tracker/labels') && u.includes('refresh=1'))).toBe(true)
    const refreshedChips = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="repo-label"]'))
    expect(refreshedChips.map((c) => c.dataset.labelName)).toEqual(['<b>bug</b>', 'art'])
  })

  it('suggests repo labels inside NewTask (TaskForm) when a connection target exists', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.startsWith('/runtime/task-connections/9/labels')) {
        return new Response(
          JSON.stringify({
            labels: [{ name: 'shader', color: '5319e7' }],
            repo: 'example-owner/example-repo',
            capabilities: { labels: 'apply' },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({}), { status: 200 })
    })

    await mount(
      React.createElement(NewTask, {
        projectId: 1,
        assets: [],
        versions: [],
        labels: [],
        defs: [],
        createTarget: { connectionId: 9, kind: 'github', repo: 'example-owner/example-repo' },
      }),
    )
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))))

    const chip = document.querySelector<HTMLButtonElement>('[data-testid="repo-label"][data-label-name="shader"]')
    expect(chip).not.toBeNull()
  })
})
