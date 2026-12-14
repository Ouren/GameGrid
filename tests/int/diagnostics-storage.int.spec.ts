// @vitest-environment jsdom
/** Settings > Diagnostics: database / cache sizes, writer figures, and the two-step "Clear cache". */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { DiagnosticsSettings } from '@/components/app/DiagnosticsSettings'
import { PrefsProvider } from '@/prefs/PrefsProvider'

const actions = vi.hoisted(() => ({
  applyDebugLogging: vi.fn(async () => undefined),
  getDiskStats: vi.fn(async () => ({ cache: { bytes: 2048, files: 3 }, db: { dbBytes: 4096, walBytes: 1024, shmBytes: 0 } }) as { cache: { bytes: number; files: number } | null; db: object | null }),
  clearCache: vi.fn(async () => ({ removedFiles: 3, removedBytes: 2048 }) as { removedFiles: number; removedBytes: number } | null),
}))
vi.mock('@/components/app/debugActions', () => actions)

let root: Root
let health: Response
beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({ matches: false, media, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  globalThis.fetch = (async (url: unknown) => (String(url) === '/health' ? health.clone() : new Response(JSON.stringify({ lines: [], truncated: false, sizeBytes: 0 })))) as typeof fetch
})
beforeEach(() => {
  health = new Response(JSON.stringify({ ok: true, journalMode: 'wal', busyTimeout: 5000, writer: { transactions: 12, waited: 2, maxQueue: 3, thread: true } }))
  actions.getDiskStats.mockClear()
  actions.clearCache.mockClear()
  const box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const mount = async () => {
  const prefs = { initialPrefs: {}, profileId: '1' } as React.ComponentProps<typeof PrefsProvider>
  await act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, React.createElement(PrefsProvider, prefs, React.createElement(DiagnosticsSettings, {})))))
  await tick()
  await tick()
}
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const click = async (el: HTMLElement) => {
  await act(async () => el.click())
  await tick()
}

describe('Diagnostics storage', () => {
  it('shows database, write-ahead log, cache and writer figures', async () => {
    await mount()
    expect(find('diag-db-size')?.textContent).toMatch(/Database 4(\.0)? KiB.*write-ahead log 1(\.0)? KiB/)
    expect(find('diag-cache-size')?.textContent).toContain('3 files')
    expect(find('diag-cache-size')?.textContent).toMatch(/2(\.0)? KiB/)
    expect(find('diag-writer')?.textContent).toContain('12 transactions')
    expect(find('diag-writer')?.textContent).toContain('longest queue 3')
  })

  it('leaves out what is not there: no writer in /health, no cache folder', async () => {
    health = new Response(JSON.stringify({ ok: true }))
    actions.getDiskStats.mockResolvedValueOnce({ cache: null, db: null })
    await mount()
    expect(find('diag-writer')).toBeNull()
    expect(find('diag-cache-size')).toBeNull()
    expect(find('diag-db-size')).toBeNull()
    expect(find('cache-clear')).toBeNull()
  })

  it('asks before clearing the cache, and clears only after the second step', async () => {
    await mount()
    await click(find('cache-clear')!)
    expect(actions.clearCache).not.toHaveBeenCalled()
    expect(find('cache-clear-ask')).not.toBeNull()
    // Keep: nothing is cleared.
    await click(find('cache-clear-keep')!)
    expect(actions.clearCache).not.toHaveBeenCalled()
    expect(find('cache-clear-ask')).toBeNull()

    await click(find('cache-clear')!)
    await click(find('cache-clear-confirm')!)
    expect(actions.clearCache).toHaveBeenCalledTimes(1)
    expect(find('cache-clear-note')?.textContent).toContain('Removed 3 cached files')
    // The sizes are read again afterwards.
    expect(actions.getDiskStats.mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('says so when clearing fails', async () => {
    actions.clearCache.mockRejectedValueOnce(new Error('boom'))
    await mount()
    await click(find('cache-clear')!)
    await click(find('cache-clear-confirm')!)
    expect(find('cache-clear-note')?.textContent).toBe('Could not clear the cache.')
  })
})
