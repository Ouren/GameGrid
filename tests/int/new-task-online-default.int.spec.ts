// @vitest-environment jsdom
/**
 * Task 3 (UI): Online-first default on the New task card & project default-repo setting.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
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
  return { usePrefs: () => ({ prefs: DEFAULT_PREFS, set: () => {} }) }
})

import { NewTask } from '@/components/app/TaskList'
import { TaskGithubSettings } from '@/components/tasks/github/TaskGithubSettings'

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

const setInput = async (el: HTMLInputElement | HTMLSelectElement, value: string) => {
  await act(async () => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    const desc = Object.getOwnPropertyDescriptor(proto, 'value')
    desc?.set?.call(el, value)
    el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
  })
}

const submitForm = async () => {
  await act(async () => {
    document.querySelector<HTMLFormElement>('[data-testid="task-form"]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  await act(async () => void (await new Promise((r) => setTimeout(r, 0))))
}

describe('NewTask online-first default', () => {
  it('checks Create on GitHub by default when project has a default target and calls tracker/send after local save', async () => {
    const calls: { url: string; method?: string; body?: unknown }[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (url === '/api/tasks') return new Response(JSON.stringify({ doc: { id: 42, title: 'Fix jump' } }), { status: 201 })
      if (url === '/runtime/tasks/42/tracker/send') return new Response(JSON.stringify({ kind: 'sent', sent: ['title'], held: [] }), { status: 200 })
      return new Response(JSON.stringify({}), { status: 200 })
    })

    await mount(
      React.createElement(NewTask, {
        projectId: 1,
        assets: [],
        versions: [],
        defs: [],
        createTarget: { connectionId: 9, kind: 'github', repo: 'studio/game' },
      }),
    )

    const cb = document.querySelector<HTMLInputElement>('[data-testid="task-create-online"]')
    expect(cb).not.toBeNull()
    expect(cb!.checked).toBe(true)
    expect(document.body.textContent).toContain('Create on GitHub (studio/game)')

    await setInput(document.querySelector<HTMLInputElement>('[data-testid="task-title"]')!, 'Fix jump')
    await submitForm()

    expect(calls.map((c) => c.url)).toEqual(['/api/tasks', '/runtime/tasks/42/tracker/send'])
    expect(calls[1]!.body).toEqual({ repo: 'studio/game', anyway: false })
    expect(document.querySelector('[data-testid="task-error"]')).toBeNull()
  })

  it('keeps local task quietly with no error alert when tracker/send returns offline not-sent', async () => {
    let changedEvents = 0
    window.addEventListener('gg:tasks-changed', () => changedEvents++)
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/api/tasks') return new Response(JSON.stringify({ doc: { id: 43, title: 'Offline task' } }), { status: 201 })
      if (url === '/runtime/tasks/43/tracker/send') return new Response(JSON.stringify({ kind: 'not-sent', reason: 'offline' }), { status: 200 })
      return new Response(JSON.stringify({}), { status: 200 })
    })

    await mount(
      React.createElement(NewTask, {
        projectId: 1,
        assets: [],
        versions: [],
        defs: [],
        createTarget: { connectionId: 9, kind: 'github', repo: 'studio/game' },
      }),
    )

    await setInput(document.querySelector<HTMLInputElement>('[data-testid="task-title"]')!, 'Offline task')
    await submitForm()

    expect(changedEvents).toBe(1)
    expect(document.querySelector('[data-testid="task-error"]')).toBeNull()
  })

  it('shows a repo picker and disables Add until a repo is chosen when multiple two-way repos exist with no default', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      if (url === '/api/tasks') return new Response(JSON.stringify({ doc: { id: 44, title: 'Pick repo' } }), { status: 201 })
      return new Response(JSON.stringify({ kind: 'sent', sent: ['title'], held: [] }), { status: 200 })
    })

    await mount(
      React.createElement(NewTask, {
        projectId: 1,
        assets: [],
        versions: [],
        defs: [],
        createTarget: null,
        availableTargets: [
          { connectionId: 9, kind: 'github', repo: 'studio/game' },
          { connectionId: 9, kind: 'github', repo: 'studio/tools' },
        ],
      }),
    )

    await setInput(document.querySelector<HTMLInputElement>('[data-testid="task-title"]')!, 'Pick repo')
    const btn = document.querySelector<HTMLButtonElement>('[data-testid="task-create"]')!
    expect(btn.disabled).toBe(true)

    const select = document.querySelector<HTMLSelectElement>('[data-testid="task-create-repo"]')!
    expect(select).not.toBeNull()
    await setInput(select, 'studio/tools')
    expect(btn.disabled).toBe(false)

    await submitForm()
    expect(calls).toEqual(['/api/tasks', '/runtime/tasks/44/tracker/send'])
  })

  it('renders no online checkbox when project has no two-way tracker connection', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url)
      return new Response(JSON.stringify({ doc: { id: 45, title: 'Pure local' } }), { status: 201 })
    })

    await mount(
      React.createElement(NewTask, {
        projectId: 1,
        assets: [],
        versions: [],
        defs: [],
        createTarget: null,
        availableTargets: [],
      }),
    )

    expect(document.querySelector('[data-testid="task-create-online"]')).toBeNull()
    await setInput(document.querySelector<HTMLInputElement>('[data-testid="task-title"]')!, 'Pure local')
    await submitForm()
    expect(calls).toEqual(['/api/tasks'])
  })

  it('allows setting and saving the project default repository in TaskGithubSettings', async () => {
    const patches: { url: string; body: unknown }[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/runtime/task-connections?project=1') {
        return new Response(
          JSON.stringify({
            connections: [
              {
                id: 5,
                project: 1,
                accountId: 'default',
                mode: 'two-way',
                provider: 'github',
                repos: [
                  { repoId: 1, fullName: 'studio/game' },
                  { repoId: 2, fullName: 'studio/tools' },
                ],
                pollSec: 300,
                loginMap: [],
                state: 'idle',
                lastPolledAt: null,
                lastError: null,
              },
            ],
            defaultConnection: 5,
            defaultRepo: 'studio/game',
          }),
          { status: 200 },
        )
      }
      if (url === '/api/projects/1' && init?.method === 'PATCH') {
        patches.push({ url, body: JSON.parse(String(init.body)) })
        return new Response(JSON.stringify({ doc: { id: 1, defaultConnection: 5, defaultRepo: 'studio/tools' } }), { status: 200 })
      }
      return new Response(JSON.stringify({ signedIn: true, account: 'dev', accounts: [] }), { status: 200 })
    })

    await mount(React.createElement(TaskGithubSettings, { projectId: 1, projectName: 'Demo' }))
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))))

    const sel = document.querySelector<HTMLSelectElement>('[data-testid="tgh-default-repo"]')!
    expect(sel).not.toBeNull()
    expect(sel.value).toBe('studio/game')
    await setInput(sel, 'studio/tools')
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))))

    expect(patches).toEqual([{ url: '/api/projects/1', body: { defaultConnection: 5, defaultRepo: 'studio/tools' } }])
  })
})
