// @vitest-environment jsdom
/**
 * Create asset in the Files selection bar: the name and type are filled from the files; the name is text until the
 * person chooses to change it; what they typed is never overwritten; a name already taken is said before Create.
 * Module under test: SelectionBar.tsx (the server actions are replaced). The name rules are in
 * asset-from-files.int.spec.ts.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const suggest = vi.fn()
const create = vi.fn()
const list = vi.fn()
vi.mock('@/components/app/assetActions', () => ({
  suggestAssetFromFiles: (ids: number[]) => suggest(ids),
  createAssetFromFiles: (...a: unknown[]) => create(...a),
  listAssets: () => list(),
  addVersionToAsset: vi.fn(),
  referencedDependenciesForFiles: vi.fn().mockResolvedValue({ ids: [] }),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }))

import { SelectionBar } from '@/components/app/SelectionBar'

beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  suggest.mockReset()
  create.mockReset()
  list.mockReset()
  suggest.mockImplementation(async (ids: number[]) => (ids.length > 1 ? { name: 'hero', type: 'other', bySchema: false } : { name: 'RockCliff', type: 'prop', bySchema: true }))
  list.mockResolvedValue([{ id: 7, name: 'Barrel' }])
  create.mockResolvedValue({ ok: true, assetId: 1, versionId: 2 })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (selected: number[]) => act(async () => root.render(React.createElement(MantineProvider, null, React.createElement(SelectionBar, { selected, onClear: () => {} }))))
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click())
const typeInto = (el: HTMLInputElement, value: string) =>
  act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    set.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
const value = (id: string) => (byId(id) as HTMLInputElement | HTMLSelectElement).value

describe('Create asset from files', () => {
  it('fills the name and type when it opens, shows the name as text, and creates without touching either', async () => {
    await draw([1])
    await click(byId('create-asset-open'))
    await settle()
    expect(byId('asset-name-shown')!.textContent).toBe('RockCliff')
    expect(byId('asset-name')).toBeNull() // no field until the person asks
    expect(value('asset-type')).toBe('prop')
    await click(byId('create-asset-confirm'))
    expect(create).toHaveBeenCalledWith('RockCliff', 'prop', [1])
  })

  it('changing the name is a deliberate step: the field opens with the focus, with the reason, and Use the file’s name goes back', async () => {
    await draw([1])
    await click(byId('create-asset-open'))
    await settle()
    await click(byId('asset-name-change'))
    expect(document.activeElement).toBe(byId('asset-name'))
    expect(host.textContent).toContain('what tasks, versions and GitHub’s Asset field show')
    await typeInto(byId('asset-name') as HTMLInputElement, 'My own')
    expect(value('asset-name')).toBe('My own')
    await click(byId('asset-name-reset'))
    await settle()
    expect(byId('asset-name')).toBeNull()
    expect(byId('asset-name-shown')!.textContent).toBe('RockCliff')
    expect(document.activeElement).toBe(byId('asset-name-change'))
  })

  it('never overwrites a name that was typed, and refills one that was not when the selection changes', async () => {
    await draw([1])
    await click(byId('create-asset-open'))
    await settle()
    await draw([1, 2])
    await settle()
    expect(byId('asset-name-shown')!.textContent).toBe('hero') // not typed: refilled
    await click(byId('asset-name-change'))
    await typeInto(byId('asset-name') as HTMLInputElement, 'Mine')
    await draw([3])
    await settle()
    expect(value('asset-name')).toBe('Mine') // typed: kept
  })

  it('says before Create that an asset of that name exists, links to it, offers the version route, and does not block', async () => {
    suggest.mockResolvedValue({ name: 'barrel', type: 'prop', bySchema: false })
    await draw([1])
    await click(byId('create-asset-open'))
    await settle()
    const notice = byId('asset-name-exists')!
    expect(notice.textContent).toContain('An asset named “Barrel” already exists')
    expect(byId('asset-name-exists-link')!.getAttribute('href')).toBe('/assets/7')
    expect(byId('asset-name-exists-version')!.textContent).toContain('Add as new version of “Barrel”')
    expect((byId('create-asset-confirm') as HTMLButtonElement).disabled).toBe(false)
  })
})
