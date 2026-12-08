// @vitest-environment jsdom
/**
 * CommandPalette stays mounted for the session; verify project and profile switches
 * clear cached search hits immediately and re-query when open.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const push = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))

// The palette searches through GET /runtime/palette; this fake answers with whatever the test's search returns.
const searchPaletteAction = vi.fn()
vi.stubGlobal('fetch', async (url: string) => {
  const q = new URL(url, 'http://127.0.0.1').searchParams.get('q') ?? ''
  const hits = await searchPaletteAction(q)
  return new Response(JSON.stringify({ hits }), { status: 200 })
})
vi.mock('@/components/app/runtimeActivity', () => ({ useModalPause: () => undefined }))
vi.mock('@/prefs/PrefsProvider', () => ({
  usePrefs: () => ({ prefs: { appearance: { theme: 'system' }, density: 'comfortable' }, set: () => undefined, syncCurrentProject: () => undefined }),
}))
vi.mock('@/components/app/projectSelectActions', () => ({
  listProjects: async () => ({ projects: [{ id: 1, name: 'Alpha' }], current: 1 }),
  selectProject: async () => ({ ok: true, id: 1 }),
}))

import { CommandPalette } from '@/components/app/CommandPalette'
import { announceProfileChange } from '@/components/app/profileApi'
import { announceProjectsChange } from '@/components/app/projectView'
import type { PaletteHit } from '@/model/palette'

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({
    matches: false,
    media,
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
  Element.prototype.scrollIntoView = () => {}
})

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  push.mockReset()
  searchPaletteAction.mockReset()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const wait = (ms = 30) => act(async () => new Promise<void>((r) => setTimeout(r, ms)))

function hit(id: string, label: string): PaletteHit {
  return { id, group: 'Assets', label, href: `/assets/${id}` }
}

describe('CommandPalette scope invalidation', () => {
  it('clears cached hits when projects change while closed and re-queries when open or when profile changes', async () => {
    let projectName = 'ProjectAlphaHero'
    searchPaletteAction.mockImplementation(async () => [hit('1', projectName)])

    const renderPalette = async (open: boolean) => {
      await act(async () =>
        root.render(
          React.createElement(
            MantineProvider,
            null,
            React.createElement(CommandPalette, { open, onOpenChange: () => undefined }),
          ),
        ),
      )
      await wait()
    }

    // Open in Project A: shows ProjectAlphaHero.
    await renderPalette(true)
    expect(document.body.textContent).toContain('ProjectAlphaHero')

    // Close and switch project while closed -> cached hits cleared before next open resolves.
    await renderPalette(false)
    let resolveNext!: (rows: PaletteHit[]) => void
    searchPaletteAction.mockImplementationOnce(
      () =>
        new Promise<PaletteHit[]>((resolve) => {
          resolveNext = resolve
        }),
    )
    await act(async () => {
      announceProjectsChange('settings')
    })

    // Reopen while Project B search is still pending: ProjectAlphaHero must NOT flash.
    await renderPalette(true)
    expect(document.body.textContent).not.toContain('ProjectAlphaHero')

    // Resolve Project B search while open.
    projectName = 'ProjectBetaKnight'
    await act(async () => {
      resolveNext([hit('2', 'ProjectBetaKnight')])
    })
    await wait()
    expect(document.body.textContent).toContain('ProjectBetaKnight')

    // Switch profile while open: immediately clears old hits and re-queries.
    projectName = 'ProfileTwoArcher'
    await act(async () => {
      announceProfileChange()
    })
    await wait()
    expect(document.body.textContent).not.toContain('ProjectBetaKnight')
    expect(document.body.textContent).toContain('ProfileTwoArcher')
  })
})
