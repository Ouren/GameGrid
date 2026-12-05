// @vitest-environment jsdom
/**
 * UI and view tests for GitHub 1.2 milestone writes (Wave 5B):
 *  - pure `milestoneWriteView` helpers (`planMilestoneSendView`, result formatting, `localOnlyMilestoneText`, `armTrackerWrite`)
 *  - `MilestoneSyncControl`: GameGrid-only create (repo picker + Send), synced milestone multi-repo update checkboxes, and uncertain-create recovery (`already-sent` vs `retry`)
 *  - `MilestoneDeleteControl`: 3-way choice (`local-only`, `remote-only`, `also-remote` keeping local when cancelled/conflicted) + `Escape` focus return + purely local delete
 *  - `FieldNote` + `LocalOnlyMilestoneNotice`: task-page `"Send milestone to <tracker> first"` prompt, disabled state, and arm + send + refresh flow
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { FieldNote } from '@/components/tasks/sync/FieldNote'
import { MilestoneDeleteControl, MilestoneSyncControl } from '@/components/tasks/sync/MilestoneSyncActions'
import {
  armTrackerWrite,
  localOnlyMilestoneText,
  milestoneDeleteResultText,
  milestoneSendResultText,
  planMilestoneSendView,
} from '@/components/tasks/sync/milestoneWriteView'

const refresh = vi.fn()
const push = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh, push }),
}))

const calls: { url: string; method: string; body: unknown }[] = []
let route: (url: string, init?: RequestInit) => Response
let armedCount = 0

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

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
    calls.push({
      url: String(url),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    return route(String(url), init)
  }) as typeof fetch
})

let root: Root
let box: HTMLDivElement

beforeEach(() => {
  calls.length = 0
  armedCount = 0
  refresh.mockReset()
  push.mockReset()
  ;(window as unknown as { gamegrid?: unknown }).gamegrid = {
    armGithubSend: async () => {
      armedCount++
      return { ok: true }
    },
  }
  route = () => json({ ok: true })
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
const all = (tid: string): HTMLElement[] =>
  Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${tid}"]`))
const click = async (el: HTMLElement) => {
  await act(async () => {
    el.click()
  })
  await wait()
}

describe('milestoneWriteView pure helpers', () => {
  it('plans create vs multi-repo update targets, formats outcomes, and arms both preload names', async () => {
    const createPlan = planMilestoneSendView(undefined, [
      'example-owner/repo-a',
      'example-owner/repo-b',
    ])
    expect(createPlan).toMatchObject({
      mode: 'create',
      createRepos: ['example-owner/repo-a', 'example-owner/repo-b'],
      extraRepos: [],
    })

    const updatePlan = planMilestoneSendView(
      {
        source: { repo: 'example-owner/repo-a', number: 4, counts: null, readAt: '2026-12-05T10:00:00Z' },
        repos: ['example-owner/repo-a'],
        gone: false,
        clashes: [],
        fields: { title: { state: 'local', local: 'Beta 2', remote: 'Beta' } },
      },
      ['example-owner/repo-a', 'example-owner/repo-b'],
    )
    expect(updatePlan).toMatchObject({
      mode: 'update',
      sourceRepo: 'example-owner/repo-a',
      sourceGranted: true,
      changedFields: ['title'],
      extraRepos: [{ repo: 'example-owner/repo-b', existsThere: false }],
    })

    expect(
      milestoneSendResultText(
        { kind: 'sent', results: [{ repo: 'example-owner/repo-a', kind: 'sent', action: 'created', number: 7 }] },
        'GitHub',
      ),
    ).toEqual({ text: 'Created milestone #7 on GitHub.', bad: false })

    expect(
      milestoneDeleteResultText(
        { ok: false, deletedLocal: false, results: [], reason: 'cancelled' },
        'GitHub',
      ),
    ).toEqual({ text: 'Cancelled — milestone was kept.', bad: false })

    expect(
      localOnlyMilestoneText(
        { id: 5, title: 'Vertical Slice', repo: 'example-owner/example-repo', canSend: true },
        'GitHub',
      ),
    ).toBe(
      'Milestone “Vertical Slice” exists only in GameGrid — send it to GitHub first before attaching it to this issue.',
    )

    // Supports fallback to armGithubWrite if armGithubSend is absent
    ;(window as unknown as { gamegrid?: unknown }).gamegrid = {
      armGithubWrite: async () => ({ ok: true as const }),
    }
    expect(await armTrackerWrite()).toEqual({ ok: true })
  })
})

describe('MilestoneSyncControl', () => {
  it('selects a repository and creates a GameGrid-only milestone on the tracker', async () => {
    route = () =>
      json({
        kind: 'sent',
        results: [{ repo: 'example-owner/repo-b', kind: 'sent', action: 'created', number: 3 }],
      })

    await mount(
      React.createElement(MilestoneSyncControl, {
        milestoneId: 12,
        trackerName: 'GitHub',
        view: undefined,
        canWrite: true,
        grantedRepos: ['example-owner/repo-a', 'example-owner/repo-b'],
      }),
    )

    const select = one('milestone-send-repo') as HTMLSelectElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(
        select,
        'example-owner/repo-b',
      )
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await wait()

    await click(one('milestone-send'))
    expect(armedCount).toBe(1)
    expect(calls.at(-1)).toEqual({
      url: '/runtime/milestones/12/send',
      method: 'POST',
      body: { repo: 'example-owner/repo-b' },
    })
    expect(one('milestone-send-status').textContent).toContain('Created milestone #3 on GitHub.')
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('sends unsent edits to sourceRepo by default and includes checked extra repositories', async () => {
    route = () =>
      json({
        kind: 'sent',
        results: [
          { repo: 'example-owner/repo-a', kind: 'sent', action: 'updated', number: 2 },
          { repo: 'example-owner/repo-b', kind: 'sent', action: 'created', number: 1 },
        ],
      })

    await mount(
      React.createElement(MilestoneSyncControl, {
        milestoneId: 15,
        trackerName: 'GitHub',
        view: {
          source: { repo: 'example-owner/repo-a', number: 2, counts: null, readAt: '2026-12-05T10:00:00Z' },
          repos: ['example-owner/repo-a'],
          gone: false,
          clashes: [],
          fields: { dueOn: { state: 'local', local: '2026-12-20', remote: '2026-12-15' } },
        },
        canWrite: true,
        grantedRepos: ['example-owner/repo-a', 'example-owner/repo-b'],
      }),
    )

    expect(one('milestone-send').textContent).toContain('Send changes to example-owner/repo-a')

    // Tick the second repo so both go out explicitly
    await click(one('milestone-extra-repo'))
    expect(one('milestone-send').textContent).toContain('Send changes (2 repositories)')

    await click(one('milestone-send'))
    expect(armedCount).toBe(1)
    expect(calls.at(-1)).toEqual({
      url: '/runtime/milestones/15/send',
      method: 'POST',
      body: { repos: ['example-owner/repo-a', 'example-owner/repo-b'] },
    })
    expect(refresh).toHaveBeenCalledTimes(1)
  })

  it('surfaces uncertain-create recovery with Already on <tracker> and armed Retry', async () => {
    route = () => json({ ok: true, matchedNumber: 9 })

    await mount(
      React.createElement(MilestoneSyncControl, {
        milestoneId: 18,
        trackerName: 'GitHub',
        view: {
          source: null,
          repos: [],
          gone: false,
          clashes: [],
          fields: {},
          unsureCreates: [{ repo: 'example-owner/repo-a', at: '2026-12-05T10:00:00Z' }],
        },
        canWrite: true,
        grantedRepos: ['example-owner/repo-a'],
      }),
    )

    expect(one('milestone-unsure-box').textContent).toContain('May already exist on example-owner/repo-a')
    await click(one('milestone-unsure-already'))
    expect(armedCount).toBe(0)
    expect(calls.at(-1)).toEqual({
      url: '/runtime/milestones/18/resolve-unsure',
      method: 'POST',
      body: { repo: 'example-owner/repo-a', choice: 'already-sent' },
    })
    expect(one('milestone-send-status').textContent).toContain('#9')

    await click(one('milestone-unsure-retry'))
    expect(armedCount).toBe(1)
    expect(calls.at(-1)).toEqual({
      url: '/runtime/milestones/18/resolve-unsure',
      method: 'POST',
      body: { repo: 'example-owner/repo-a', choice: 'retry' },
    })
  })
})

describe('MilestoneDeleteControl', () => {
  it('offers local-only, remote-only, and also-remote choices for synced milestones and keeps local on cancel/conflict', async () => {
    let deleteAnswer = {
      ok: false,
      deletedLocal: false,
      results: [{ repo: 'example-owner/repo-a', kind: 'conflict' as const }],
    }
    route = () => json(deleteAnswer)

    await mount(
      React.createElement(MilestoneDeleteControl, {
        milestoneId: 21,
        title: 'Alpha',
        trackerName: 'GitHub',
        syncedRepos: ['example-owner/repo-a'],
        canWrite: true,
        grantedRepos: ['example-owner/repo-a'],
      }),
    )

    await click(one('milestone-delete'))
    const panel = one('milestone-delete-ask')
    expect(document.activeElement).toBe(panel)
    expect(one('milestone-delete-local').textContent).toBe('Delete here only')
    expect(one('milestone-delete-remote').textContent).toBe('Remove from GitHub (keep here)')
    expect(one('milestone-delete-both').textContent).toBe('Delete here and on GitHub')

    // Escape closes and returns focus to opener
    await act(async () => {
      panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await wait()
    expect(all('milestone-delete-ask')).toHaveLength(0)
    expect(document.activeElement).toBe(one('milestone-delete'))

    // Reopen and test conflict on also-remote: does NOT navigate away; keeps milestone
    await click(one('milestone-delete'))
    await click(one('milestone-delete-both'))
    expect(armedCount).toBe(1)
    expect(calls.at(-1)).toEqual({
      url: '/runtime/milestones/21/delete',
      method: 'POST',
      body: { choice: 'also-remote', repos: ['example-owner/repo-a'] },
    })
    expect(push).not.toHaveBeenCalled()
    expect(one('milestone-delete-status').textContent).toContain('Kept in GameGrid.')

    // Reopen and test successful also-remote: navigates to /milestones
    deleteAnswer = {
      ok: true,
      deletedLocal: true,
      results: [{ repo: 'example-owner/repo-a', kind: 'sent' as never, action: 'deleted' as never, number: 1 } as never],
    }
    await click(one('milestone-delete'))
    await click(one('milestone-delete-both'))
    expect(push).toHaveBeenCalledWith('/milestones')
  })
})

describe('FieldNote localOnlyMilestone Send-first prompt', () => {
  it('disables Send milestone first with reason when !canSend, and arms + posts + refreshes when canSend', async () => {
    let sentCallbackCount = 0
    route = () =>
      json({
        kind: 'sent',
        results: [{ repo: 'example-owner/repo-a', kind: 'sent', action: 'created', number: 5 }],
      })

    // Disabled state (!canSend)
    await mount(
      React.createElement(FieldNote, {
        field: 'milestone',
        label: 'Milestone',
        sync: { state: 'local', note: 'only-here' },
        trackerName: 'GitHub',
        localOnlyMilestone: {
          id: 33,
          title: 'Vertical Slice',
          repo: 'example-owner/repo-a',
          canSend: false,
        },
      }),
    )
    expect(one('local-only-milestone-text').textContent).toContain(
      'Milestone “Vertical Slice” exists only in GameGrid — send it to GitHub first before attaching it to this issue.',
    )
    expect((one('send-milestone-first') as HTMLButtonElement).disabled).toBe(true)
    expect(one('send-milestone-disabled-reason').textContent).toContain('Settings, Connections')

    // Enabled state (canSend: true)
    await mount(
      React.createElement(FieldNote, {
        field: 'milestone',
        label: 'Milestone',
        sync: { state: 'local', note: 'only-here' },
        trackerName: 'GitHub',
        localOnlyMilestone: {
          id: 33,
          title: 'Vertical Slice',
          repo: 'example-owner/repo-a',
          canSend: true,
        },
        onMilestoneSent: () => {
          sentCallbackCount++
        },
      }),
    )
    const btn = one('send-milestone-first') as HTMLButtonElement
    expect(btn.disabled).toBe(false)
    await click(btn)
    expect(armedCount).toBe(1)
    expect(calls.at(-1)).toEqual({
      url: '/runtime/milestones/33/send',
      method: 'POST',
      body: { repo: 'example-owner/repo-a' },
    })
    expect(sentCallbackCount).toBe(1)
  })
})
