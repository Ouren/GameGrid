// @vitest-environment jsdom
/**
 * Renaming an existing asset is deliberate: the name is text with "Change name…", saving a changed name asks first with
 * what uses it (counted from the data) and what reaches GitHub, and "Keep the old name" goes back. Modules under test:
 * assetView.ts (the words) and AssetForm in EntityForms.tsx (the server actions are replaced). Task Tracking's rule
 * for the wording: linked tasks show the new name as a change waiting; it goes to GitHub only when Send is pressed.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const updateAsset = vi.fn()
const facts = vi.fn()
vi.mock('@/components/app/entityActions', () => ({
  updateAsset: (...a: unknown[]) => updateAsset(...a),
  assetRenameFacts: (...a: unknown[]) => facts(...a),
  updateVersion: vi.fn(),
}))
const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: () => {} }) }))

import { AssetForm } from '@/components/app/EntityForms'
import { caseOnly, renameWarning } from '@/components/app/assetView'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

describe('the words of a rename', () => {
  const some = { tasks: 3, linked: 2, linkedNoField: 0, versions: 4 }
  it('counts what uses the asset and says linked tasks show a change waiting that goes only with Send', () => {
    const lines = renameWarning('Barrel', 'Barrel Large', some)
    expect(lines[0]).toBe('Rename “Barrel” to “Barrel Large”? The name is what tasks, versions and GitHub’s Asset field show.')
    expect(lines[1]).toBe('It is used by 3 tasks and 4 versions, which show the new name at once.')
    expect(lines[2]).toBe('2 linked tasks have an Asset field on GitHub and will show the new name as a change waiting. It goes to GitHub only when you press Send (not while sending Issue Fields is switched off), and GitHub keeps the old name until then.')
    expect(lines).toHaveLength(3)
  })
  it('counts only the linked tasks whose Asset can wait, and says the others keep the name in GameGrid', () => {
    const lines = renameWarning('Barrel', 'Barrel Large', { tasks: 3, linked: 1, linkedNoField: 2, versions: 0 })
    expect(lines[2]).toContain('1 linked task has an Asset field on GitHub and will show the new name as a change waiting.')
    expect(lines[3]).toBe('2 more tasks are linked, but GitHub has no Asset field GameGrid can send to (a text field named Asset), so they keep the name in GameGrid.')
    const only = renameWarning('Barrel', 'Barrel Large', { tasks: 1, linked: 0, linkedNoField: 1, versions: 0 })
    expect(only).toHaveLength(3)
    expect(only[2]).toBe('1 task is linked, but GitHub has no Asset field GameGrid can send to (a text field named Asset), so it keeps the name in GameGrid.')
  })
  it('says nothing is waiting for a change of letter case only, and nothing uses a new asset', () => {
    expect(caseOnly('Barrel', 'barrel')).toBe(true)
    expect(caseOnly('Barrel', 'Barrel ')).toBe(false)
    expect(renameWarning('Barrel', 'barrel', { tasks: 2, linked: 1, linkedNoField: 1, versions: 0 }).join(' ')).toContain('2 tasks of them are linked to GitHub. Only the letter case changes, so nothing is waiting to send.')
    expect(renameWarning('A', 'B', { tasks: 0, linked: 0, linkedNoField: 0, versions: 0 })).toEqual(['Rename “A” to “B”? The name is what tasks, versions and GitHub’s Asset field show.', 'Nothing uses it yet.'])
  })
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  updateAsset.mockReset()
  facts.mockReset()
  refresh.mockReset()
  updateAsset.mockResolvedValue({ ok: true, id: 5 })
  facts.mockResolvedValue({ tasks: 3, linked: 2, linkedNoField: 0, versions: 4 })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = () => act(async () => root.render(React.createElement(MantineProvider, null, React.createElement(AssetForm, { id: 5, name: 'Barrel', assetType: 'prop', status: 'todo', customFields: {}, defs: [] }))))
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click())
const typeInto = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })

describe('the asset form', () => {
  it('shows the name as text, and opens the field with the focus and the reason on Change name…', async () => {
    await draw()
    expect(byId('asset-edit-name-shown')!.textContent).toBe('Barrel')
    expect(byId('asset-edit-name')).toBeNull()
    await click(byId('asset-name-change'))
    expect(document.activeElement).toBe(byId('asset-edit-name'))
    expect(host.textContent).toContain('what tasks, versions and GitHub’s Asset field show. Only change it if you are certain.')
  })

  it('saves at once when the name is not changed', async () => {
    await draw()
    await click(byId('asset-save'))
    await settle()
    expect(facts).not.toHaveBeenCalled()
    expect(updateAsset).toHaveBeenCalledTimes(1)
    expect(updateAsset.mock.calls[0]![1]).toMatchObject({ name: 'Barrel' })
  })

  it('asks first when the name changed, counted from the data, and renames only on Rename', async () => {
    await draw()
    await click(byId('asset-name-change'))
    await typeInto(byId('asset-edit-name') as HTMLInputElement, 'Barrel Large')
    await click(byId('asset-save'))
    await settle()
    expect(updateAsset).not.toHaveBeenCalled()
    const lines = [...host.querySelectorAll('[data-testid="asset-rename-line"]')].map((e) => e.textContent)
    expect(lines[1]).toBe('It is used by 3 tasks and 4 versions, which show the new name at once.')
    expect(lines[2]).toContain('2 linked tasks have an Asset field on GitHub and will show the new name as a change waiting. It goes to GitHub only when you press Send')
    await click(byId('asset-rename-yes'))
    await settle()
    expect(updateAsset).toHaveBeenCalledTimes(1)
    expect(updateAsset.mock.calls[0]![1]).toMatchObject({ name: 'Barrel Large' })
    expect(refresh).toHaveBeenCalled()
  })

  it('Keep the old name puts it back and returns the focus to Change name…', async () => {
    await draw()
    await click(byId('asset-name-change'))
    await typeInto(byId('asset-edit-name') as HTMLInputElement, 'Other')
    await click(byId('asset-save'))
    await settle()
    await click(byId('asset-rename-no'))
    await settle()
    expect(byId('asset-rename-confirm')).toBeNull()
    expect(byId('asset-edit-name-shown')!.textContent).toBe('Barrel')
    expect(document.activeElement).toBe(byId('asset-name-change'))
    expect(updateAsset).not.toHaveBeenCalled()
  })

  it('goes back by the Keep link in the open field too', async () => {
    await draw()
    await click(byId('asset-name-change'))
    await typeInto(byId('asset-edit-name') as HTMLInputElement, 'Changed')
    await click(byId('asset-name-keep'))
    expect(byId('asset-edit-name-shown')!.textContent).toBe('Barrel')
  })
})
