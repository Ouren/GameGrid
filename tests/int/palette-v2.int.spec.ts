// @vitest-environment jsdom
/**
 * Ctrl+K palette v2: project-scoped file search over the file browser's cached rows, the GET /runtime/palette
 * route, and the palette's fetch (abort, debounce), recent entries and client commands.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { BrowserRow } from '@/components/app/browserActions'
import type { PaletteHit } from '@/model/palette'

process.env.PAYLOAD_SECRET ||= 'test-secret'

// ---------------------------------------------------------------- server fakes

type FindArgs = { collection: string; where?: unknown }
const finds: FindArgs[] = []
const SOURCES_BY_PROJECT: Record<number, string[]> = { 1: ['1', '2'], 2: ['3'] }
const fakePayload = {
  find: vi.fn(async (args: FindArgs) => {
    finds.push(args)
    if (args.collection === 'folder-sources') {
      const pid = Number((args.where as { project: { equals: number } }).project.equals)
      return { docs: (SOURCES_BY_PROJECT[pid] ?? []).map((id) => ({ id: Number(id), name: `Source ${id}` })) }
    }
    if (args.collection === 'assets') return { docs: [{ id: 41, name: 'Hero Character', assetType: 'character', status: 'todo' }] }
    return { docs: [] }
  }),
}
vi.mock('@/lib/getAppPayload', () => ({ getAppPayload: async () => fakePayload }))

let currentProject: { id: number; name: string } | Error = { id: 1, name: 'Alpha' }
vi.mock('@/components/app/workspaceContext', () => ({
  getRequestProject: async () => {
    if (currentProject instanceof Error) throw currentProject
    return currentProject
  },
}))

/** Puts rows in the file browser's shared cache (`globalThis.__ggBrowserCache`) so `loadRows` reads them, not the database. */
function seedBrowserCache(rows: BrowserRow[], hidden: number[] = []) {
  ;(globalThis as unknown as { __ggBrowserCache: unknown }).__ggBrowserCache = {
    cache: { at: Date.now() + 60_000, rows, hidden: new Set(hidden), ide: new Map() },
    inflight: null,
  }
}

const row = (id: number, sourceId: string, relPath: string, cls = 'image'): BrowserRow => ({
  id,
  sourceId,
  name: relPath.slice(relPath.lastIndexOf('/') + 1),
  relPath,
  ext: relPath.slice(relPath.lastIndexOf('.') + 1),
  assetType: cls === 'code' ? 'script' : 'texture',
  class: cls,
  status: 'ok',
  size: 1,
  mtimeMs: 0,
})

const ROWS: BrowserRow[] = [
  row(1, '1', 'art/hero.png'),
  row(2, '1', 'scripts/hero.gd', 'code'),
  row(3, '1', 'art/hero.png.import', 'other'),
  row(4, '3', 'other/hero_other.png'),
  row(5, '2', 'anim/superhero_walk.png'),
  row(6, '2', 'hero/idle.png'),
  row(7, '1', 'Hero'),
]

// ---------------------------------------------------------------- client fakes

const push = vi.fn()
const refresh = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }))
vi.mock('@/components/app/runtimeActivity', () => ({ useModalPause: () => undefined }))

const setPref = vi.fn()
const syncCurrentProject = vi.fn()
// What the profile's preferences hold for the palette (they outlive a restart; session storage does not).
let savedRecents: Record<string, unknown> | undefined
vi.mock('@/prefs/PrefsProvider', () => ({
  usePrefs: () => ({ prefs: { appearance: { theme: 'system' }, density: 'comfortable', paletteRecents: savedRecents }, set: setPref, syncCurrentProject }),
}))

const listProjects = vi.fn()
const selectProject = vi.fn()
vi.mock('@/components/app/projectSelectActions', () => ({
  listProjects: (...a: unknown[]) => listProjects(...a),
  selectProject: (...a: unknown[]) => selectProject(...a),
}))

