// @vitest-environment jsdom
/**
 * Settings > Local projects: every project with what is in it, the one in use marked, switch, create, rename, and
 * delete only for an empty project (never the last). Modules under test: projectView.ts (the words and name rules) and
 * LocalProjects.tsx (the server actions are replaced). The sidebar only chooses; it has no New project button.
 */
import { readFileSync } from 'node:fs'

import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const actions = {
  projectOverview: vi.fn(),
  selectProject: vi.fn(),
  createProject: vi.fn(),
  renameProject: vi.fn(),
  deleteProject: vi.fn(),
}
vi.mock('@/components/app/projectActions', () => ({
  projectOverview: () => actions.projectOverview(),
  selectProject: (...a: unknown[]) => actions.selectProject(...a),
  createProject: (...a: unknown[]) => actions.createProject(...a),
  renameProject: (...a: unknown[]) => actions.renameProject(...a),
  deleteProject: (...a: unknown[]) => actions.deleteProject(...a),
  listProjects: vi.fn(),
}))
const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: () => {}, replace: () => {} }) }))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
const setPref = vi.fn()
vi.mock('@/prefs/PrefsProvider', () => ({ usePrefs: () => ({ set: setPref, prefs: { currentProject: 1 }, ready: true }) }))

import { LocalProjects } from '@/components/app/LocalProjects'
import { NO_COUNTS, blockers, cannotDeleteText, contentsText, projectNameProblem } from '@/components/app/projectView'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

describe('what is said about a project’s contents', () => {
  it('counts what stops a delete, in the order a person clears it, and says when nothing does', () => {
    expect(contentsText(NO_COUNTS)).toBe('Nothing in it yet.')
    expect(cannotDeleteText(NO_COUNTS)).toBeNull()
    const c = { ...NO_COUNTS, assets: 3, versions: 5, folders: 2, tasks: 1, connections: 1 }
    expect(blockers(c)).toEqual(['1 task', '3 assets (5 versions)', '2 folder sources', 'a GitHub connection'])
    expect(contentsText(c)).toBe('1 task, 3 assets (5 versions), 2 folder sources and a GitHub connection.')
    expect(cannotDeleteText({ ...NO_COUNTS, folders: 1 })).toContain('It still has 1 folder source.')
    expect(cannotDeleteText(c)).toContain('never touches your folders on disk')
  })

  it('has one set of name rules for creating and renaming', () => {
    expect(projectNameProblem('  ', [])).toBe('Give the project a name.')
    expect(projectNameProblem('x'.repeat(101), [])).toBe('Use at most 100 characters for the name.')
    expect(projectNameProblem(' game ', ['Game'])).toBe('A project with that name already exists.')
    expect(projectNameProblem('Other', ['Game'])).toBeNull()
  })
})

const projects = () => ({
  projects: [
    { id: 1, name: 'Game', counts: { ...NO_COUNTS, assets: 4, versions: 6 } },
    { id: 2, name: 'Prototype', counts: { ...NO_COUNTS } },
  ],
  current: 1,
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  for (const f of Object.values(actions)) f.mockReset()
  setPref.mockReset()
  refresh.mockReset()
  actions.projectOverview.mockResolvedValue(projects())
  actions.selectProject.mockResolvedValue({ ok: true, id: 2 })
  actions.renameProject.mockResolvedValue({ ok: true, id: 2 })
  actions.createProject.mockResolvedValue({ ok: true, id: 3 })
  actions.deleteProject.mockResolvedValue({ ok: true, id: 2 })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = () => act(async () => root.render(React.createElement(MantineProvider, null, React.createElement(LocalProjects))))
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click())
const typeInto = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })

