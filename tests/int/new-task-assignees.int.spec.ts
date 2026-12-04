// @vitest-environment jsdom
/**
 * The New task form on the Tasks page has the same assignee picker as the task page (the shared Checks fieldset): the
 * ticked profiles go into the create call, and stay ticked for the next task while the title starts empty again.
 * Modules under test: TaskList.tsx (NewTask, TaskForm) and Checks.tsx. The create call is replaced.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const apiSend = vi.fn()
vi.mock('@/components/app/taskApi', () => ({ apiSend: (...a: unknown[]) => apiSend(...a) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), useSearchParams: () => new URLSearchParams(), usePathname: () => '/tasks' }))
vi.mock('@/prefs/PrefsProvider', async () => {
  const { DEFAULT_PREFS } = await import('@/prefs/schema')
  return { usePrefs: () => ({ prefs: DEFAULT_PREFS, set: () => {} }) }
})
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))

import { NewTask } from '@/components/app/TaskList'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  apiSend.mockReset()
  apiSend.mockResolvedValue({ ok: true, doc: { id: 9 } })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const profiles = [{ id: 1, label: 'Default' }, { id: 2, label: 'Sam' }]
const draw = (withProfiles = true, mine = false) =>
  act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, React.createElement(NewTask, { projectId: 7, assets: [], versions: [], profiles: withProfiles ? profiles : undefined, defs: [], defaultAssignees: mine ? [1] : undefined }))))
const byId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const openList = async () => {
  await click(byId('assign-to-open'))
  await tick()
}
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click())
const typeInto = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
const box = (name: string) => {
  const label = [...document.querySelectorAll<HTMLLabelElement>('[data-testid="task-assignees"] label')].find((l) => l.textContent === name)!
  return document.getElementById(label.htmlFor) as HTMLInputElement
}

describe('New task: assignees', () => {
  it('shows who it is for in one compact control, and offers the project’s profiles as tick boxes behind “+ add”', async () => {
    await draw()
    expect(byId('assign-to-value')!.textContent).toBe('Nobody')
    expect(byId('assign-to-open')!.textContent).toContain('+ add')
    await openList()
    const group = byId('task-assignees')!
    expect(group.tagName).toBe('FIELDSET')
    expect(group.querySelector('legend')!.textContent).toBe('Assign to')
    expect([...group.querySelectorAll('label')].map((l) => l.textContent)).toEqual(['Default', 'Sam'])
  })

  it('sends the ticked profiles with the new task, and keeps them ticked for the next one', async () => {
    await draw()
    await openList()
    await click(box('Sam'))
    expect(byId('assign-to-value')!.textContent).toBe('Sam')
    await typeInto(byId('task-title') as HTMLInputElement, 'Roll dodge')
    await click(byId('task-create'))
    expect(apiSend).toHaveBeenCalledTimes(1)
    const [url, method, body] = apiSend.mock.calls[0]!
    expect([url, method]).toEqual(['/api/tasks', 'POST'])
    expect(body).toMatchObject({ title: 'Roll dodge', project: 7, assignees: [2] })
    // The next task: an empty title, the same assignee.
    expect((byId('task-title') as HTMLInputElement).value).toBe('')
    expect(byId('assign-to-value')!.textContent).toBe('Sam')
  })

  it('sends no assignees when none is ticked', async () => {
    await draw()
    await typeInto(byId('task-title') as HTMLInputElement, 'No one yet')
    await click(byId('task-create'))
    expect(apiSend.mock.calls[0]![2]).not.toHaveProperty('assignees')
  })

  it('starts with the profile it is given (My tasks: me) and sends it', async () => {
    await draw(true, true)
    expect(byId('assign-to-value')!.textContent).toBe('Default')
    expect(byId('assign-to')!.querySelector('.gg-av')!.textContent).toBe('D')
    await typeInto(byId('task-title') as HTMLInputElement, 'Mine')
    await click(byId('task-create'))
    expect(apiSend.mock.calls[0]![2]).toMatchObject({ assignees: [1] })
  })

  it('has no picker where no profiles are passed (the asset and version panels)', async () => {
    await draw(false)
    expect(byId('assign-to')).toBeNull()
    expect(byId('task-assignees')).toBeNull()
  })
})
