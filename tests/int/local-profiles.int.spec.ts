// @vitest-environment jsdom
/**
 * Settings > Local Profiles: the list with the one in use marked, switch, rename and add; and the sidebar's small name
 * that links there (the sidebar no longer has the profile box). Modules under test: LocalProfiles.tsx and ProfileFoot
 * in ProfileGate.tsx (the calls to the server are replaced). Existing profiles.int.spec.ts covers the collection.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const api = {
  loadProfiles: vi.fn(),
  switchProfile: vi.fn(),
  createProfile: vi.fn(),
  renameProfile: vi.fn(),
  deleteProfile: vi.fn(),
  facts: vi.fn(),
  markPicked: vi.fn(),
  announceProfileChange: vi.fn(),
}
vi.mock('@/components/app/profileApi', () => ({
  loadProfiles: () => api.loadProfiles(),
  switchProfile: (...a: unknown[]) => api.switchProfile(...a),
  createProfile: (...a: unknown[]) => api.createProfile(...a),
  renameProfile: (...a: unknown[]) => api.renameProfile(...a),
  deleteProfile: (...a: unknown[]) => api.deleteProfile(...a),
  markPicked: () => api.markPicked(),
  announceProfileChange: () => api.announceProfileChange(),
  onProfileChange: () => () => {},
  alreadyPicked: () => false,
}))
vi.mock('@/components/app/profileActions', () => ({ profileFactsFor: (...a: unknown[]) => api.facts(...a) }))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))

import { LocalProfiles } from '@/components/app/LocalProfiles'
import { ProfileFoot, setSkipPicker } from '@/components/app/ProfileGate'
import { deleteWarning, usedByText } from '@/components/app/profileView'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

const state = { current: { id: 1, name: 'Default' }, profiles: [{ id: 1, name: 'Default' }, { id: 2, name: 'Sam' }] }
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  api.loadProfiles.mockResolvedValue(state)
  api.renameProfile.mockResolvedValue(true)
  api.switchProfile.mockResolvedValue(false) // a failed switch leaves the page as it is (no reload in jsdom)
  api.createProfile.mockResolvedValue(null)
  api.deleteProfile.mockResolvedValue({ ok: true })
  api.facts.mockResolvedValue({ tasks: 4, notes: 7, reviews: 0, publishes: 0, taskEvents: 0, savedViews: 2, matches: 0 })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (node: React.ReactNode) => act(async () => root.render(React.createElement(MantineProvider, null, node)))
const settle = (ms = 20) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const all = (id: string) => [...host.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click())
const typeInto = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })

describe('Local Profiles', () => {
  it('lists every profile and marks the one in use, with Switch only on the others', async () => {
    await draw(React.createElement(LocalProfiles))
    await settle()
    expect(all('profile-name').map((e) => e.textContent)).toEqual(['Default', 'Sam'])
    expect(all('profile-row').map((e) => e.dataset.current)).toEqual(['true', 'false'])
    expect(all('profile-in-use')).toHaveLength(1)
    expect(all('profile-switch')).toHaveLength(1)
    expect(all('profile-switch')[0]!.getAttribute('aria-label')).toBe('Switch to Sam')
  })

  it('renames with the focus on the field, saves, tells the sidebar, and returns the focus to Rename', async () => {
    await draw(React.createElement(LocalProfiles))
    await settle()
    await click(all('profile-rename')[1]!)
    const input = byId('profile-rename-input') as HTMLInputElement
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('Sam')
    await typeInto(input, 'Samira')
    await click(byId('profile-rename-save'))
    await settle()
    expect(api.renameProfile).toHaveBeenCalledWith(2, 'Samira')
    expect(api.announceProfileChange).toHaveBeenCalled()
    expect(byId('profile-message')!.textContent).toBe('Renamed to “Samira”.')
    expect(document.activeElement).toBe(all('profile-rename')[1])
  })

  it('refuses an empty name when renaming or adding, and says so in an alert', async () => {
    await draw(React.createElement(LocalProfiles))
    await settle()
    await click(all('profile-rename')[0]!)
    await typeInto(byId('profile-rename-input') as HTMLInputElement, '   ')
    await click(byId('profile-rename-save'))
    expect(api.renameProfile).not.toHaveBeenCalled()
    expect(byId('profile-message')!.getAttribute('role')).toBe('alert')
    expect(byId('profile-message')!.textContent).toBe('Give the profile a name.')
  })

  it('says when a switch or a new profile could not be made, and stays where it is', async () => {
    await draw(React.createElement(LocalProfiles))
    await settle()
    await click(byId('profile-switch'))
    await settle()
    expect(byId('profile-message')!.textContent).toBe('Could not switch profile.')
    await typeInto(byId('profile-new-name') as HTMLInputElement, 'Kim')
    await click(byId('profile-create'))
    await settle()
    expect(api.createProfile).toHaveBeenCalledWith('Kim')
    expect(byId('profile-message')!.textContent).toBe('Could not create it.')
  })

  it('has no profile box controls of the old sidebar (a select, New, Rename)', async () => {
    await draw(React.createElement(ProfileFoot))
    await settle()
    expect(byId('profile-select')).toBeNull()
  })
})

describe('the sidebar’s profile name', () => {
  it('shows who is in use as a link to Local Profiles', async () => {
    await draw(React.createElement(ProfileFoot))
    await settle(180)
    expect(byId('profile-foot-name')!.textContent).toBe('Default')
    expect(byId('profile-foot')!.getAttribute('href')).toBe('/settings#h-prof')
  })

  it('shows nothing when profiles are unavailable', async () => {
    api.loadProfiles.mockResolvedValue(null)
    await draw(React.createElement(ProfileFoot))
    await settle(180)
    expect(byId('profile-foot')).toBeNull()
  })
})

describe('the "ask at launch" setting', () => {
  it('turning asking back on counts this launch as answered, so the picker waits for the next launch', () => {
    api.markPicked.mockClear()
    setSkipPicker(true)
    expect(api.markPicked).not.toHaveBeenCalled()
    setSkipPicker(false)
    expect(api.markPicked).toHaveBeenCalledTimes(1)
  })
})

describe('the words of a profile delete', () => {
  const none = { tasks: 0, notes: 0, reviews: 0, publishes: 0, taskEvents: 0, savedViews: 0, matches: 0 }
  it('counts what it is used by, from the data', () => {
    expect(usedByText(none)).toBe('')
    expect(usedByText({ ...none, tasks: 4, notes: 7, savedViews: 2 })).toBe('is assigned to 4 tasks, wrote 7 notes and has 2 saved views')
    expect(usedByText({ ...none, tasks: 1, publishes: 1 })).toBe('is assigned to 1 task and made 1 publish')
  })
  it('says what stays, that a GitHub match goes with nothing sent about it, who is next, and that it can’t be undone', () => {
    const lines = deleteWarning('Sam', { ...none, tasks: 1, matches: 2 }, { inUse: true, switchTo: 'Default' })
    const text = lines.join(' ')
    expect(text).toContain('Delete the profile “Sam”? It is assigned to 1 task.')
    expect(text).toContain('keep the name “Sam” as text')
    expect(text).toContain('matched to 2 GitHub users: that match goes too. Linked tasks show nothing to send about it')
    expect(text).toContain('switches to “Default” afterwards')
    expect(lines[lines.length - 1]).toBe('This can’t be undone.')
    expect(deleteWarning('Sam', none, { inUse: false }).join(' ')).toContain('Nothing uses it yet.')
  })
})

describe('deleting a profile', () => {
  it('offers no Delete when there is only one profile', async () => {
    api.loadProfiles.mockResolvedValue({ current: state.current, profiles: [state.current] })
    await draw(React.createElement(LocalProfiles))
    await settle()
    expect(all('profile-delete')).toHaveLength(0)
  })

  it('asks first, with what it is used by counted from the data, and deletes only on the second step', async () => {
    await draw(React.createElement(LocalProfiles))
    await settle()
    await click(all('profile-delete')[1]!) // Sam, not in use
    await settle()
    const panel = byId('profile-delete-panel')!
    expect(panel.textContent).toContain('It is assigned to 4 tasks, wrote 7 notes and has 2 saved views.')
    expect(panel.textContent).toContain('This can’t be undone.')
    expect(byId('profile-delete-switch-to')).toBeNull() // not the one in use: nothing to choose
    expect(api.deleteProfile).not.toHaveBeenCalled()
    await click(byId('profile-delete-confirm'))
    await settle()
    expect(api.deleteProfile).toHaveBeenCalledWith(2)
    expect(byId('profile-message')!.textContent).toBe('Deleted “Sam”.')
    expect(api.announceProfileChange).toHaveBeenCalled()
  })

  it('Keep it closes the question and returns the focus to Delete', async () => {
    await draw(React.createElement(LocalProfiles))
    await settle()
    await click(all('profile-delete')[1]!)
    await settle()
    await click(byId('profile-delete-keep'))
    await settle()
    expect(byId('profile-delete-panel')).toBeNull()
    expect(document.activeElement).toBe(all('profile-delete')[1])
    expect(api.deleteProfile).not.toHaveBeenCalled()
  })

  it('asks who to switch to when the one in use is deleted, and switches there', async () => {
    const reload = vi.fn()
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } })
    api.switchProfile.mockResolvedValue(true)
    await draw(React.createElement(LocalProfiles))
    await settle()
    await click(all('profile-delete')[0]!) // Default, in use
    await settle()
    const choose = byId('profile-delete-switch-to') as HTMLSelectElement
    expect([...choose.options].map((o) => o.textContent)).toEqual(['Sam'])
    expect(byId('profile-delete-panel')!.textContent).toContain('You are using it, so GameGrid switches to “Sam” afterwards.')
    await click(byId('profile-delete-confirm'))
    await settle()
    expect(api.deleteProfile).toHaveBeenCalledWith(1)
    expect(api.switchProfile).toHaveBeenCalledWith('2')
    expect(reload).toHaveBeenCalled()
  })

  it('says so, and changes nothing, when the delete is refused', async () => {
    api.deleteProfile.mockResolvedValue({ ok: false, error: 'The last profile cannot be deleted.' })
    await draw(React.createElement(LocalProfiles))
    await settle()
    await click(all('profile-delete')[1]!)
    await settle()
    await click(byId('profile-delete-confirm'))
    await settle()
    expect(byId('profile-message')!.getAttribute('role')).toBe('alert')
    expect(byId('profile-message')!.textContent).toBe('The last profile cannot be deleted.')
    expect(all('profile-row')).toHaveLength(2)
  })
})
