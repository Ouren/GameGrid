// @vitest-environment jsdom
/**
 * The delete question on an asset or version page. When a delete is refused because what it would remove changed since the
 * user looked, the question shows the current counts, so the next "Yes" is for what they can see and can succeed.
 * Module under test: DeleteEntity.tsx. The server actions are replaced by stubs.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const actions = vi.hoisted(() => ({ deleteFacts: vi.fn(), deleteAsset: vi.fn(), deleteVersion: vi.fn(), removeFileFromAsset: vi.fn() }))
vi.mock('@/components/app/entityActions', () => actions)
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }) }))

import { DeleteEntity } from '@/components/app/DeleteEntity'

const facts = (notes: number) => ({ versions: 2, reviews: 0, publishes: 0, notes, tags: 0, tasks: 0 })
let host: HTMLDivElement
let root: Root
beforeAll(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as never
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.clearAllMocks()
})
const q = <T extends HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
const click = async (id: string) => {
  await act(async () => q(id)!.click())
  await act(async () => void (await new Promise((r) => setTimeout(r, 0))))
}

describe('a delete that is refused because the counts changed', () => {
  it('shows the current counts, and the next Yes is sent with them', async () => {
    actions.deleteFacts.mockResolvedValueOnce(facts(0)).mockResolvedValueOnce(facts(3))
    actions.deleteAsset.mockResolvedValueOnce({ ok: false, error: 'This changed since you looked: check again.' }).mockResolvedValueOnce({ ok: true, assetId: null })
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
    await act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, React.createElement(DeleteEntity, { kind: 'asset', id: 5, name: 'Grunt' }))))

    await click('asset-delete')
    expect(q('asset-delete-ask')!.textContent).not.toContain('note')

    await click('asset-delete-confirm')
    expect(q('asset-delete-ask')!.textContent).toContain('This changed since you looked')
    expect(q('asset-delete-ask')!.textContent).toContain('3 notes')

    await click('asset-delete-confirm')
    expect(actions.deleteAsset).toHaveBeenNthCalledWith(1, 5, facts(0))
    expect(actions.deleteAsset).toHaveBeenNthCalledWith(2, 5, facts(3))
  })
})
