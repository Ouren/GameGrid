// @vitest-environment jsdom
/**
 * Task 4: One TrackerCard on /tasks/[id] — fixed min-height skeleton, local side-by-side Create & Link,
 * linked status + badge + single Refresh button, missing issue wording, and tracker-neutral labels.
 * Wave 3A: linked, the card is a summary with a "Go to Send" link to SendDock (#gg-send), never a second Send button.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}))

vi.mock('@/components/tasks/sync/TaskSync', () => ({
  useTaskSync: () => state.value,
}))

import { TrackerCard } from '@/components/tasks/tracker/TrackerCard'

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

describe('TrackerCard', () => {
  it('renders a fixed-height skeleton while loading so it avoids layout shift', async () => {
    state.value = { data: undefined, connections: [], sync: null, view: null }
    await mount(React.createElement(TrackerCard, { taskId: 1, profiles: [] }))
    const card = document.querySelector<HTMLElement>('[data-testid="tracker-card"]')!
    expect(card).not.toBeNull()
    expect(card.getAttribute('aria-busy')).toBe('true')
    expect(card.style.minHeight).toBe('88px')
    expect(document.querySelector('[data-testid="tracker-card-skeleton"]')).not.toBeNull()
  })

  it('shows Create and Link side by side for a local task in a connected project', async () => {
    const send = vi.fn(async () => {})
    state.value = {
      data: { link: null, item: null, pulls: [], commits: [], willClose: [] },
      connections: [{ id: 1, project: 1, accountId: 'a', provider: 'github', repos: [{ repoId: 1, fullName: 'studio/game' }], pollSec: 300, loginMap: [], state: 'idle', lastPolledAt: null, lastError: null }],
      sync: { tracker: null, lastRead: null, reachable: true, fields: {}, pending: ['title'], held: [], conflicts: [], canSend: { ok: true }, create: { repos: ['studio/game'], pending: null } },
      view: { tracker: 'studio/game', trackerKind: 'github', trackerName: 'GitHub', itemNoun: 'issue', linked: false, online: true, phase: 'idle', pending: ['title'], conflicts: [] },
      repos: ['studio/game'],
      repo: 'studio/game',
      setRepo: () => {},
      createPending: null,
      waiting: false,
      send,
      reload: async () => {},
    }

    await mount(React.createElement(TrackerCard, { taskId: 1, profiles: [{ id: 1, name: 'Ada' }] }))
    expect(document.querySelector('[data-testid="tgh-panel"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="tracker-create-panel"]')).not.toBeNull()
    expect(document.querySelector('[data-testid="tgh-link-form"]')).not.toBeNull()
    const createBtn = document.querySelector<HTMLButtonElement>('[data-testid="tracker-card-create"]')!
    expect(createBtn.textContent).toContain('Create on GitHub')
    await act(async () => createBtn.click())
    expect(send).toHaveBeenCalledWith(false)
  })

  it('renders SyncBadge, linked details, Unlink and exactly one Refresh button for a linked task', async () => {
    state.value = {
      data: {
        link: { syncState: 'linked', linkedAt: '2026-12-01T10:00:00Z', lastSyncedAt: '2026-12-04T10:00:00Z', lastError: null, connection: 1 },
        item: { repo: 'example-owner/example-repo', number: 12, kind: 'issue', state: 'open', title: 'Walk cycle', url: 'https://github.com/example-owner/example-repo/issues/12', labels: [], assignees: [], milestone: null, missing: false, body: null },
        pulls: [{ repo: 'example-owner/example-repo', number: 19, title: 'Fix foot', state: 'open', url: 'https://github.com/example-owner/example-repo/pull/19', closes: true }],
        commits: [{ oid: 'abc12345', subject: 'Smooth step', authorName: 'Ada', authoredAt: '2026-12-04T09:00:00Z', closes: false }],
        willClose: [],
      },
      connections: [],
      sync: {
        tracker: { kind: 'github', name: 'GitHub', itemNoun: 'issue', containerNoun: 'repository', capabilities: { customFields: true, milestones: true, labels: 'apply', assignees: true, comments: false, pullRequests: true, stepStatus: true, selfHosted: false, maxBody: 65536 }, label: '#12', repo: 'example-owner/example-repo', number: 12, url: 'https://github.com/example-owner/example-repo/issues/12' },
        lastRead: '2026-12-04T10:00:00Z',
        reachable: true,
        fields: {},
        pending: ['title'],
        held: [],
        conflicts: [],
        canSend: { ok: true },
      },
      view: { tracker: 'example-owner/example-repo', trackerKind: 'github', trackerName: 'GitHub', itemNoun: 'issue', linked: true, online: true, phase: 'idle', pending: ['title'], conflicts: [] },
      repos: [],
      repo: '',
      setRepo: () => {},
      createPending: null,
      waiting: false,
      send: async () => {},
      reload: async () => {},
    }

    await mount(React.createElement(TrackerCard, { taskId: 1, profiles: [] }))
    expect(document.querySelectorAll('[data-testid="tracker-refresh"]')).toHaveLength(1)
    expect(document.querySelector('[data-testid="sync-badge"]')?.textContent).toContain('#12 · Not sent')
    expect(document.querySelector('[data-testid="tgh-issue-state"]')?.textContent).toContain('Issue open')
    expect(document.querySelector('[data-testid="tgh-pulls"]')?.textContent).toContain('example-owner/example-repo#19')
    expect(document.querySelector('[data-testid="tgh-commits"]')?.textContent).toContain('Smooth step')
    expect(document.querySelector('[data-testid="tgh-unlink"]')?.textContent).toContain('Unlink from GitHub')
    // Summary only: no second Send button; a link points at the one SendDock button instead.
    expect(document.querySelector('[data-testid="tracker-card-send"]')).toBeNull()
    const go = document.querySelector<HTMLAnchorElement>('[data-testid="skip-to-send"]')!
    expect(go).not.toBeNull()
    expect(go.getAttribute('href')).toBe('#gg-send')
    expect(go.textContent).toBe('Go to Send (1 change)')
  })

  it('the Go to Send link focuses the SendDock button and never sends by itself', async () => {
    const send = vi.fn(async () => {})
    state.value = {
      data: {
        link: { syncState: 'linked', linkedAt: '2026-12-01T10:00:00Z', lastSyncedAt: null, lastError: null, connection: 1 },
        item: { repo: 'example-owner/example-repo', number: 3, kind: 'issue', state: 'open', title: 'Jump', url: 'https://github.com/example-owner/example-repo/issues/3', labels: [], assignees: [], milestone: null, missing: false, body: null },
        pulls: [],
        commits: [],
        willClose: [],
      },
      connections: [],
      sync: { tracker: null, lastRead: null, reachable: true, fields: {}, pending: [], held: [], conflicts: ['title'], canSend: { ok: true } },
      view: { tracker: 'example-owner/example-repo', trackerKind: 'github', trackerName: 'GitHub', itemNoun: 'issue', linked: true, online: true, phase: 'idle', pending: [], conflicts: ['title'] },
      repos: [],
      repo: '',
      setRepo: () => {},
      createPending: null,
      waiting: false,
      send,
      reload: async () => {},
    }
    await mount(React.createElement(TrackerCard, { taskId: 1, profiles: [] }))
    const dockButton = document.createElement('button')
    dockButton.id = 'gg-send'
    dockButton.scrollIntoView = vi.fn()
    document.body.appendChild(dockButton)
    const go = document.querySelector<HTMLAnchorElement>('[data-testid="skip-to-send"]')!
    expect(go.textContent).toBe('Go to Send to review the conflict')
    await act(async () => go.click())
    expect(document.activeElement).toBe(dockButton)
    expect(send).not.toHaveBeenCalled()
  })

  it('shows no Go to Send link when the linked task is up to date', async () => {
    state.value = {
      data: {
        link: { syncState: 'linked', linkedAt: '2026-12-01T10:00:00Z', lastSyncedAt: null, lastError: null, connection: 1 },
        item: { repo: 'studio/game', number: 3, kind: 'issue', state: 'open', title: 'Jump', url: '', labels: [], assignees: [], milestone: null, missing: false, body: null },
        pulls: [],
        commits: [],
        willClose: [],
      },
      connections: [],
      sync: null,
      view: { tracker: 'studio/game', trackerKind: 'github', trackerName: 'GitHub', itemNoun: 'issue', linked: true, online: true, phase: 'idle', pending: [], conflicts: [] },
      repos: [],
      repo: '',
      setRepo: () => {},
      createPending: null,
      waiting: false,
      send: async () => {},
      reload: async () => {},
    }
    await mount(React.createElement(TrackerCard, { taskId: 1, profiles: [] }))
    expect(document.querySelector('[data-testid="skip-to-send"]')).toBeNull()
    expect(document.querySelector('[data-testid="tracker-card-send"]')).toBeNull()
  })

  it('keeps the MayExist recovery on an unlinked task: Create anyway only behind it, never while waiting', async () => {
    const base = {
      data: { link: null, item: null, pulls: [], commits: [], willClose: [] },
      connections: [{ id: 1, project: 1, accountId: 'a', provider: 'github', repos: [{ repoId: 1, fullName: 'example-owner/example-repo' }], pollSec: 300, loginMap: [], state: 'idle', lastPolledAt: null, lastError: null }],
      sync: null,
      view: { tracker: 'example-owner/example-repo', trackerKind: 'github', trackerName: 'GitHub', itemNoun: 'issue', linked: false, online: true, phase: 'idle', pending: [], conflicts: [] },
      repos: ['example-owner/example-repo'],
      repo: 'example-owner/example-repo',
      setRepo: () => {},
      createPending: { repo: 'example-owner/example-repo', at: '2026-12-05T10:00:00Z', issuesUrl: 'https://github.com/example-owner/example-repo/issues' },
      send: async () => {},
      reload: async () => {},
    }
    state.value = { ...base, waiting: true }
    await mount(React.createElement(TrackerCard, { taskId: 1, profiles: [] }))
    expect(document.body.textContent).not.toContain('Create anyway')

    state.value = { ...base, waiting: false }
    await mount(React.createElement(TrackerCard, { taskId: 1, profiles: [] }))
    expect(document.querySelector('[data-testid="tracker-card-create"]')).toBeNull()
    expect(document.querySelector('[data-testid="skip-to-send"]')).toBeNull()
    expect(document.body.textContent).toContain('Create anyway')
  })

  it('uses describeTracker name and noun for non-GitHub trackers without hardcoding GitHub', async () => {
    state.value = {
      data: {
        link: { syncState: 'remote-missing', linkedAt: '2026-12-01T10:00:00Z', lastSyncedAt: null, lastError: null, connection: 2 },
        item: { repo: 'group/game', number: 7, kind: 'issue', state: 'open', title: 'Shader bug', url: 'https://gitlab.com/group/game/-/issues/7', labels: [], assignees: [], milestone: null, missing: true, body: null },
        pulls: [],
        commits: [],
        willClose: [],
      },
      connections: [],
      sync: {
        tracker: { kind: 'gitlab', name: 'GitLab', itemNoun: 'issue', containerNoun: 'project', capabilities: { customFields: false, milestones: true, labels: 'apply', assignees: true, comments: false, pullRequests: false, stepStatus: false, selfHosted: true, maxBody: 65536 }, label: '#7', repo: 'group/game', number: 7, url: 'https://gitlab.com/group/game/-/issues/7' },
        lastRead: null,
        reachable: true,
        fields: {},
        pending: [],
        held: [],
        conflicts: [],
        canSend: { ok: true },
      },
      view: null,
      repos: [],
      repo: '',
      setRepo: () => {},
      createPending: null,
      waiting: false,
      send: async () => {},
      reload: async () => {},
    }

    await mount(React.createElement(TrackerCard, { taskId: 2, profiles: [] }))
    expect(document.querySelector('[data-testid="sync-badge"]')?.textContent).toContain('#7 · Gone on GitLab')
    expect(document.querySelector('[data-testid="tgh-link-state"]')?.textContent).toContain('Missing on GitLab')
    expect(document.querySelector('[data-testid="tgh-unlink"]')?.textContent).toBe('Unlink from GitLab')
  })

  it('renders Pull requests with state, review, checks, Not available, waitingUntil, plain-text titles, and queuedResend copy', async () => {
    const waitIso = '2026-12-05T15:30:00.000Z'
    state.value = {
      data: {
        link: { syncState: 'linked', linkedAt: '2026-12-01T10:00:00Z', lastSyncedAt: '2026-12-05T10:00:00Z', lastError: null, connection: 1 },
        item: { repo: 'example-owner/example-repo', number: 12, kind: 'issue', state: 'open', title: 'Boss animation', url: 'https://github.com/example-owner/example-repo/issues/12', labels: [], assignees: [], milestone: null, missing: false, body: null },
        pulls: [
          {
            repo: 'example-owner/example-repo',
            number: 42,
            title: '<img src=x onerror=alert(1)> Fix IK',
            state: 'merged',
            review: 'approved',
            checks: 'pass',
            url: 'https://github.com/example-owner/example-repo/pull/42',
            closes: true,
          },
          {
            repo: 'example-owner/example-repo',
            number: 44,
            title: '',
            state: 'open',
            url: '',
            closes: false,
            unavailable: true,
          },
        ],
        commits: [],
        willClose: [],
        waitingUntil: waitIso,
      },
      connections: [],
      sync: {
        tracker: { kind: 'github', name: 'GitHub', itemNoun: 'issue', containerNoun: 'repository', capabilities: { customFields: true, milestones: true, labels: 'apply', assignees: true, comments: false, pullRequests: true, stepStatus: true, selfHosted: false, maxBody: 65536 }, label: '#12', repo: 'example-owner/example-repo', number: 12, url: 'https://github.com/example-owner/example-repo/issues/12' },
        lastRead: '2026-12-05T10:00:00Z',
        reachable: true,
        fields: {},
        pending: ['title'],
        held: [],
        conflicts: [],
        canSend: { ok: true },
        queuedResend: true,
        waitingUntil: waitIso,
      },
      view: { tracker: 'example-owner/example-repo', trackerKind: 'github', trackerName: 'GitHub', itemNoun: 'issue', linked: true, online: false, phase: 'idle', pending: ['title'], conflicts: [] },
      repos: [],
      repo: '',
      setRepo: () => {},
      createPending: null,
      waiting: false,
      send: async () => {},
      reload: async () => {},
    }

    await mount(React.createElement(TrackerCard, { taskId: 1, profiles: [] }))

    // Queued offline resend copy on TrackerCard badge
    expect(document.querySelector('[data-testid="sync-badge"]')?.textContent).toContain('#12 · Not sent · will ask to send when online')

    // Calm status note for waitingUntil (never an error alert)
    const waitEl = document.querySelector<HTMLElement>('[data-testid="tracker-waiting-until"]')
    expect(waitEl).not.toBeNull()
    expect(waitEl!.getAttribute('role')).toBe('status')
    expect(waitEl!.textContent).toMatch(/Waiting for GitHub until /)
    expect(document.querySelector('[role="alert"]')).toBeNull()

    // Pull requests list: plain text title (no injected img), state/review/checks chips, and Not available row
    const pullsList = document.querySelector<HTMLElement>('[data-testid="tgh-pulls"]')!
    expect(pullsList).not.toBeNull()
    expect(pullsList.querySelector('img')).toBeNull()
    expect(pullsList.textContent).toContain('<img src=x onerror=alert(1)> Fix IK')
    expect(pullsList.querySelector('[data-testid="tgh-pull-state"]')?.textContent).toContain('Merged')
    expect(pullsList.querySelector('[data-testid="tgh-pull-review"]')?.textContent).toContain('Approved')
    expect(pullsList.querySelector('[data-testid="tgh-pull-checks"]')?.textContent).toContain('Checks passing')
    expect(pullsList.querySelector('[data-testid="tgh-pull-unavailable"]')?.textContent).toContain('Not available')
  })
})
