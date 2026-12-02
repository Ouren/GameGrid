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
  markPicked: vi.fn(),
  announceProfileChange: vi.fn(),
}
vi.mock('@/components/app/profileApi', () => ({
  loadProfiles: () => api.loadProfiles(),
  switchProfile: (...a: unknown[]) => api.switchProfile(...a),
  createProfile: (...a: unknown[]) => api.createProfile(...a),
  renameProfile: (...a: unknown[]) => api.renameProfile(...a),
  markPicked: () => api.markPicked(),
  announceProfileChange: () => api.announceProfileChange(),
  onProfileChange: () => () => {},
  alreadyPicked: () => false,
}))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))

import { LocalProfiles } from '@/components/app/LocalProfiles'
import { ProfileFoot } from '@/components/app/ProfileGate'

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
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (node: React.ReactNode) => act(async () => root.render(React.createElement(MantineProvider, null, node)))
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))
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
    await settle()
    expect(byId('profile-foot-name')!.textContent).toBe('Default')
    expect(byId('profile-foot')!.getAttribute('href')).toBe('/settings#h-prof')
  })

  it('shows nothing when profiles are unavailable', async () => {
    api.loadProfiles.mockResolvedValue(null)
    await draw(React.createElement(ProfileFoot))
    await settle()
    expect(byId('profile-foot')).toBeNull()
  })
})
