// @vitest-environment jsdom
/**
 * Milestones are created and changed on the Milestones page itself (TaskMilestoneEditor), with the same rows and
 * New milestone form as Settings, Tasks. Deleting a milestone linked to the tracker says that only GameGrid's copy
 * goes and points to its page to remove it there too. Modules under test: TaskMilestoneEditor.tsx, TaskSettings.tsx
 * (shared rows) and the Milestones page (source text).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: () => {} }) }))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/components/app/taskSettingsActions', () => ({ setReviewToTask: async () => ({ ok: true }) }))

import { TaskMilestoneEditor, milestoneHasRemote, type MilestoneRow } from '@/components/app/TaskMilestoneEditor'
import { TaskSettings } from '@/components/app/TaskSettings'

const LOCAL: MilestoneRow = { id: 4, title: 'Alpha', dueOn: '2026-12-20', state: 'open', remote: null }
const LINKED: MilestoneRow = { id: 9, title: 'Beta', dueOn: null, state: 'open', remote: [{ connection: 1, repoId: 101, number: 3 }] }

let rows: MilestoneRow[] = []
const calls: { url: string; method: string; body?: unknown }[] = []
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

let host: HTMLDivElement
let root: Root
beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  refresh.mockReset()
  calls.length = 0
  rows = [LOCAL, LINKED]
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url)
      const method = init?.method ?? 'GET'
      calls.push({ url: u, method, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) })
      if (u.startsWith('/api/milestones?')) return json({ docs: rows })
      if (u.startsWith('/api/task-labels?')) return json({ docs: [] })
      if (u.startsWith('/api/projects/')) return json({ id: 1, settings: { tasks: { reviewToTask: true } } })
      if (method === 'POST' && u === '/api/milestones') return json({ doc: { id: 20 } }, 201)
      if (u.startsWith('/api/milestones/')) return json({ doc: {} })
      return json({}, 404)
    }),
  )
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const draw = async (el: React.ReactElement) => {
  await act(async () => root.render(React.createElement(MantineProvider, null, el)))
  await settle()
  await settle()
}
const q = <T extends HTMLElement = HTMLElement>(sel: string) => host.querySelector<T>(sel)
const all = (sel: string) => [...host.querySelectorAll<HTMLElement>(sel)]
const click = async (el: Element | null) => {
  expect(el, 'element to click').not.toBeNull()
  await act(async () => void (el as HTMLElement).click())
  await settle()
  await settle()
}
const type = (el: HTMLInputElement | null, value: string) =>
  act(async () => {
    expect(el, 'input to type in').not.toBeNull()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el!.dispatchEvent(new Event('input', { bubbles: true }))
  })
const rowOf = (title: string) => q(`[data-testid="milestone-setting-row"][data-name="${title}"]`)

describe('managing milestones on the Milestones page', () => {
  it('stays folded until asked (no read), then lists the rows to edit', async () => {
    await draw(React.createElement(TaskMilestoneEditor, { projectId: 1 }))
    expect(q('[data-testid="milestones-manage-toggle"]')!.getAttribute('aria-expanded')).toBe('false')
    expect(all('[data-testid="milestone-setting-row"]')).toHaveLength(0)
    expect(calls).toHaveLength(0)
    await click(q('[data-testid="milestones-manage-toggle"]'))
    expect(q('[data-testid="milestones-manage-toggle"]')!.getAttribute('aria-expanded')).toBe('true')
    expect(all('[data-testid="milestone-setting-row"]').map((r) => r.dataset.name)).toEqual(['Alpha', 'Beta'])
    expect(calls[0]!.url).toContain('where[project][equals]=1')
  })

  it('opens at once when there are none yet, and creates one with its due date', async () => {
    rows = []
    await draw(React.createElement(TaskMilestoneEditor, { projectId: 1, defaultOpen: true }))
    const form = q('form[aria-label="New milestone"]')!
    await click(form.querySelector('[data-testid="milestone-add"]'))
    expect(q('[data-testid="milestones-manage-message"]')!.textContent).toBe('Give the milestone a title.')
    expect(calls.some((c) => c.method === 'POST')).toBe(false)

    await type(form.querySelector<HTMLInputElement>('[data-testid="milestone-title"]'), '  Gamma  ')
    await type(form.querySelector<HTMLInputElement>('[data-testid="milestone-due"]'), '2026-12-31')
    await click(form.querySelector('[data-testid="milestone-add"]'))
    expect(calls.find((c) => c.method === 'POST')).toEqual({ url: '/api/milestones', method: 'POST', body: { project: 1, title: 'Gamma', dueOn: '2026-12-31' } })
    expect(q('[data-testid="milestones-manage-message"]')!.textContent).toBe('Milestone added.')
    expect(refresh).toHaveBeenCalled()
    expect(form.querySelector<HTMLInputElement>('[data-testid="milestone-title"]')!.value).toBe('')
  })

  it('renames a row and sets its date in place', async () => {
    await draw(React.createElement(TaskMilestoneEditor, { projectId: 1, defaultOpen: true }))
    const row = rowOf('Alpha')!
    const save = row.querySelector<HTMLButtonElement>('button[aria-label="Save milestone Alpha"]')!
    expect(save.disabled).toBe(true)
    const [title, due] = [...row.querySelectorAll<HTMLInputElement>('input')]
    await type(title!, 'Alpha 2')
    await type(due!, '2027-01-05')
    expect(save.disabled).toBe(false)
    await click(save)
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({ url: '/api/milestones/4', method: 'PATCH', body: { title: 'Alpha 2', dueOn: '2027-01-05', state: 'open' } })
    expect(refresh).toHaveBeenCalled()
  })

  it('warns that deleting a linked milestone removes only GameGrid’s copy, and points to its page', async () => {
    expect(milestoneHasRemote(LINKED)).toBe(true)
    expect(milestoneHasRemote(LOCAL)).toBe(false)
    await draw(React.createElement(TaskMilestoneEditor, { projectId: 1, trackerName: 'GitHub', defaultOpen: true }))

    await click(rowOf('Beta')!.querySelector('[data-testid="task-setting-delete"]'))
    const note = q('[data-testid="milestone-delete-linked-note"]')!
    expect(note.textContent).toContain('stays on GitHub')
    expect(note.textContent).toContain('Only GameGrid’s copy and its link go')
    expect(note.querySelector('a')!.getAttribute('href')).toBe('/milestones/9')
    await click(q('[data-testid="task-setting-delete-confirm"]'))
    expect(calls.find((c) => c.method === 'DELETE')).toEqual({ url: '/api/milestones/9', method: 'DELETE' })

    // A local one keeps the plain note.
    await click(rowOf('Alpha')!.querySelector('[data-testid="task-setting-delete"]'))
    expect(rowOf('Alpha')!.textContent).toContain('Delete "Alpha"? Its tasks stay, without a milestone.')
    expect(rowOf('Alpha')!.querySelector('[data-testid="milestone-delete-linked-note"]')).toBeNull()
  })

  it('says so when the milestones cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'down' }, 500)))
    await draw(React.createElement(TaskMilestoneEditor, { projectId: 1, defaultOpen: true }))
    expect(host.textContent).toContain('Could not load the milestones.')
  })
})

describe('Settings, Tasks keeps the same milestone rows and form', () => {
  it('lists milestone-setting-row rows and adds through New milestone', async () => {
    await draw(React.createElement(TaskSettings, { projectId: 1, projectName: 'Demo' }))
    const section = q('[data-testid="settings-tasks"]')!
    expect([...section.querySelectorAll<HTMLElement>('[data-testid="milestone-setting-row"]')].map((r) => r.dataset.name)).toEqual(['Alpha', 'Beta'])
    const form = section.querySelector('form[aria-label="New milestone"]')!
    await type(form.querySelector<HTMLInputElement>('[data-testid="milestone-title"]'), 'Alpha T1')
    await type(form.querySelector<HTMLInputElement>('[data-testid="milestone-due"]'), '2026-12-17')
    await click(form.querySelector('[data-testid="milestone-add"]'))
    expect(calls.find((c) => c.method === 'POST')).toEqual({ url: '/api/milestones', method: 'POST', body: { project: 1, title: 'Alpha T1', dueOn: '2026-12-17' } })
    expect(section.querySelector('[data-testid="task-settings-message"]')!.textContent).toBe('Milestone added.')

    // The linked-delete warning is the same here.
    await click(section.querySelector('[data-testid="milestone-setting-row"][data-name="Beta"] [data-testid="task-setting-delete"]'))
    expect(section.querySelector('[data-testid="milestone-delete-linked-note"]')).not.toBeNull()
  })
})

describe('the Milestones page', () => {
  const page = readFileSync(join(process.cwd(), 'src/app/(frontend)/milestones/page.tsx'), 'utf8')
  it('edits in place and no longer sends people to Settings for it', () => {
    expect(page).toContain('<TaskMilestoneEditor')
    expect(page).not.toContain('Add or change them in')
    expect(page).not.toContain('Add one in Settings, Tasks')
    expect(page).toContain('data-testid="milestones-no-connection"')
  })
})
