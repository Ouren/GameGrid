// @vitest-environment jsdom
/** The UI of the top-five integrations: compare helpers, history list and filters, diagnostics, the stale filter. */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { compareHref, counterpart, previousVersion } from '@/components/app/compareTargets'
import { DiagnosticsSettings } from '@/components/app/DiagnosticsSettings'
import { FilterBar } from '@/components/app/FilterBar'
import { formatSize, relativeTime } from '@/components/app/format'
import { HistoryList } from '@/components/app/HistoryList'
import { MAX_DIFF_ROWS, diffMetadata } from '@/components/app/metadataDiff'
import { recentUrl, sinceIso } from '@/components/app/recentQuery'
import type { FilterGroup } from '@/prefs/filterState'
import { PrefsProvider } from '@/prefs/PrefsProvider'

vi.mock('@/components/app/debugActions', () => ({
  applyDebugLogging: vi.fn(async () => undefined),
  getDiskStats: vi.fn(async () => ({ cache: null, db: null })),
  clearCache: vi.fn(async () => null),
}))

describe('compare helpers', () => {
  const f = (id: number, name: string) => ({ id, name })

  it('picks the previous version and its matching file, never the file itself', () => {
    const mine = f(1, 'hero_v3.glb')
    expect(counterpart(mine, [f(2, 'notes.png'), f(3, 'HERO_V3.GLB')])?.id).toBe(3)
    expect(counterpart(mine, [f(4, 'villain.glb'), f(5, 'hero_v2.glb')])?.id).toBe(5)
    expect(counterpart(mine, [f(6, 'a.png'), f(7, 'villain.glb')])?.id).toBe(7)
    expect(counterpart(mine, [mine])).toBeNull()

    const v = (number: number) => ({ versionId: number * 10, number, files: [] })
    expect(previousVersion(4, [v(1), v(3), v(6)])?.number).toBe(3)
    expect(previousVersion(1, [v(5), v(2)])?.number).toBe(2)
    expect(previousVersion(1, [])).toBeNull()
    expect(compareHref(2, 9)).toBe('/compare?a=2&b=9')
  })

  it('lists changed values first, marks one-sided keys, and stays bounded', () => {
    const d = diffMetadata([{ analyzer: 'mesh', data: { tris: 10, size: { x: 1 }, tags: ['a'] } }], [{ analyzer: 'mesh', data: { tris: 12, size: { x: 1 }, extra: true } }])
    expect(d.rows.filter((r) => r.changed).map((r) => r.key)).toEqual(['mesh.extra', 'mesh.tags', 'mesh.tris'])
    expect(d.rows.at(-1)).toEqual({ key: 'mesh.size.x', a: '1', b: '1', changed: false })
    expect(d.rows[0]).toMatchObject({ a: null, b: 'true' })
    const long = diffMetadata([{ analyzer: 'a', data: { s: `${'x'.repeat(400)}1` } }], [{ analyzer: 'a', data: { s: `${'x'.repeat(400)}2` } }])
    expect(long.changed).toBe(1)
    expect(long.rows[0]!.a!.length).toBeLessThan(220)
    const big = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`k${i}`, i]))
    const many = diffMetadata([{ analyzer: 'a', data: big }], [])
    expect(many.rows).toHaveLength(MAX_DIFF_ROWS)
    expect(many.truncated).toBe(true)
  })
})

describe('history filters and formatting', () => {
  const now = new Date(2026, 10, 24, 15, 30).getTime()

  it('turns the period into an ISO start in local time', () => {
    expect(sinceIso('today', '', now)).toBe(new Date(2026, 10, 24).toISOString())
    expect(sinceIso('week', '', now)).toBe(new Date(now - 7 * 86_400_000).toISOString())
    expect(sinceIso('custom', '2026-11-01', now)).toBe(new Date(2026, 10, 1).toISOString())
    expect(sinceIso('custom', '0002-11-01', now)).toBeNull()
    expect(sinceIso('any', '', now)).toBeNull()
    expect(recentUrl({ source: '3', type: 'moved', since: 'any', from: '' }, now)).toBe('/runtime/history?limit=50&source=3&type=moved')
  })

  it('writes sizes and relative times', () => {
    expect(formatSize(1536)).toBe('1.5 KiB')
    expect(formatSize(1500, 'si')).toBe('1.5 kB')
    expect(relativeTime(now - 3 * 60_000, now)).toBe('3 minutes ago')
    expect(relativeTime(now - 26 * 3_600_000, now)).toBe('yesterday')
  })

})

// ------------------------------------------------------------------ components

