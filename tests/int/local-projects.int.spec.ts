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
  listProjects: vi.fn(),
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
  listProjects: () => actions.listProjects(),
}))
vi.mock('@/components/app/projectSelectActions', () => ({
  listProjects: () => actions.listProjects(),
  selectProject: (...a: unknown[]) => actions.selectProject(...a),
}))
const refresh = vi.fn()
const replace = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: () => {}, replace }) }))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
const setPref = vi.fn()
const syncCurrentProject = vi.fn()
vi.mock('@/prefs/PrefsProvider', () => ({ usePrefs: () => ({ set: setPref, syncCurrentProject, prefs: { currentProject: 1 }, ready: true }) }))

import { LocalProjects } from '@/components/app/LocalProjects'
import { ProjectSelector } from '@/components/app/ProjectSelector'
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
  syncCurrentProject.mockReset()
  refresh.mockReset()
  replace.mockReset()
  actions.projectOverview.mockResolvedValue(projects())
  actions.listProjects.mockResolvedValue({
    projects: projects().projects.map((p) => ({ id: p.id, name: p.name })),
    current: 1,
  })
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

  it('switches to another project, for this profile, announcing the switch', async () => {
    await draw()
    await settle()
    await click(byId('project-switch'))
    await settle()
    expect(actions.selectProject).toHaveBeenCalledWith(2)
    expect(syncCurrentProject).toHaveBeenCalledWith(2)
    expect(setPref).not.toHaveBeenCalled()
    expect(byId('project-message')!.getAttribute('role')).toBe('status')
    expect(byId('project-message')!.textContent).toBe('Switched to “Prototype”.')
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
    expect(syncCurrentProject).toHaveBeenCalledWith(3)
    expect(setPref).not.toHaveBeenCalled()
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

  it('requires typing the exact name to really delete a non-empty project and shows the impact & reassurance', async () => {
    await draw()
    await settle()
    await click(all('project-delete')[0]!)
    const confirm = byId('project-confirm')!
    expect(confirm.textContent).toContain('Really delete “Game”?')
    expect(confirm.textContent).toContain('Folder sources become Unassigned')
    expect(confirm.textContent).toContain('nothing on GitHub is deleted or closed')
    expect(byId('project-delete-impact')!.textContent).toContain('4 assets (6 versions)')
    const submit = byId('project-delete-confirm') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    const nameInput = byId('project-delete-name-input') as HTMLInputElement
    await typeInto(nameInput, 'Wrong')
    expect(submit.disabled).toBe(true)
    expect(actions.deleteProject).not.toHaveBeenCalled()

    actions.deleteProject.mockResolvedValue({ ok: true, id: 1, nextProjectId: 2, recreatedDefault: false })
    actions.projectOverview.mockResolvedValue({ projects: [projects().projects[1]!], current: 2 })
    await typeInto(nameInput, 'Game')
    expect(submit.disabled).toBe(false)
    await click(submit)
    await settle()
    expect(actions.deleteProject).toHaveBeenCalledWith(1, 'Game', projects().projects[0]!.counts)
    expect(byId('project-message')!.textContent).toBe('Deleted “Game”.')
  })

  it('restores focus to the Delete button when canceling via Escape', async () => {
    await draw()
    await settle()
    await click(all('project-delete')[1]!)
    const confirm = byId('project-confirm')!
    await act(async () => {
      confirm.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(byId('project-confirm')).toBeNull()
    expect(document.activeElement).toBe(all('project-delete')[1])
  })

  it('confirms the delete of an empty project with what it means, and deletes only on the second step', async () => {
    await draw()
    await settle()
    await click(all('project-delete')[1]!)
    const confirm = byId('project-confirm')!
    expect(confirm.textContent).toContain('can’t be undone')
    expect(confirm.textContent).toContain('no files on disk are touched')
    expect(actions.deleteProject).not.toHaveBeenCalled()
    actions.deleteProject.mockResolvedValue({ ok: true, id: 2, nextProjectId: 1, recreatedDefault: false })
    actions.projectOverview.mockResolvedValue({ projects: [projects().projects[0]!], current: 1 })
    await click(byId('project-delete-confirm'))
    await settle()
    expect(actions.deleteProject).toHaveBeenCalledWith(2)
    expect(byId('project-message')!.textContent).toBe('Deleted “Prototype”.')
  })

  it('allows deleting the last project after exact-name confirmation and warns that My project will be recreated', async () => {
    actions.projectOverview.mockResolvedValue({ projects: [projects().projects[1]!], current: 2 })
    await draw()
    await settle()
    expect(all('project-delete')).toHaveLength(1)
    await click(all('project-delete')[0]!)
    const confirm = byId('project-confirm')!
    expect(confirm.textContent).toContain('fresh empty “My project” afterward')
    const submit = byId('project-delete-confirm') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    await typeInto(byId('project-delete-name-input') as HTMLInputElement, 'Prototype')
    expect(submit.disabled).toBe(false)
    actions.deleteProject.mockResolvedValue({ ok: true, id: 2, nextProjectId: 3, recreatedDefault: true })
    actions.projectOverview.mockResolvedValue({ projects: [{ id: 3, name: 'My project', counts: { ...NO_COUNTS } }], current: 3 })
    await click(submit)
    await settle()
    expect(byId('project-message')!.textContent).toBe('Deleted “Prototype” and created a fresh empty “My project”.')
  })

  it('leaves the sidebar only choosing: no way to make a project there', () => {
    const src = readFileSync('src/components/app/ProjectSelector.tsx', 'utf8')
    expect(src).not.toContain('project-new')
    expect(src).not.toContain('createProject')
  })

  it('syncs the sidebar ProjectSelector immediately when a project is deleted, created, or switched in Settings', async () => {
    await act(async () =>
      root.render(
        React.createElement(MantineProvider, null, React.createElement(ProjectSelector), React.createElement(LocalProjects)),
      ),
    )
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))))

    const selectBefore = byId('project-select') as HTMLSelectElement
    expect(selectBefore).not.toBeNull()
    expect([...selectBefore.options].map((o) => o.textContent)).toEqual(['Game', 'Prototype'])

    // Delete Prototype -> sidebar selector drops back to single project without page reload.
    actions.deleteProject.mockResolvedValue({ ok: true, id: 2, nextProjectId: 1, recreatedDefault: false })
    actions.projectOverview.mockResolvedValue({ projects: [projects().projects[0]!], current: 1 })
    actions.listProjects.mockResolvedValue({ projects: [{ id: 1, name: 'Game' }], current: 1 })
    await click(all('project-delete')[1]!)
    await click(byId('project-delete-confirm'))
    await settle()
    expect(byId('project-select')).toBeNull()
    expect(byId('project-current')!.textContent).toBe('Project: Game')

    // Create Jam -> sidebar selector shows dropdown with both projects without page reload.
    actions.projectOverview.mockResolvedValue({
      projects: [projects().projects[0]!, { id: 3, name: 'Jam', counts: { ...NO_COUNTS } }],
      current: 3,
    })
    actions.listProjects.mockResolvedValue({ projects: [{ id: 1, name: 'Game' }, { id: 3, name: 'Jam' }], current: 3 })
    await typeInto(byId('project-new-name') as HTMLInputElement, 'Jam')
    await click(byId('project-create'))
    await settle()
    const selectAfterCreate = byId('project-select') as HTMLSelectElement
    expect([...selectAfterCreate.options].map((o) => o.textContent)).toEqual(['Game', 'Jam'])

    // Switch via sidebar -> Settings list updates its In use badge.
    actions.selectProject.mockResolvedValue({ ok: true, id: 1 })
    actions.listProjects.mockResolvedValue({ projects: [{ id: 1, name: 'Game' }, { id: 3, name: 'Jam' }], current: 1 })
    actions.projectOverview.mockResolvedValue({
      projects: [projects().projects[0]!, { id: 3, name: 'Jam', counts: { ...NO_COUNTS } }],
      current: 1,
    })
    await act(async () => {
      selectAfterCreate.value = '1'
      selectAfterCreate.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    expect(all('project-row').map((e) => e.dataset.current)).toEqual(['true', 'false'])
  })

  it('refreshes project counts when delete fails because contents changed', async () => {
    await draw()
    await settle()
    await click(all('project-delete')[1]!)
    actions.deleteProject.mockResolvedValue({ ok: false, error: 'The project’s contents changed.' })
    actions.projectOverview.mockResolvedValue({
      projects: [
        projects().projects[0]!,
        { id: 2, name: 'Prototype', counts: { ...NO_COUNTS, tasks: 1 } },
      ],
      current: 1,
    })
    await click(byId('project-delete-confirm'))
    await settle()
    expect(byId('project-message')!.textContent).toBe('The project’s contents changed.')
    expect(actions.projectOverview).toHaveBeenCalledTimes(2)
    expect(all('project-contents')[1]!.textContent).toBe('1 task.')
  })

  it('reconciles client prefs.currentProject with the server fallback on load without a redundant PATCH', async () => {
    actions.listProjects.mockResolvedValue({
      projects: [{ id: 2, name: 'Prototype' }],
      current: 2,
    })
    await act(async () => root.render(React.createElement(MantineProvider, null, React.createElement(ProjectSelector))))
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))))
    expect(byId('project-current')!.textContent).toBe('Project: Prototype')
    expect(syncCurrentProject).toHaveBeenCalledWith(2)
    expect(setPref).not.toHaveBeenCalled()
  })
})