describe('Local projects', () => {
  it('lists the projects with what is in them and the one in use marked', async () => {
    await draw()
    await settle()
    expect(all('project-name').map((e) => e.textContent)).toEqual(['Game', 'Prototype'])
    expect(all('project-row').map((e) => e.dataset.current)).toEqual(['true', 'false'])
    expect(all('project-contents').map((e) => e.textContent)).toEqual(['4 assets (6 versions).', 'Nothing in it yet.'])
    expect(all('project-switch')).toHaveLength(1)
  })

  it('switches to another project, for this profile', async () => {
    await draw()
    await settle()
    await click(byId('project-switch'))
    await settle()
    expect(actions.selectProject).toHaveBeenCalledWith(2)
    expect(setPref).toHaveBeenCalledWith('currentProject', 2)
  })

  it('creates a project and switches to it, refusing an empty or a taken name', async () => {
    await draw()
    await settle()
    await click(byId('project-create'))
    expect(byId('project-message')!.textContent).toBe('Give the project a name.')
    await typeInto(byId('project-new-name') as HTMLInputElement, 'game')
    await click(byId('project-create'))
    expect(byId('project-message')!.textContent).toBe('A project with that name already exists.')
    await typeInto(byId('project-new-name') as HTMLInputElement, 'Jam')
    await click(byId('project-create'))
    await settle()
    expect(actions.createProject).toHaveBeenCalledWith('Jam')
    expect(setPref).toHaveBeenCalledWith('currentProject', 3)
    expect(byId('project-message')!.textContent).toBe('Created “Jam” and switched to it.')
  })

  it('renames with the focus on the field, and returns it to Rename', async () => {
    await draw()
    await settle()
    await click(all('project-rename')[1]!)
    const input = byId('project-rename-input') as HTMLInputElement
    expect(document.activeElement).toBe(input)
    await typeInto(input, 'Prototype 2')
    await click(byId('project-rename-save'))
    await settle()
    expect(actions.renameProject).toHaveBeenCalledWith(2, 'Prototype 2')
    expect(document.activeElement).toBe(all('project-rename')[1])
  })

  it('says what a project still has instead of offering to delete it', async () => {
    await draw()
    await settle()
    await click(all('project-delete')[0]!)
    expect(byId('project-confirm')).toBeNull()
    const list = byId('project-blockers')!
    expect(list.textContent).toContain('can’t be deleted yet')
    // Assets can't be moved or deleted in the app: it says so and links nowhere.
    const assets = list.querySelector('[data-blocker="assets"]')!
    expect(assets.textContent).toContain('4 assets (6 versions).')
    expect(assets.textContent).toContain('GameGrid cannot move or delete assets yet')
    expect(assets.querySelector('a')).toBeNull()
    expect(actions.deleteProject).not.toHaveBeenCalled()
  })

  it('links each thing in the way to where it is moved or removed', async () => {
    actions.projectOverview.mockResolvedValue({
      projects: [{ id: 1, name: 'Game', counts: { ...NO_COUNTS, tasks: 2, labels: 1, folders: 1, connections: 1 } }, { id: 2, name: 'Prototype', counts: { ...NO_COUNTS } }],
      current: 2,
    })
    await draw()
    await settle()
    await click(all('project-delete')[0]!)
    const links = [...byId('project-blockers')!.querySelectorAll('li')].map((li) => [li.dataset.blocker, li.querySelector('a')?.getAttribute('href')])
    expect(links).toEqual([
      ['tasks', '/tasks'],
      ['labels', '/settings#h-tasks'],
      ['folders', '/sources'],
      ['connections', '/settings#h-gh'],
    ])
    expect(byId('project-blockers')!.textContent).toContain('switch to “Game” first')
  })

  it('confirms the delete of an empty project with what it means, and deletes only on the second step', async () => {
    await draw()
    await settle()
    await click(all('project-delete')[1]!)
    const confirm = byId('project-confirm')!
    expect(confirm.textContent).toContain('can’t be undone')
    expect(confirm.textContent).toContain('Your folders on disk are never touched')
    expect(actions.deleteProject).not.toHaveBeenCalled()
    actions.projectOverview.mockResolvedValue({ projects: [projects().projects[0]!], current: 1 })
    await click(byId('project-delete-confirm'))
    await settle()
    expect(actions.deleteProject).toHaveBeenCalledWith(2)
    expect(byId('project-message')!.textContent).toBe('Deleted “Prototype”.')
  })

  it('offers no delete for the last project and says so', async () => {
    actions.projectOverview.mockResolvedValue({ projects: [projects().projects[1]!], current: 2 })
    await draw()
    await settle()
    expect(all('project-delete')).toHaveLength(0)
    expect(host.textContent).toContain('The last project can’t be deleted.')
  })

  it('leaves the sidebar only choosing: no way to make a project there', () => {
    const src = readFileSync('src/components/app/ProjectSelector.tsx', 'utf8')
    expect(src).not.toContain('project-new')
    expect(src).not.toContain('createProject')
  })
})
