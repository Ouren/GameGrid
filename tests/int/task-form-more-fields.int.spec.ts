// @vitest-environment jsdom
/**
 * The New task form on /tasks folds its extra fields (asset, version, custom fields) behind "More fields", closed by
 * default; opening it is kept in the profile's preferences. A task page's panel (fixed link) and the edit form have
 * no fold. The Saved views menu carries the manual refresh. Modules under test: TaskList.tsx (NewTask), SavedViews.tsx,
 * schema.ts (the taskForm section).
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ moreOpen: false, set: vi.fn() }))
vi.mock('@/components/app/taskApi', () => ({ apiSend: vi.fn(async () => ({ ok: false, error: 'No.', fieldErrors: { 'customFields.size': 'Required.' } })) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/tasks' }))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/prefs/PrefsProvider', async () => {
  const { DEFAULT_PREFS } = await import('@/prefs/schema')
  return { usePrefs: () => ({ prefs: { ...DEFAULT_PREFS, taskForm: { moreOpen: state.moreOpen } }, set: state.set }) }
})

import { apiSend as apiSendReal } from '@/components/app/taskApi'
import { NewTask } from '@/components/app/TaskList'
import { SavedViews } from '@/components/app/SavedViews'
import { DEFAULT_PREFS, parsePrefs } from '@/prefs/schema'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.moreOpen = false
  state.set.mockReset()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const byId = (id: string) => (host.querySelector(`[data-testid="${id}"]`) ?? document.querySelector(`[data-testid="${id}"]`)) as HTMLElement | null
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click())
const draw = (node: React.ReactElement) => act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, node)))
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const apiSend = vi.mocked(apiSendReal)
const newTask = (defs: unknown[] = [{ key: 'size', label: 'Size', type: 'text', required: true }]) => React.createElement(NewTask, { projectId: 7, assets: [{ id: 1, label: 'Hero' }], versions: [], milestones: [{ id: 4, label: 'Alpha' }], labels: [{ id: 5, label: 'rigging', color: '#00aa00' }], profiles: [{ id: 1, label: 'Ouren' }], defs: defs as never })

describe('New task: More fields', () => {
  it('is folded away by default and the button remembers the choice', async () => {
    await draw(newTask())
    expect(byId('task-title')).not.toBeNull()
    expect(byId('task-asset')).toBeNull()
    expect(byId('task-more')!.getAttribute('aria-expanded')).toBe('false')
    await click(byId('task-more'))
    expect(state.set).toHaveBeenCalledWith('taskForm', { moreOpen: true })
  })

  it('shows the fields when the profile left them open, and a way to fold them again', async () => {
    state.moreOpen = true
    await draw(newTask())
    expect(byId('task-asset')).not.toBeNull()
    expect(byId('task-more')!.textContent).toBe('Fewer fields')
    await click(byId('task-more'))
    expect(state.set).toHaveBeenCalledWith('taskForm', { moreOpen: false })
  })

  it('opens itself when a hidden field is the one that was refused', async () => {
    await draw(newTask())
    const title = byId('task-title') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Rig the hero')
      title.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(byId('task-create'))
    expect(byId('task-asset')).not.toBeNull()
  })

  it('is false in the stored preferences by default and survives a bad value', () => {
    expect(DEFAULT_PREFS.taskForm).toEqual({ moreOpen: false })
    expect(parsePrefs({ taskForm: { moreOpen: 'yes' } }).taskForm.moreOpen).toBe(false)
    expect(parsePrefs({ taskForm: { moreOpen: true } }).taskForm.moreOpen).toBe(true)
  })
})

describe('the quick-add card', () => {
  it('is always there, with Title, Status, Assign to and one Add task, and the extra fields behind More fields', async () => {
    state.moreOpen = true
    await draw(newTask())
    expect(byId('task-new')).toBeNull()
    for (const id of ['task-title', 'task-status', 'assign-to', 'task-create', 'task-more']) expect(byId(id), id).not.toBeNull()
    for (const id of ['task-asset', 'task-version', 'task-milestone', 'task-due', 'task-labels']) expect(byId(id), id).not.toBeNull()
  })

  it('sends the milestone, due date and labels with the task, and keeps the form ready for the next one', async () => {
    state.moreOpen = true
    apiSend.mockResolvedValue({ ok: true, doc: { id: 1 } } as never)
    await draw(newTask([]))
    const set = (el: HTMLInputElement | HTMLSelectElement, v: string) =>
      act(async () => {
        const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v)
        el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
      })
    await set(byId('task-title') as HTMLInputElement, 'Rig the hero')
    await set(byId('task-milestone') as HTMLSelectElement, '4')
    await set(byId('task-due') as HTMLInputElement, '2026-12-10')
    await click(byId('task-labels')!.querySelector('input'))
    await click(byId('task-create'))
    expect(apiSend).toHaveBeenCalledWith('/api/tasks', 'POST', expect.objectContaining({ title: 'Rig the hero', milestone: 4, dueDate: '2026-12-10', labels: [5], project: 7 }), expect.any(String))
    expect((byId('task-title') as HTMLInputElement).value).toBe('')
  })
})

describe('Saved views: refresh', () => {
  const draws = (onRefresh?: () => void) =>
    draw(React.createElement(SavedViews, { views: [], activeId: null, snapshot: () => ({}) as never, onApply: () => {}, onChange: () => {}, onRefresh }))
  it('offers a manual refresh in the menu, which reads the list again and closes the menu', async () => {
    const refresh = vi.fn()
    await draws(refresh)
    await click(byId('view-menu'))
    await tick()
    await click(byId('view-refresh'))
    expect(refresh).toHaveBeenCalledTimes(1)
  })
  it('has no refresh where none is given', async () => {
    await draws()
    await click(byId('view-menu'))
    await tick()
    expect(byId('view-save')).not.toBeNull()
    expect(byId('view-refresh')).toBeNull()
  })
})