// ================================================================ file search

describe('searchCachedFiles / filterCachedFileRows', () => {
  beforeEach(() => {
    finds.length = 0
    seedBrowserCache(ROWS, [3])
  })

  it('keeps to the active project, leaves out code and engine files, and ranks name matches first', async () => {
    const { searchCachedFiles } = await import('@/components/app/browserActions')
    const hits = await searchCachedFiles(fakePayload as never, { projectId: 1, query: 'HERO' })
    expect(hits.map((h) => h.id)).toEqual([7, 1, 5, 6]) // exact, prefix, name substring, path substring
    expect(hits.map((h) => h.id)).not.toContain(2) // code
    expect(hits.map((h) => h.id)).not.toContain(3) // engine-written (hidden)
    expect(hits.map((h) => h.id)).not.toContain(4) // another project's source
    expect(finds.filter((f) => f.collection === 'files')).toHaveLength(0) // cached rows only

    const other = await searchCachedFiles(fakePayload as never, { projectId: 2, query: 'hero' })
    expect(other.map((h) => h.id)).toEqual([4])
    expect(await searchCachedFiles(fakePayload as never, { projectId: 99, query: 'hero' })).toEqual([])
    expect(await searchCachedFiles(fakePayload as never, { projectId: 1, query: '   ' })).toEqual([])
  })

  it('returns at most 8 hits and clamps the limit to 1..8', async () => {
    const { filterCachedFileRows } = await import('@/components/app/browserActions')
    const many = Array.from({ length: 30 }, (_, i) => row(100 + i, '1', `sprites/walk_${i}.png`))
    const sourceIds = new Set(['1'])
    expect(await filterCachedFileRows(many, { sourceIds, query: 'walk' })).toHaveLength(8)
    expect(await filterCachedFileRows(many, { sourceIds, query: 'walk', limit: 50 })).toHaveLength(8)
    expect(await filterCachedFileRows(many, { sourceIds, query: 'walk', limit: 3 })).toHaveLength(3)
    expect(await filterCachedFileRows(many, { sourceIds, query: 'walk', limit: 0 })).toHaveLength(1)
  })

  it('cuts the query at 100 characters', async () => {
    const { filterCachedFileRows } = await import('@/components/app/browserActions')
    const long = 'x'.repeat(100)
    const rows = [row(1, '1', `${long}.png`)]
    const hits = await filterCachedFileRows(rows, { sourceIds: ['1'], query: `${long}zzzz` })
    expect(hits.map((h) => h.id)).toEqual([1])
  })

  it('scans 50,000 cached rows in under 100 ms', async () => {
    const { filterCachedFileRows } = await import('@/components/app/browserActions')
    const rows: BrowserRow[] = []
    const hidden = new Set<number>()
    for (let i = 0; i < 50_000; i++) {
      const src = String((i % 4) + 1)
      const cls = i % 10 === 0 ? 'code' : 'image'
      rows.push(row(i, src, `levels/zone_${i % 97}/props/prop_${i}_${i % 7 === 0 ? 'walk' : 'idle'}.png`, cls))
      if (i % 9 === 0) hidden.add(i)
    }
    const sourceIds = new Set(['1', '2'])
    await filterCachedFileRows(rows, { sourceIds, hidden, query: 'walk' }) // warm-up
    const timings: Record<string, number> = {}
    for (const q of ['walk', 'a', 'prop_49999', 'no-such-file']) {
      const t0 = performance.now()
      const hits = await filterCachedFileRows(rows, { sourceIds, hidden, query: q })
      timings[q] = Math.round((performance.now() - t0) * 100) / 100
      expect(hits.length).toBeLessThanOrEqual(8)
    }
    console.log(`[palette-v2] 50k-row filterCachedFileRows timings (ms): ${JSON.stringify(timings)}`)
    for (const ms of Object.values(timings)) expect(ms).toBeLessThan(100)
  })
})

