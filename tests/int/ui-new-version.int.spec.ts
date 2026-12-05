// @vitest-environment jsdom
/**
 * Behaviour tests for the inline `+ New version` form on `/assets/[id]`: quick-select of latest
 * version / asset files, file search, submission through `addVersionToAsset`, refresh, and error
 * handling.
 */
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { NewVersionForm } from '@/components/app/NewVersionForm'
import { PrefsProvider } from '@/prefs/PrefsProvider'

const refresh = vi.fn()
const addVersionToAsset = vi.fn()
const searchFilesToAdd = vi.fn()

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/components/app/assetActions', () => ({
  addVersionToAsset: (...args: unknown[]) => addVersionToAsset(...args),
  searchFilesToAdd: (...args: unknown[]) => searchFilesToAdd(...args),
}))

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = (() => ({
    matches: false,
    media: '',
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

let root: Root
let box: HTMLDivElement
beforeEach(() => {
  refresh.mockReset()
  addVersionToAsset.mockReset()
  searchFilesToAdd.mockReset()
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

type ShellProps = React.ComponentProps<typeof PrefsProvider>
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))
const render = async (el: React.ReactElement) => {
  await act(async () => root.render(React.createElement(PrefsProvider, { initialPrefs: {}, profileId: '1' } as ShellProps, el)))
  await tick()
}
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
const click = async (el: HTMLElement) => {
  await act(async () => el.click())
  await tick()
}
const type = async (input: HTMLInputElement, value: string) => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('NewVersionForm', () => {
  it('opens, quick-selects latest version files, searches and adds another file, and creates v(n+1)', async () => {
    searchFilesToAdd.mockResolvedValue([{ id: 42, name: 'hero_v3.glb', relPath: 'art/hero_v3.glb' }])
    addVersionToAsset.mockResolvedValue({ ok: true, versionId: 99 })

    await render(
      React.createElement(NewVersionForm, {
        assetId: 7,
        nextVersionNumber: 3,
        latestVersion: { number: 2, files: [{ id: 10, name: 'hero_v2.glb', relPath: 'art/hero_v2.glb' }] },
        assetFiles: [],
      }),
    )

    const openBtn = byId<HTMLButtonElement>('new-version-open')!
    expect(openBtn.getAttribute('aria-expanded')).toBe('false')
    expect(byId('new-version-form')).toBeNull()

    await click(openBtn)
    expect(openBtn.getAttribute('aria-expanded')).toBe('true')
    expect(byId('new-version-form')).not.toBeNull()
    expect(byId<HTMLButtonElement>('new-version-submit')!.disabled).toBe(true)

    // Quick-select v2 files
    await click(byId<HTMLButtonElement>('new-version-use-latest')!)
    expect(byId('new-version-selected-count')?.textContent).toBe('Selected files (1)')
    expect(byId<HTMLButtonElement>('new-version-submit')!.disabled).toBe(false)

    // Search for a new export and add it
    await type(byId<HTMLInputElement>('new-version-file-search')!, 'hero_v3')
    await click(byId<HTMLButtonElement>('new-version-file-search-submit')!)
    expect(searchFilesToAdd).toHaveBeenCalledWith('hero_v3')

    const addBtn = byId<HTMLButtonElement>('new-version-search-add')!
    await click(addBtn)
    expect(addBtn.disabled).toBe(true)
    expect(byId('new-version-selected-count')?.textContent).toBe('Selected files (2)')

    // Remove the old file, enter a description, and submit
    const removeButtons = document.querySelectorAll<HTMLButtonElement>('[data-testid="new-version-selected-remove"]')
    await click(removeButtons[0]!)
    expect(byId('new-version-selected-count')?.textContent).toBe('Selected files (1)')

    await type(byId<HTMLInputElement>('new-version-description')!, 'Fixed UVs')
    await click(byId<HTMLButtonElement>('new-version-submit')!)

    expect(addVersionToAsset).toHaveBeenCalledWith(7, [42], 'Fixed UVs')
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(byId('new-version-form')).toBeNull()
    expect(byId('new-version-status')?.textContent).toContain('Created v3.')
    expect(byId('new-version-created-link')?.getAttribute('href')).toBe('/versions/99')
    expect(byId('new-version-created-link')?.textContent).toBe('Open v3')
  })

  it('works for 0-version assets and reports server errors without losing selection', async () => {
    addVersionToAsset.mockResolvedValue({ ok: false, error: 'Select at least one file that is not a code file.' })

    await render(
      React.createElement(NewVersionForm, {
        assetId: 8,
        nextVersionNumber: 1,
        latestVersion: null,
        assetFiles: [{ id: 5, name: 'crate.png', relPath: 'art/crate.png' }],
      }),
    )

    await click(byId<HTMLButtonElement>('new-version-open')!)
    expect(byId('new-version-use-latest')).toBeNull()
    await click(byId<HTMLButtonElement>('new-version-use-asset-files')!)
    await click(byId<HTMLButtonElement>('new-version-submit')!)

    expect(addVersionToAsset).toHaveBeenCalledWith(8, [5], '')
    expect(refresh).not.toHaveBeenCalled()
    expect(byId('new-version-error')?.textContent).toContain('Select at least one file that is not a code file.')
    expect(byId('new-version-selected-count')?.textContent).toBe('Selected files (1)')

    // Cancel closes the form and returns focus to the open button
    await click(byId<HTMLButtonElement>('new-version-cancel')!)
    expect(byId('new-version-form')).toBeNull()
    expect(document.activeElement).toBe(byId('new-version-open'))
  })
})