let responses: (url: string) => Response
const requested: string[] = []
beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = ((media: string) => ({ matches: false, media, onchange: null, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false })) as unknown as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  // jsdom has no layout, and the virtualised log measures its box before it draws rows.
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 320 })
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 600 })
  globalThis.fetch = (async (url: unknown) => {
    requested.push(String(url))
    return String(url).startsWith('/api/') ? new Response('{}') : responses(String(url))
  }) as typeof fetch
})

let root: Root
beforeEach(() => {
  requested.length = 0
  const box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const mount = async (el: React.ReactElement) => {
  const prefs = { initialPrefs: {}, profileId: '1' } as React.ComponentProps<typeof PrefsProvider>
  await act(async () => root.render(React.createElement(MantineProvider, { env: 'test' } as React.ComponentProps<typeof MantineProvider>, React.createElement(PrefsProvider, prefs, el))))
  await tick()
}
const all = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)]
const one = (id: string) => all(id)[0]!
const click = async (el: HTMLElement) => {
  await act(async () => el.click())
  await tick()
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

describe('the history list', () => {
  const event = (id: number, extra: object) => ({ id, fileId: 4, type: 'changed', at: '2026-11-20T10:00:00.000Z', fromPath: null, toPath: null, prevSize: null, size: null, prevChecksum: null, checksum: null, checksumChanged: null, ...extra })

  it('shows events with a word for each type, and pages to older ones with the cursor', async () => {
    responses = (url) => (url.includes('before=7') ? json({ events: [event(3, { type: 'added', size: 5 })], nextBefore: null }) : json({ events: [event(7, { type: 'moved', fromPath: 'a/x.glb', toPath: 'b/x.glb' })], nextBefore: 7 }))
    await mount(React.createElement(HistoryList, { url: '/files/4/history?limit=50', emptyText: 'none' }))
    expect(one('history-row').textContent).toContain('Moved')
    expect(one('history-row').textContent).toContain('a/x.glb → b/x.glb')
    await click(one('history-older'))
    expect(requested).toContain('/files/4/history?limit=50&before=7')
    expect(all('history-row').map((r) => r.dataset.type)).toEqual(['moved', 'added'])
    expect(all('history-older')).toHaveLength(0)

    // Nothing to show, then a route that fails.
    responses = () => json({ events: [], nextBefore: null })
    await mount(React.createElement(HistoryList, { url: '/runtime/history?limit=50', emptyText: 'Nothing here.' }))
    expect(one('history-empty').textContent).toBe('Nothing here.')
    responses = () => json({ error: 'x' }, 500)
    await mount(React.createElement(HistoryList, { url: '/runtime/history?limit=50&type=moved', emptyText: 'Nothing here.' }))
    expect(one('history-error')).toBeDefined()
  })
})

describe('diagnostics', () => {
  it('shows the log tail and locks the switch when the environment forces debug logging', async () => {
    responses = () => json({ lines: ['one', 'two'], truncated: true, sizeBytes: 2048 })
    await mount(React.createElement(DiagnosticsSettings, { debugForced: true }))
    expect(all('log-line').map((l) => l.textContent)).toEqual(['one', 'two'])
    expect(one('log-summary').textContent).toContain('The last 2 lines')
    const sw = one('pref-debug-logging') as HTMLInputElement
    expect(sw.disabled).toBe(true)
    expect(sw.checked).toBe(true)
    expect(document.body.textContent).toContain('Forced by environment')
  })

  it('turns debug logging on and reports a log it cannot read', async () => {
    const { applyDebugLogging } = await import('@/components/app/debugActions')
    responses = () => json({ error: 'could not read the log' }, 500)
    await mount(React.createElement(DiagnosticsSettings, {}))
    expect(one('log-error')).toBeDefined()
    await click(one('pref-debug-logging'))
    expect((one('pref-debug-logging') as HTMLInputElement).checked).toBe(true)
    expect(applyDebugLogging).toHaveBeenCalledWith(true)
  })
})

describe('the stale exports filter button', () => {
  it('adds and removes the tag condition', async () => {
    let latest: FilterGroup = { mode: 'all', clauses: [] }
    function Harness() {
      const [group, setGroup] = React.useState<FilterGroup>(latest)
      const change = (next: FilterGroup) => {
        latest = next
        setGroup(next)
      }
      return React.createElement(FilterBar, { group, onChange: change })
    }
    await mount(React.createElement(Harness))
    await click(one('filter-stale'))
    expect(latest.clauses).toEqual([{ field: 'tag', op: 'is', value: 'stale-export' }])
    expect(one('filter-stale').getAttribute('aria-pressed')).toBe('true')
    await click(one('filter-stale'))
    expect(latest.clauses).toEqual([])
  })
})