describe('sidebar ProjectSelector navigation', () => {
  const twoProjects = () => actions.listProjects.mockResolvedValue({ projects: [{ id: 1, name: 'Game' }, { id: 2, name: 'Prototype' }], current: 1 })
  const switchOn = async (path: string) => {
    window.history.pushState({}, '', path)
    twoProjects()
    await act(async () => root.render(React.createElement(MantineProvider, null, React.createElement(ProjectSelector))))
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))))
    const select = byId('project-select') as HTMLSelectElement
    await act(async () => {
      select.value = '2'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    expect(actions.selectProject).toHaveBeenCalledWith(2)
  }

  it('links the single-project name to the Local projects section of Settings', async () => {
    actions.listProjects.mockResolvedValue({ projects: [{ id: 1, name: 'Game' }], current: 1 })
    await act(async () => root.render(React.createElement(MantineProvider, null, React.createElement(ProjectSelector))))
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))))
    expect(byId('project-current')!.getAttribute('href')).toBe('/settings#h-projects')
  })

  it.each([
    ['/files/12', '/files'],
    ['/assets/3', '/assets'],
    ['/versions/9', '/versions'],
    ['/tasks/4', '/tasks'],
    ['/milestones/2', '/milestones'],
    ['/review/7', '/review'],
    ['/files/12/', '/files'],
  ])('leaves the other project’s %s for %s after a switch', async (path, root_) => {
    await switchOn(path)
    expect(replace).toHaveBeenCalledWith(root_)
    expect(refresh).toHaveBeenCalled()
  })

  it.each(['/', '/files', '/assets', '/tasks/mine', '/settings', '/assets?view=matrix', '/review'])('stays on %s and only refreshes', async (path) => {
    await switchOn(path)
    expect(replace).not.toHaveBeenCalled()
    expect(refresh).toHaveBeenCalled()
  })

  it('does not leave the page when the switch is refused', async () => {
    actions.selectProject.mockResolvedValue({ ok: false, error: 'That project does not exist.' })
    window.history.pushState({}, '', '/files/12')
    twoProjects()
    await act(async () => root.render(React.createElement(MantineProvider, null, React.createElement(ProjectSelector))))
    await act(async () => void (await new Promise((r) => setTimeout(r, 150))))
    const select = byId('project-select') as HTMLSelectElement
    await act(async () => {
      select.value = '2'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle()
    expect(replace).not.toHaveBeenCalled()
    expect(byId('project-error')!.textContent).toBe('That project does not exist.')
  })
})