// ================================================================ route

describe('GET /runtime/palette', () => {
  beforeEach(() => {
    finds.length = 0
    currentProject = { id: 1, name: 'Alpha' }
    seedBrowserCache(ROWS, [3])
  })

  const call = async (qs: string) => {
    const { GET } = await import('@/app/(frontend)/runtime/palette/route')
    const url = new URL(`http://127.0.0.1/runtime/palette${qs}`)
    return GET({ nextUrl: url } as never)
  }

  it('returns file and entity hits for the active project with Cache-Control: no-store', async () => {
    const res = await call('?q=hero')
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const { hits } = (await res.json()) as { hits: PaletteHit[] }
    const files = hits.filter((h) => h.group === 'Files')
    expect(files.map((h) => h.href)).toEqual(['/files/7', '/files/1', '/files/5', '/files/6'])
    expect(hits.some((h) => h.group === 'Assets' && h.label === 'Hero Character')).toBe(true)
  })

  it('skips the file search for an empty query', async () => {
    const res = await call('?q=%20%20')
    const { hits } = (await res.json()) as { hits: PaletteHit[] }
    expect(hits.filter((h) => h.group === 'Files')).toEqual([])
    expect(finds.some((f) => f.collection === 'folder-sources')).toBe(false)
  })

  it('cuts q at 100 characters', async () => {
    await call(`?q=${'a'.repeat(300)}`)
    const assetFind = finds.find((f) => f.collection === 'assets' && JSON.stringify(f.where).includes('contains'))
    expect(JSON.stringify(assetFind?.where)).toContain(`"contains":"${'a'.repeat(100)}"`)
    expect(JSON.stringify(assetFind?.where)).not.toContain('a'.repeat(101))
  })

  it('answers 500 with no hits when the project cannot be resolved', async () => {
    currentProject = new Error('boom')
    const res = await call('?q=hero')
    expect(res.status).toBe(500)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(((await res.json()) as { hits: unknown[] }).hits).toEqual([])
  })
})

// ================================================================ palette component

