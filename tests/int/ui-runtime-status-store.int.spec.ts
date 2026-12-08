// @vitest-environment jsdom
/**
 * Unit tests for the shared runtime status store: the one event stream's reconnect backoff, the one shared
 * /runtime/status read with polling only while something moves or the stream is down, and the status row that
 * shows no pill for a healthy idle folder.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { RuntimeStatus } from '@/components/app/RuntimeStatus'
import { RuntimeStatusProvider, STATUS_POLL_MS, type SourceStatus } from '@/components/app/RuntimeStatusProvider'
import { RECONNECT_BASE_MS, RECONNECT_MAX_MS, useRuntimeEvents, useRuntimeStreamConnected, type RuntimeEvent } from '@/components/app/useRuntimeEvents'

class FakeEventSource {
  static all: FakeEventSource[] = []
  onopen: ((e: Event) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  closed = false
  private listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>()
  constructor(public url: string) {
    FakeEventSource.all.push(this)
  }
  addEventListener(name: string, fn: (e: MessageEvent<string>) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn])
  }
  close() {
    this.closed = true
  }
  open() {
    this.onopen?.(new Event('open'))
  }
  fail() {
    this.onerror?.(new Event('error'))
  }
  send(name: string, data: unknown) {
    for (const fn of this.listeners.get(name) ?? []) fn({ data: JSON.stringify(data) } as MessageEvent<string>)
  }
}
const live = () => FakeEventSource.all.filter((x) => !x.closed)
const latest = () => FakeEventSource.all[FakeEventSource.all.length - 1]!

let statusBody: { sources: SourceStatus[] } = { sources: [] }
let statusOk = true
const calls: { url: string; method: string }[] = []
const statusReads = () => calls.filter((c) => c.url === '/runtime/status').length

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const healthy = (id: string | number): SourceStatus => ({ id, state: 'watching', phase: 'idle', pendingAnalysis: 0 })

const realEventSource = globalThis.EventSource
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
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const u = String(url)
    calls.push({ url: u, method: init?.method ?? 'GET' })
    if (u === '/runtime/status') return statusOk ? json(statusBody) : json({ error: 'down' }, 500)
    if (u.endsWith('/rescan')) return json({ started: true })
    return json({}, 404)
  }) as typeof fetch
})
afterAll(() => {
  globalThis.EventSource = realEventSource
})

let root: Root
let box: HTMLDivElement

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  FakeEventSource.all = []
  calls.length = 0
  statusBody = { sources: [] }
  statusOk = true
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})

afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.useRealTimers()
})

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const mount = async (node: React.ReactElement) => {
  await act(async () => root.render(React.createElement(MantineProvider, null, node)))
  await advance(1)
}
const all = (tid: string): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${tid}"]`))
const rows = (...ids: string[]) =>
  React.createElement(
    RuntimeStatusProvider,
    null,
    ids.map((id) => React.createElement(RuntimeStatus, { key: id, sourceId: id, beside: React.createElement('span', { 'data-testid': `beside-${id}` }) })),
  )
const openStream = async () => {
  await act(async () => latest().open())
  await advance(1)
}

describe('useRuntimeEvents', () => {
  const seen: RuntimeEvent[] = []
  const up: boolean[] = []
  function Probe() {
    useRuntimeEvents((e) => seen.push(e))
    up.push(useRuntimeStreamConnected())
    return null
  }
  beforeEach(() => {
    seen.length = 0
    up.length = 0
  })

  it('shares one stream, reconnects on a growing capped delay, and says "reconnected" only after a failure', async () => {
    await mount(React.createElement(React.Fragment, null, React.createElement(Probe), React.createElement(Probe)))
    expect(FakeEventSource.all).toHaveLength(1)
    expect(latest().url).toBe('/runtime/events')
    await openStream()
    expect(up.at(-1)).toBe(true)
    expect(seen.filter((e) => e.name === 'reconnected')).toHaveLength(0)

    // Fail repeatedly: each wait doubles from the base, and never passes the cap.
    const waits: number[] = []
    for (let i = 0; i < 8; i++) {
      const before = FakeEventSource.all.length
      await act(async () => latest().fail())
      expect(FakeEventSource.all[before - 1]!.closed).toBe(true)
      expect(up.at(-1)).toBe(false)
      const want = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** i)
      await advance(want - 1)
      expect(FakeEventSource.all.length, `no retry before ${want} ms`).toBe(before)
      await advance(1)
      expect(FakeEventSource.all.length).toBe(before + 1)
      waits.push(want)
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000])
    expect(live()).toHaveLength(1)

    await openStream()
    expect(up.at(-1)).toBe(true)
    const reconnects = seen.filter((e) => e.name === 'reconnected')
    // Both subscribers on the one stream hear it, once each.
    expect(reconnects).toHaveLength(2)
    expect(reconnects[0]!.data).toEqual({})

    // After a good open the backoff starts again from the base.
    const before = FakeEventSource.all.length
    await act(async () => latest().fail())
    await advance(RECONNECT_BASE_MS)
    expect(FakeEventSource.all.length).toBe(before + 1)
  })

  it('clears a waiting reconnect when the last subscriber unmounts', async () => {
    await mount(React.createElement(Probe))
    await act(async () => latest().fail())
    const count = FakeEventSource.all.length
    await act(async () => root.unmount())
    root = createRoot(box)
    await advance(RECONNECT_MAX_MS * 2)
    expect(FakeEventSource.all.length).toBe(count)
    expect(live()).toHaveLength(0)
  })

  it('closes the stream when the last subscriber unmounts and opens a fresh one for the next', async () => {
    await mount(React.createElement(Probe))
    await openStream()
    await act(async () => root.unmount())
    expect(live()).toHaveLength(0)
    root = createRoot(box)
    await mount(React.createElement(Probe))
    expect(live()).toHaveLength(1)
    await openStream()
    // A fresh page stream is not a reconnect.
    expect(seen.filter((e) => e.name === 'reconnected')).toHaveLength(0)
  })
})

describe('RuntimeStatusProvider', () => {
  it('reads /runtime/status once for every row, and not at all on a timer while healthy with the stream open', async () => {
    statusBody = { sources: [healthy('1'), healthy('2'), healthy(3)] }
    await mount(rows('1', '2', '3'))
    expect(statusReads()).toBe(1)
    expect(FakeEventSource.all).toHaveLength(1)
    await openStream()
    const after = statusReads()
    await advance(STATUS_POLL_MS * 5)
    expect(statusReads()).toBe(after)
    expect(all('runtime-status').map((el) => el.dataset.state)).toEqual(['watching', 'watching', 'watching'])
  })

  it('reads again on a sourceStatus event and on a reconnect', async () => {
    statusBody = { sources: [healthy('1')] }
    await mount(rows('1'))
    await openStream()
    const base = statusReads()
    statusBody = { sources: [{ ...healthy('1'), state: 'offline' }] }
    await act(async () => latest().send('sourceStatus', { sourceId: '1', state: 'offline' }))
    await advance(1)
    expect(statusReads()).toBe(base + 1)
    expect(all('runtime-status')[0]!.dataset.state).toBe('offline')

    statusBody = { sources: [healthy('1')] }
    await act(async () => latest().fail())
    await advance(RECONNECT_BASE_MS)
    const beforeOpen = statusReads()
    await openStream()
    expect(statusReads()).toBeGreaterThan(beforeOpen)
    expect(all('runtime-status')[0]!.dataset.state).toBe('watching')
  })

  it('polls every 3 s while a source scans, then stops once all are idle', async () => {
    statusBody = { sources: [healthy('1'), { ...healthy('2'), phase: 'scanning', filesSeen: 1, filesTotal: 4 }] }
    await mount(rows('1', '2'))
    await openStream()
    const base = statusReads()
    await advance(STATUS_POLL_MS)
    expect(statusReads()).toBe(base + 1)
    await advance(STATUS_POLL_MS)
    expect(statusReads()).toBe(base + 2)

    statusBody = { sources: [healthy('1'), healthy('2')] }
    await advance(STATUS_POLL_MS)
    const quiet = statusReads()
    await advance(STATUS_POLL_MS * 4)
    expect(statusReads()).toBe(quiet)
  })

  it.each(['starting', 'offline', 'error'])('polls every 3 s while a source is %s', async (state) => {
    statusBody = { sources: [{ ...healthy('1'), state }] }
    await mount(rows('1'))
    await openStream()
    const base = statusReads()
    await advance(STATUS_POLL_MS * 2)
    expect(statusReads()).toBe(base + 2)
  })

  it('polls every 3 s while the event stream is down, even with every source healthy', async () => {
    statusBody = { sources: [healthy('1')] }
    await mount(rows('1'))
    await openStream()
    await act(async () => latest().fail())
    const base = statusReads()
    // The reconnect waits grow faster than the poll: the poll keeps the row current meanwhile.
    for (let i = 1; i <= 3; i++) {
      await act(async () => {
        if (!latest().closed) latest().fail()
      })
      await advance(STATUS_POLL_MS)
      expect(statusReads()).toBeGreaterThanOrEqual(base + i)
    }
    // Let the waiting retry make its new stream, then open it.
    await advance(RECONNECT_MAX_MS)
    expect(latest().closed).toBe(false)
    await openStream()
    const reopened = statusReads()
    await advance(STATUS_POLL_MS * 4)
    expect(statusReads()).toBe(reopened)
  })

  it('polls while /runtime/status cannot be read, and shows "unknown"', async () => {
    statusOk = false
    await mount(rows('1'))
    await openStream()
    expect(all('runtime-status')[0]!.dataset.state).toBe('unknown')
    const base = statusReads()
    await advance(STATUS_POLL_MS)
    expect(statusReads()).toBe(base + 1)
  })
})

describe('RuntimeStatus', () => {
  const badge = (row: HTMLElement) => row.querySelector('.mantine-Badge-root')

  it('shows no pill for a healthy idle folder, keeps its state for a screen reader, and keeps everything else', async () => {
    statusBody = { sources: [healthy('1')] }
    await mount(rows('1'))
    const row = all('runtime-status')[0]!
    expect(row.dataset.state).toBe('watching')
    expect(row.dataset.phase).toBe('idle')
    expect(badge(row)).toBeNull()
    expect(row.textContent).toContain('Source status: watching')
    expect(row.querySelector('[data-testid="beside-1"]')).not.toBeNull()
    const rescan = row.querySelector<HTMLButtonElement>('[data-testid="rescan"]')!
    expect(rescan.disabled).toBe(false)
    await act(async () => rescan.click())
    await advance(1)
    expect(calls.some((c) => c.url === '/runtime/sources/1/rescan' && c.method === 'POST')).toBe(true)
    expect(row.textContent).toContain('Rescan started.')
  })

  it.each([
    ['starting', 'idle'],
    ['offline', 'idle'],
    ['error', 'idle'],
    ['watching', 'scanning'],
  ] as const)('shows the pill for %s (%s)', async (state, phase) => {
    statusBody = { sources: [{ ...healthy('1'), state, phase, filesSeen: 2, filesTotal: 5 }] }
    await mount(rows('1'))
    const row = all('runtime-status')[0]!
    expect(row.dataset.state).toBe(state)
    expect(row.dataset.phase).toBe(phase)
    expect(badge(row)?.getAttribute('aria-label')).toBe(`Source status: ${state}`)
    expect(badge(row)?.textContent).toBe(state)
    expect(row.querySelector('[data-testid="beside-1"]')).not.toBeNull()
    expect(row.querySelector('[data-testid="rescan"]')).not.toBeNull()
    if (phase === 'scanning') expect(row.querySelector('[data-testid="scan-progress"]')?.textContent).toContain('Scanning: 2 of 5 files')
  })

  it('shows the pill for a folder that is not started, and the pending analysis and unreadable folders', async () => {
    statusBody = { sources: [{ ...healthy('2'), pendingAnalysis: 4, lastReconcile: { unreadableFolders: ['locked'], unreadableTotal: 3 } }] }
    await mount(rows('1', '2'))
    const [missing, pending] = all('runtime-status')
    expect(missing!.dataset.state).toBe('not started')
    expect(badge(missing!)?.textContent).toBe('not started')
    expect(badge(pending!)).toBeNull()
    expect(pending!.textContent).toContain('4 waiting for analysis')
    expect(pending!.querySelector('[data-testid="unreadable-folders"]')?.textContent).toContain("3 folders couldn't be read: locked (and 2 more)")
  })

  it('reads its own status when no provider is mounted', async () => {
    statusBody = { sources: [{ ...healthy('7'), state: 'error' }] }
    await mount(React.createElement(RuntimeStatus, { sourceId: '7' }))
    expect(statusReads()).toBe(1)
    expect(all('runtime-status')[0]!.dataset.state).toBe('error')
  })
})
