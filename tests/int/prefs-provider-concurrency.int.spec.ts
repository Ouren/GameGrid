// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const savePrefsMock = vi.fn(async () => true)
vi.mock('@/prefs/storage', () => ({
  savePrefs: (...args: unknown[]) => savePrefsMock(...(args as [])),
}))

import { DEFAULT_PREFS } from '@/prefs/constants'
import { PrefsProvider, usePrefs } from '@/prefs/PrefsProvider'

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
})

describe('PrefsProvider concurrency & Zod validation guards', () => {
  let host: HTMLDivElement
  let root: Root
  let api: ReturnType<typeof usePrefs>

  function Probe() {
    api = usePrefs()
    return null
  }

  beforeEach(() => {
    vi.resetModules()
    savePrefsMock.mockClear()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    host.remove()
  })

  it('preserves fast-path writes layered after replaceAll before schema.ts resolves', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          PrefsProvider as React.ComponentType<{ initialPrefs: unknown; profileId: string; children?: React.ReactNode }>,
          { initialPrefs: DEFAULT_PREFS, profileId: '1' },
          React.createElement(Probe),
        ),
      )
    })

    await act(async () => {
      api.replaceAll({ ...DEFAULT_PREFS, density: 'spacious', highlights: [{ bogus: true }] })
      api.set('density', 'compact')
      await (window as Window & { ggFlushPrefs?: () => Promise<void> }).ggFlushPrefs?.()
    })

    expect(api.prefs.density).toBe('compact')
    expect(api.prefs.highlights).toEqual([])
  })

  it('does not cancel pending fileBrowser.savedViews Zod validation when a scalar patch arrives immediately after', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          PrefsProvider as React.ComponentType<{ initialPrefs: unknown; profileId: string; children?: React.ReactNode }>,
          { initialPrefs: DEFAULT_PREFS, profileId: '1' },
          React.createElement(Probe),
        ),
      )
    })

    await act(async () => {
      api.set('fileBrowser', { savedViews: [{ bad: 'view' } as never] })
      api.set('fileBrowser', { layout: 'grid' })
      await (window as Window & { ggFlushPrefs?: () => Promise<void> }).ggFlushPrefs?.()
    })

    expect(api.prefs.fileBrowser.layout).toBe('grid')
    expect(api.prefs.fileBrowser.savedViews).toEqual([])
  })
})