describe('CommandPalette v2', () => {
  let host: HTMLDivElement
  let root: Root
  let fetchMock: ReturnType<typeof vi.fn>
  type Pending = { url: string; signal: AbortSignal; resolve: (hits: PaletteHit[]) => void }
  let pending: Pending[]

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

  beforeEach(() => {
    push.mockReset()
    refresh.mockReset()
    setPref.mockReset()
    syncCurrentProject.mockReset()
    selectProject.mockReset()
    listProjects.mockReset()
    listProjects.mockResolvedValue({ projects: [{ id: 1, name: 'Alpha' }], current: 1 })
    window.sessionStorage.clear()
    savedRecents = undefined
    pending = []
    fetchMock = vi.fn((url: string, init: { signal: AbortSignal }) => {
      return new Promise<Response>((resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        pending.push({ url, signal: init.signal, resolve: (hits) => resolve(new Response(JSON.stringify({ hits }), { status: 200 })) })
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const wait = (ms = 30) => act(async () => new Promise<void>((r) => setTimeout(r, ms)))
  const onOpenChange = vi.fn()

  async function renderPalette(open: boolean) {
    const { CommandPalette } = await import('@/components/app/CommandPalette')
    await act(async () =>
      root.render(React.createElement(MantineProvider, null, React.createElement(CommandPalette, { open, onOpenChange }))),
    )
    await wait()
  }

  const input = () => document.querySelector<HTMLInputElement>('input[aria-label="Command palette search"]')!
  async function type(text: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text)
      input().dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(text))
  const asset = (id: number, label: string): PaletteHit => ({ id: `asset-${id}`, group: 'Assets', label, href: `/assets/${id}` })

  it('uses neutral placeholder copy', async () => {
    await renderPalette(true)
    expect(input().placeholder).toBe('Jump to file, asset, task, review queue, command, or page...')
    expect(input().placeholder).not.toContain('GGT')
  })

  it('fetches /runtime/palette at once for an empty query, debounces typing, and aborts a stale search', async () => {
    await renderPalette(true)
    expect(pending.map((p) => p.url)).toEqual(['/runtime/palette?q='])

    await type('he')
    await wait(60)
    expect(pending).toHaveLength(1) // still inside the 120 ms debounce
    await wait(120)
    expect(pending.map((p) => p.url)).toEqual(['/runtime/palette?q=', '/runtime/palette?q=he'])
    const stale = pending[1]

    await type('hero')
    expect(stale.signal.aborted).toBe(true)
    await wait(160)
    const fresh = pending[2]
    expect(fresh.url).toBe('/runtime/palette?q=hero')
    await act(async () => fresh.resolve([asset(1, 'Hero Character')]))
    await wait()
    expect(document.body.textContent).toContain('Hero Character')

    // A late answer to an older request never replaces the newer hits.
    await act(async () => pending[0].resolve([asset(2, 'Stale Barrel')]))
    await wait()
    expect(document.body.textContent).not.toContain('Stale Barrel')
  })

  it('remembers opened entries per project and lists them under Recent for an empty query', async () => {
    await renderPalette(true)
    await act(async () => pending[0].resolve([asset(1, 'Hero Character'), { id: 'file-9', group: 'Files', label: 'hero.png', href: '/files/9' }]))
    await wait()
    await act(async () => button('hero.png')!.click())
    expect(push).toHaveBeenCalledWith('/files/9')
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    await act(async () => button('Hero Character')!.click())
    const stored = JSON.parse(window.sessionStorage.getItem('gg-palette-recent:1')!) as PaletteHit[]
    expect(stored.map((h) => h.id)).toEqual(['asset-1', 'file-9'])

    // Reopen: Recent shows both before any search answers.
    await renderPalette(false)
    await renderPalette(true)
    expect(document.body.textContent).toContain('Recent')
    expect(button('Hero Character')).toBeTruthy()
    expect(button('hero.png')).toBeTruthy()

    // Typing hides Recent.
    await type('zzz')
    expect(document.body.textContent).not.toContain('Recent')
  })

  it('saves opened entries in the profile preferences, so Recent survives a restart', async () => {
    await renderPalette(true)
    await act(async () => pending[0].resolve([{ ...asset(1, 'Hero Character'), description: 'character · todo' }, { id: 'file-9', group: 'Files', label: 'hero.png', href: '/files/9', description: 'art · texture' }]))
    await wait()
    await act(async () => button('hero.png')!.click())
    expect(setPref).toHaveBeenLastCalledWith('paletteRecents', { '1': [{ id: 'file-9', group: 'Files', label: 'hero.png', href: '/files/9' }] })
    await act(async () => button('Hero Character')!.click())
    const saved = setPref.mock.lastCall as [string, Record<string, unknown[]>]
    expect(saved[0]).toBe('paletteRecents')
    expect((saved[1]['1'] as { id: string }[]).map((h) => h.id)).toEqual(['asset-1', 'file-9'])
    // No descriptions (a file's names its folder) and nothing but app-relative links reach the profile.
    expect(JSON.stringify(saved[1])).not.toContain('description')
    expect(JSON.stringify(saved[1])).not.toContain('texture')

    // A new launch: another port, so empty session storage; the profile brings the entries back.
    await renderPalette(false)
    window.sessionStorage.clear()
    savedRecents = saved[1]
    await renderPalette(true)
    expect(document.body.textContent).toContain('Recent')
    expect(button('Hero Character')).toBeTruthy()
    expect(button('hero.png')).toBeTruthy()
  })

  it('shows only the current project’s saved entries, and ignores unsafe or malformed ones', async () => {
    listProjects.mockResolvedValue({ projects: [{ id: 1, name: 'Alpha' }, { id: 2, name: 'Beta' }], current: 2 })
    savedRecents = {
      '1': [{ id: 'asset-1', group: 'Assets', label: 'Alpha Only', href: '/assets/1' }],
      '2': [
        { id: 'asset-2', group: 'Assets', label: 'Beta Hero', href: '/assets/2' },
        { id: 'x', group: 'Assets', label: 'Evil Link', href: '//evil.example' },
        { id: 'y', group: 'Commands', label: 'Not Recent', href: '/x' },
        'junk',
      ],
    }
    await renderPalette(true)
    expect(button('Beta Hero')).toBeTruthy()
    expect(button('Alpha Only')).toBeUndefined()
    expect(button('Evil Link')).toBeUndefined()
    expect(button('Not Recent')).toBeUndefined()
    await act(async () => button('Beta Hero')!.click())
    expect(push).toHaveBeenCalledWith('/assets/2')
  })

  it('keeps recent entries apart per project and ignores unreadable storage', async () => {
    window.sessionStorage.setItem('gg-palette-recent:1', JSON.stringify([{ id: 'asset-1', group: 'Assets', label: 'Hero Character', href: '/assets/1' }]))
    window.sessionStorage.setItem('gg-palette-recent:2', '{not json')
    listProjects.mockResolvedValue({ projects: [{ id: 1, name: 'Alpha' }, { id: 2, name: 'Beta' }], current: 2 })
    await renderPalette(true)
    expect(button('Hero Character')).toBeUndefined()

    const { readRecentHits } = await import('@/components/app/CommandPalette')
    window.sessionStorage.setItem('gg-palette-recent:3', JSON.stringify([{ id: 'x', group: 'Assets', label: 'Evil', href: '//evil.example' }, { id: 'y', group: 'Commands', label: 'Cmd', href: '/x' }]))
    expect(readRecentHits(3)).toEqual([])
  })

  it('runs theme and density commands through the prefs API', async () => {
    await renderPalette(true)
    await type('theme')
    expect(button('Theme: Light')).toBeTruthy()
    expect(button('Density: Compact')).toBeUndefined()
    await act(async () => button('Theme: Dark')!.click())
    expect(setPref).toHaveBeenCalledWith('appearance', { theme: 'dark' })
    expect(onOpenChange).toHaveBeenLastCalledWith(false)

    await type('density')
    await act(async () => button('Density: Compact')!.click())
    expect(setPref).toHaveBeenCalledWith('density', 'compact')

    await type('new task')
    await act(async () => button('New task')!.click())
    expect(push).toHaveBeenLastCalledWith('/tasks')

    await type('setup')
    await act(async () => button('Setup wizard')!.click())
    expect(push).toHaveBeenLastCalledWith('/setup?rerun=1')
  })

  it('switches project, and shows the reason when switching fails', async () => {
    listProjects.mockResolvedValue({ projects: [{ id: 1, name: 'Alpha' }, { id: 2, name: 'Beta' }], current: 1 })
    await renderPalette(true)
    await type('switch')
    expect(button('Switch project: Alpha')).toBeUndefined()

    selectProject.mockResolvedValueOnce({ ok: false, error: 'That project does not exist.' })
    onOpenChange.mockClear()
    await act(async () => button('Switch project: Beta')!.click())
    await wait()
    expect(document.querySelector('[data-testid="command-palette-error"]')?.textContent).toBe('That project does not exist.')
    expect(onOpenChange).not.toHaveBeenCalledWith(false)

    selectProject.mockResolvedValueOnce({ ok: true, id: 2 })
    await act(async () => button('Switch project: Beta')!.click())
    await wait()
    expect(selectProject).toHaveBeenLastCalledWith(2)
    expect(syncCurrentProject).toHaveBeenCalledWith(2)
    expect(refresh).toHaveBeenCalled()
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })
})
