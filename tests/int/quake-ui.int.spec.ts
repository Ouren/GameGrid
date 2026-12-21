// @vitest-environment jsdom
/**
 * Parts of the .map viewer's UI in a simulated page (docs/engines/quake.md §2.7, §2.9): the links
 * that the browser asks for after the file page, the overview's panel and the texture sheet. jsdom
 * lays nothing out and draws nothing: sizes, shifts and pictures are for the app specs. The canvas
 * is a stand-in that takes the pixels and drops them.
 */
import fs from 'fs'
import path from 'path'
import React, { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { EntityPanel } from '@/components/preview/quake/EntityPanel'
import { FlySettingsPanel } from '@/components/preview/quake/FlyUi'
import * as levelFactsModule from '@/components/preview/quake/levelFacts'
import { LevelFactsPanel } from '@/components/preview/quake/LevelFactsPanel'
import { OverviewPanel } from '@/components/preview/quake/OverviewPanel'
import { QuakeLinksLoader } from '@/components/preview/quake/QuakeLinksLoader'
import { QuakeInspectorTabs } from '@/components/preview/quake/QuakeMapViewer'
import { TextureSheetPanel } from '@/components/preview/quake/TextureSheetPanel'
import type { Fly } from '@/components/preview/quake/useFly'
import { ViewModeControls } from '@/components/preview/quake/ViewModeControls'
import { QuakeWadViewer } from '@/components/preview/quake/QuakeWadViewer'
import type { QuakeWorkerMessage, QuakeWorkerReply, WorkerLike } from '@/components/preview/quake/runQuakeWorker'
import type { WadSheet, WadSheetEntry } from '@/engine/quake/wadTextures'
import { pickFilter } from '@/engine/quake/pick'
import { buildViewerScene, defaultView, type ViewerScene } from '@/engine/quake/viewerScene'

import { boxBrush, entity, mapText, utf8, worldspawn, type Vec3 } from '../helpers/fixturesQuake'
import { roomMap } from '../helpers/fixturesQuakeRoom'

beforeAll(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  HTMLCanvasElement.prototype.getContext = (() => ({ putImageData() {}, drawImage() {} })) as never
  globalThis.ImageData = class {
    constructor(
      public data: unknown,
      public width: number,
      public height: number,
    ) {}
  } as never
})

let root: Root
let mounted = false
beforeEach(() => {
  const box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
  mounted = true
})
const unmount = async () => {
  if (mounted) await act(async () => root.unmount())
  mounted = false
}
afterEach(async () => {
  await unmount()
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const render = (element: React.ReactElement) => act(async () => root.render(element))
const tick = (ms = 0) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const all = <T extends HTMLElement = HTMLElement>(id: string) => [...document.querySelectorAll<T>(`[data-testid="${id}"]`)]
const one = <T extends HTMLElement = HTMLElement>(id: string) => all<T>(id)[0]!
const click = async (el: Element) => {
  await act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await tick()
}
const slide = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const setValue = async (input: HTMLInputElement, value: string) => act(async () => slide(input, value))
/** The page as it is right after the step: no timer has run. */
const setValueAtOnce = (input: HTMLInputElement, value: string) => act(() => slide(input, value))
const open = async (testId: string) => {
  const details = one<HTMLDetailsElement>(testId)
  await act(async () => {
    details.open = true
    details.dispatchEvent(new Event('toggle'))
  })
  await tick()
}
const liveRegions = () => [...document.querySelectorAll('[role="status"]')]

// ------------------------------------------------------------------ the links the browser asks for

describe('the links asked for after the page', () => {
  interface Asked {
    url: string
    signal: AbortSignal
    answer: (response: Response) => void
    fail: (error: Error) => void
  }
  const stubFetch = () => {
    const asked: Asked[] = []
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => new Promise<Response>((answer, fail) => asked.push({ url, signal: init.signal!, answer, fail })))
    return asked
  }
  const loader = (fileId = 7, finding: 'scenes' | 'maps' = 'scenes') => createElement(QuakeLinksLoader, { key: fileId, fileId, finding })
  const view = (links: { id: string; relPath: string }[], notes: string[] = []) => ({ heading: links.length ? 'Built into scene' : 'Godot scenes', links, more: 0, notes })
  const settle = async (asked: Asked, body: unknown, status = 200) => {
    await act(async () => asked.answer(new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })))
    await tick()
  }

  it.each([
    ['scenes', 'Finding linked scenes…'],
    ['maps', 'Finding linked maps…'],
  ] as const)('says it is looking for %s while the answer is out, and asks once', async (finding, words) => {
    const asked = stubFetch()
    await render(loader(7, finding))
    expect(one('quake-links-finding').textContent).toBe(words)
    await render(loader(7, finding))
    expect(asked.map((a) => a.url)).toEqual(['/files/7/quake-links'])
    expect(all('quake-links')).toHaveLength(0)
  })

  it('shows the links in place of the placeholder, names as text', async () => {
    const asked = stubFetch()
    await render(loader())
    await settle(asked[0]!, { view: view([{ id: '9', relPath: 'a/<img src=x onerror=alert(1)>.tscn' }]) })
    expect(all('quake-links-finding')).toHaveLength(0)
    expect(one('quake-link').textContent).toBe('a/<img src=x onerror=alert(1)>.tscn')
    expect(one('quake-link').getAttribute('href')).toBe('/files/9')
    expect(document.querySelector('img')).toBeNull()
  })

  it('shows nothing at all when there turns out to be nothing', async () => {
    const asked = stubFetch()
    await render(loader())
    await settle(asked[0]!, { view: null })
    expect(document.body.textContent).toBe('')
  })

  it.each<[string, (a: Asked) => Promise<void>]>([
    ['a refusal', (a) => settle(a, { error: 'could not look for linked files' }, 500)],
    ['an answer that is no JSON', (a) => settle(a, '<html>')],
    ['an answer of another shape', (a) => settle(a, { view: { heading: 'x', links: 'y' } })],
    ['no answer at all', async (a) => void (await act(async () => a.fail(new TypeError('Failed to fetch'))), await tick())],
  ])('says so in a sentence after %s', async (_what, end) => {
    const asked = stubFetch()
    await render(loader(7, 'maps'))
    await end(asked[0]!)
    expect(one('quake-links').textContent).toContain('Could not look for linked maps. Reload the page to try again.')
    expect(all('quake-links-finding')).toHaveLength(0)
  })

  it('asks again when the file or its analysis has changed, keeping the old answer meanwhile', async () => {
    const asked = stubFetch()
    const at = (revision: string) => createElement(QuakeLinksLoader, { key: 7, fileId: 7, finding: 'maps' as const, revision })
    await render(at('one'))
    await settle(asked[0]!, { view: view([], ['Unknown: this scene has no current analysis.']) })
    // The page drawn again with nothing of the file changed, as after adding a tag.
    await render(at('one'))
    expect(asked).toHaveLength(1)
    await render(at('two'))
    expect(asked).toHaveLength(2)
    expect(one('quake-links').textContent).toContain('no current analysis')
    expect(all('quake-links-finding')).toHaveLength(0)
    await settle(asked[1]!, { view: view([{ id: '9', relPath: 'maps/a.map' }]) })
    expect(one('quake-link').textContent).toBe('maps/a.map')
  })

  it('stops asking when it goes away', async () => {
    const asked = stubFetch()
    await render(loader())
    expect(asked[0]!.signal.aborted).toBe(false)
    await unmount()
    expect(asked[0]!.signal.aborted).toBe(true)
  })

  it('starts over for another file, and never shows the first one’s answer there', async () => {
    const asked = stubFetch()
    await render(loader(7))
    await render(loader(8))
    expect(asked.map((a) => a.url)).toEqual(['/files/7/quake-links', '/files/8/quake-links'])
    expect(asked[0]!.signal.aborted).toBe(true)
    await settle(asked[0]!, { view: view([{ id: '1', relPath: 'old.tscn' }]) })
    expect(one('quake-links-finding')).toBeDefined()
  })
})

// ------------------------------------------------------------------ sliders

const fullWidth = (slider: HTMLElement) => {
  expect(slider.style.width).toBe('100%')
  // The browser's own 2px side margins would make the column 4px wider than itself.
  expect([slider.style.marginTop, slider.style.marginRight, slider.style.marginBottom, slider.style.marginLeft]).toEqual(['2px', '0px', '2px', '0px'])
}

describe('sliders as wide as their column', () => {
  it('brightness leaves no side margins', async () => {
    await render(createElement(ViewModeControls, { mode: 'textured', onMode() {}, brightness: 1, onBrightness() {} }))
    fullWidth(one('quake-brightness'))
  })

  it('the fly camera sliders leave no side margins', async () => {
    const fly = { settings: { speed: 1, sensitivity: 1, fov: 75, invertY: false }, change() {}, commit() {} } as unknown as Fly
    await render(createElement(FlySettingsPanel, { fly }))
    for (const id of ['quake-fly-speed', 'quake-fly-sensitivity', 'quake-fly-fov']) fullWidth(one(id))
  })
})

// ------------------------------------------------------------------ the overview's panel

describe('the overview panel', () => {
  const room = buildViewerScene(utf8(roomMap()), [])
  const filterOf = (scene: ViewerScene) => pickFilter(scene, { ...defaultView(scene), showMarkers: true })

  async function openOverview(scene: ViewerScene = room) {
    const places: [number, number, number][] = []
    const fly = {
      controller: { pose: () => ({ position: [0, 0, 0], yaw: 0, pitch: 0 }), mode: () => 'orbit', hasFlown: () => false },
      mode: 'orbit',
      cameraListenerRef: { current: null },
      goToPlace: (position: [number, number, number]) => void places.push(position),
    } as unknown as Fly
    await render(createElement(OverviewPanel, { scene, filter: filterOf(scene), fly }))
    await open('quake-overview-panel')
    await drawn()
    return places
  }
  async function drawn() {
    for (let i = 0; i < 200 && one('quake-overview').dataset.state === 'drawing'; i++) await tick(5)
    expect(one('quake-overview').dataset.state).not.toBe('drawing')
  }
  const slider = () => one<HTMLInputElement>('quake-overview-floor')
  const status = () => one('quake-overview-status')
  const key = async (name: string) => {
    await act(async () => void one('quake-overview-map').dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })))
  }

  it('has a slider named Floor, with no side margins', async () => {
    await openOverview()
    expect(slider().getAttribute('aria-label')).toBe('Floor')
    expect(slider().getAttribute('aria-valuetext')).toMatch(/height/i)
    fullWidth(slider())
  })

  it('shows that it is drawing, and never says it in a live region', async () => {
    await openOverview()
    const heard: string[] = []
    const watch = new MutationObserver(() => heard.push(...liveRegions().map((r) => r.textContent ?? '')))
    watch.observe(document.body, { subtree: true, childList: true, characterData: true })
    setValueAtOnce(slider(), '10')
    expect(one('quake-overview').dataset.state).toBe('drawing')
    const busy = one('quake-overview-busy')
    expect(busy.textContent).toBe('Drawing the overview…')
    expect(busy.closest('[role="status"], [aria-live]')).toBeNull()
    await drawn()
    watch.disconnect()
    expect(all('quake-overview-busy')).toHaveLength(0)
    expect(heard.join('|')).not.toContain('Drawing')
  })

  it('does not say the same thing again on each step of the slider', async () => {
    // Only sky: the plan is empty at every height, so there is something to say and it stays the same.
    const skyOnly = buildViewerScene(utf8(mapText([worldspawn([boxBrush({ min: [0, 0, 0], max: [256, 256, 256], texture: 'sky1' })])])), [])
    await openOverview(skyOnly)
    await setValue(slider(), '64')
    await drawn()
    expect(status().textContent).toBe('Nothing is drawn here: the plan leaves out switched-off layers, hidden tool brushes and sky.')
    await setValue(slider(), '40')
    await drawn()
    expect(status().textContent).toBe('Nothing is at or below this height.')
    const changes: string[] = []
    const watch = new MutationObserver((records) => changes.push(...records.map(() => status().textContent ?? '')))
    watch.observe(status(), { subtree: true, childList: true, characterData: true })
    setValueAtOnce(slider(), '30')
    expect(one('quake-overview').dataset.state).toBe('drawing')
    expect(status().textContent, 'kept while drawing').toBe('Nothing is at or below this height.')
    await drawn()
    watch.disconnect()
    expect(changes).toEqual([])
  })

  it('forgets the keyboard pointer on a click, so that Enter does not go back to it', async () => {
    const places = await openOverview()
    const map = one('quake-overview-map')
    map.getBoundingClientRect = () => ({ left: 0, top: 0, width: 384, height: 384 }) as DOMRect
    for (let i = 0; i < 3; i++) await key('ArrowLeft')
    expect(all('quake-overview-pointer')).toHaveLength(1)
    await act(async () => void map.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 300, clientY: 80 })))
    expect(all('quake-overview-pointer')).toHaveLength(0)
    expect(status().textContent).not.toContain('Pointer at')
    expect(places).toHaveLength(1)
    // With no pointer, Enter starts where the camera is: here, in orbit, the middle.
    await key('Enter')
    await key('ArrowLeft')
    expect(status().textContent).toContain('Pointer at')
    const pointer = one('quake-overview-pointer')
    expect(Number.parseFloat(pointer.style.left)).toBeCloseTo(((192 - 4) / 384) * 100, 3)
  })
})

// ------------------------------------------------------------------ the texture sheet

describe('the texture sheet', () => {
  const box = (at: number, texture: string) => boxBrush({ min: [at, 0, 0] as Vec3, max: [at + 64, 64, 64] as Vec3, texture })
  const sceneOf = (names: string[]) => buildViewerScene(utf8(mapText([worldspawn(names.map((n, i) => box(i * 100, n))), entity([['classname', 'light'], ['origin', '0 0 0']])])), names.map((name) => ({ name, width: 64, height: 64 })))
  const two = sceneOf(['wall', 'clip'])
  const picture = { width: 64, height: 64, close() {} }
  const images = new Map([['wall', picture]]) as never

  const WAD_NOTES = [{ key: 'wads-missing', text: 'WAD files not found: <img src=x onerror=1>.wad.' }]
  function Harness({ scene, wads, active = true }: { scene: ViewerScene; wads?: boolean; active?: boolean }) {
    const [selected, onSelect] = useState<number | null>(null)
    const more = wads ? { wadNotes: WAD_NOTES, origins: new Map([['wall', '<b>one</b>.wad']]) } : {}
    return createElement(TextureSheetPanel, { scene, images, selected, onSelect, showTools: false, showSky: true, active, ...more })
  }
  async function openSheet(scene: ViewerScene = two, wads = false) {
    await render(createElement(Harness, { scene, wads, active: true }))
  }
  const tile = (name: string) => all('quake-texture').find((t) => t.textContent!.includes(name))!

  it('says "highlighted" only for faces that are painted, and "chosen" for the others', async () => {
    await openSheet()
    await click(tile('wall'))
    expect(tile('wall').textContent).toContain(', highlighted')
    expect(one('quake-texture-clear').textContent).toBe('Stop highlighting')
    await click(tile('clip'))
    expect(tile('clip').textContent).toContain(', chosen')
    expect(tile('clip').textContent).not.toContain('highlighted')
    expect(one('quake-texture-clear').textContent).toBe('Clear choice')
  })

  it('keeps one status mounted that comes to hold the chosen name and why it may not show', async () => {
    await openSheet()
    const chosen = one('quake-texture-chosen')
    expect(chosen.getAttribute('role')).toBe('status')
    expect(chosen.textContent).toBe('')
    await click(tile('clip'))
    expect(one('quake-texture-chosen'), 'the same element, so that its new words are heard').toBe(chosen)
    expect(chosen.isConnected).toBe(true)
    expect(chosen.textContent).toContain('Chosen: clip.')
    expect(chosen.textContent).toContain('switch on')
    expect(chosen.querySelector('button'), 'the button is outside it').toBeNull()
    await click(one('quake-texture-clear'))
    expect(one('quake-texture-chosen')).toBe(chosen)
    expect(chosen.textContent).toBe('')
    expect(all('quake-texture-clear')).toHaveLength(0)
  })

  it('counts one texture in one', async () => {
    await openSheet(sceneOf(['wall']))
    expect(one('quake-texture-count').textContent).toBe('1 texture shown.')
  })

  it('says what it has to say of WAD files, and from which a picture came, as text and outside the live count', async () => {
    await openSheet()
    expect(document.body.textContent).not.toContain('WAD')
    expect(all('quake-texture-from')).toHaveLength(0)
    await unmount()
    document.body.innerHTML = '<div></div>'
    root = createRoot(document.body.firstElementChild!)
    mounted = true
    await openSheet(two, true)
    expect(one('quake-texture-count').textContent).toBe('Textures 1 to 2 of 2.')
    expect(document.body.textContent).not.toContain('not shown yet')
    expect(one('quake-wad-notes').textContent).toBe(WAD_NOTES[0]!.text)
    expect(all('quake-texture-from').map((e) => e.textContent)).toEqual(['From <b>one</b>.wad'])
    expect(tile('wall').textContent).toContain('From ')
    expect(document.body.querySelector('img, b'), 'names are text, never markup').toBeNull()
    expect(liveRegions().map((r) => r.textContent).join('|')).not.toContain('WAD')
  })

  it('draws a page button that cannot be used as the entity list does', async () => {
    const many = sceneOf(Array.from({ length: 60 }, (_, i) => `t${i}`))
    await openSheet(many)
    const [previous, next] = [one('quake-texture-previous'), one('quake-texture-next')]
    const look = (el: HTMLElement) => el.getAttribute('style') ?? ''
    expect(previous.getAttribute('aria-disabled')).toBe('true')
    expect(look(previous)).toContain('cursor: default')
    expect(look(next)).toBe('')
    const sheetLook = look(previous)
    await click(next)
    expect(look(one('quake-texture-previous'))).toBe('')
    expect(look(one('quake-texture-next'))).toBe(sheetLook)

    const lights = buildViewerScene(utf8(mapText([worldspawn([]), ...Array.from({ length: 150 }, () => entity([['classname', 'light'], ['origin', '0 0 0']]))])), [])
    await render(createElement(EntityPanel, { table: lights.entities, notShown: () => null, onGoTo() {} }))
    expect(look(one('quake-entity-previous'))).toBe(sheetLook)
  })
})

// ------------------------------------------------------------------ a .wad's own sheet

describe('the texture sheet of a .wad page', () => {
  class FakeWorker implements WorkerLike {
    onmessage: WorkerLike['onmessage'] = null
    onerror: WorkerLike['onerror'] = null
    onmessageerror: WorkerLike['onmessageerror'] = null
    terminated = 0
    sent: QuakeWorkerMessage[] = []
    postMessage(message: QuakeWorkerMessage) {
      this.sent.push(message)
    }
    terminate() {
      this.terminated++
    }
  }
  const entry = (name: string, more: Partial<WadSheetEntry> = {}): WadSheetEntry => ({
    name,
    width: 8,
    height: 8,
    duplicate: false,
    pixels: { width: 8, height: 8, rgba: new Uint8ClampedArray(256), cutout: false, colours: 'palette' },
    problem: null,
    ...more,
  })
  const sheet = (more: Partial<WadSheet> = {}): WadSheet => ({ flavour: 'WAD2', state: 'read', entries: [entry('wall'), entry('<img src=x>', { pixels: null, problem: 'bad' })], omitted: 0, otherLumps: 0, palette: 'used', decodedBytes: 256, ...more })
  const source = { kind: 'quake-wad', name: 'a.wad', url: '/files/5/raw', fileRecordId: 5, paletteUrl: '/files/6/raw' } as const

  function harness() {
    const workers: FakeWorker[] = []
    const events: string[] = []
    const show = (more: Record<string, unknown> = {}) =>
      render(
        createElement(QuakeWadViewer, {
          source: { ...source, ...more },
          createWorker,
          onRendered,
          onEmpty,
        }),
      )
    const createWorker = () => {
      const worker = new FakeWorker()
      workers.push(worker)
      return worker
    }
    const onRendered = () => void events.push('rendered')
    const onEmpty = () => void events.push('empty')
    const answer = async (data: QuakeWorkerReply, from = workers.at(-1)!) => {
      await act(async () => void from.onmessage?.({ data } as MessageEvent<QuakeWorkerReply>))
      await tick()
    }
    return { workers, events, show, answer }
  }

  it('asks the worker for the WAD and the palette by absolute app routes, then shows the tiles', async () => {
    const t = harness()
    await t.show()
    expect(one('quake-loading').getAttribute('role')).toBe('status')
    expect(t.workers[0]!.sent).toEqual([{ kind: 'sheet', wad: { name: 'a.wad', url: `${location.origin}/files/5/raw` }, paletteUrl: `${location.origin}/files/6/raw` }])
    await t.answer({ ok: true, sheet: sheet() })
    expect(t.workers[0]!.terminated).toBe(1)
    expect(all('quake-texture')).toHaveLength(2)
    expect(all('quake-texture-picture')).toHaveLength(1)
    // No 3D view here: nothing to choose, no face counts.
    expect(one('quake-wad-viewer').querySelector('[data-testid="quake-texture"] button, button[data-testid="quake-texture"]')).toBeNull()
    expect(one('quake-wad-viewer').textContent).not.toContain('faces')
    expect(one('quake-wad-viewer').textContent).toContain('WAD2')
    expect(one('quake-wad-viewer').textContent).toContain('<img src=x>')
    expect(document.body.querySelector('img')).toBeNull()
    expect(all('quake-palette-banner')).toHaveLength(0)
    expect(t.events).toEqual(['rendered'])
  })

  const placeholderEntry = () => entry('wall', { pixels: { width: 8, height: 8, rgba: new Uint8ClampedArray(256), cutout: false, colours: 'placeholder' } })
  const project = { id: 4, name: 'Dungeon <b>' }
  const links = (el: Element) => [...el.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])

  it('says over the sheet that the chosen palette cannot be used, also when another was found and used', async () => {
    const t = harness()
    await t.show({ paletteProject: project, paletteChoice: { state: 'unusable', reason: 'offline' } })
    await t.answer({ ok: true, sheet: sheet() })
    const banner = one('quake-palette-banner')
    expect(banner.getAttribute('role')).toBe('note')
    expect(banner.textContent).toBe('The palette chosen for Dungeon <b> cannot be used, so the one found automatically is used. Choose Dungeon <b>’s palette again')
    expect(links(banner)).toEqual([['Choose Dungeon <b>’s palette again', '/settings?palette=4#h-quake-palette']])
    expect(banner.querySelector('b')).toBeNull()
  })

  it('says in the banner that the chosen palette could not be read', async () => {
    const t = harness()
    await t.show({ paletteProject: project, paletteChoice: { state: 'used', relPath: 'art/mine.lmp', sourceName: 'Art' } })
    await t.answer({ ok: true, sheet: sheet({ palette: 'unusable', entries: [placeholderEntry()] }) })
    expect(one('quake-palette-banner').textContent).toContain('No other palette was tried.')
    expect(all('quake-palette-line')).toHaveLength(0)
  })

  it('names a working chosen palette in a quiet line above the tiles, with no banner', async () => {
    const t = harness()
    await t.show({ paletteProject: project, paletteChoice: { state: 'used', relPath: 'art/mine.lmp', sourceName: 'Art' } })
    await t.answer({ ok: true, sheet: sheet() })
    const line = one('quake-palette-line')
    expect(line.textContent).toBe('Colours for Quake (WAD2) textures use the palette chosen for Dungeon <b>: art/mine.lmp (Art). Change Dungeon <b>’s palette')
    expect(line.getAttribute('role')).toBeNull()
    expect(links(line)).toEqual([['Change Dungeon <b>’s palette', '/settings?palette=4#h-quake-palette']])
    expect(line.compareDocumentPosition(all('quake-texture')[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(all('quake-palette-banner')).toHaveLength(0)
  })

  it('says nothing of a palette over a WAD3, which has its own colours', async () => {
    const t = harness()
    await t.show({ paletteProject: project, paletteChoice: { state: 'unusable', reason: 'offline' } })
    await t.answer({ ok: true, sheet: sheet({ flavour: 'WAD3', palette: 'not-needed' }) })
    expect(all('quake-palette-banner')).toHaveLength(0)
    expect(all('quake-palette-line')).toHaveLength(0)
  })

  it('shows the banner for placeholder colours', async () => {
    const t = harness()
    await t.show({ paletteUrl: undefined, paletteProject: project })
    expect(t.workers[0]!.sent[0]).not.toHaveProperty('paletteUrl', expect.any(String))
    await t.answer({ ok: true, sheet: sheet({ palette: 'none', entries: [placeholderEntry()] }) })
    expect(one('quake-palette-banner').textContent).toContain('No palette found, so colours are placeholders.')
    expect(one('quake-palette-banner').textContent).toContain('WAD’s folder or a gfx folder in it')
    expect(links(one('quake-palette-banner'))).toEqual([['Choose a palette for Dungeon <b>', '/settings?palette=4#h-quake-palette']])
  })

  it('says why a WAD could not be read, and does not count that as rendered', async () => {
    const t = harness()
    await t.show()
    await t.answer({ ok: true, sheet: sheet({ state: 'changed', entries: [], flavour: null }) })
    expect(document.querySelector('[role="alert"]')!.textContent).toContain('changed while it was read')
    expect(t.events).toEqual([])
  })

  it('says that a WAD has no textures, as empty', async () => {
    const t = harness()
    await t.show()
    await t.answer({ ok: true, sheet: sheet({ entries: [], otherLumps: 2 }) })
    expect(one('quake-texture-count').textContent).toBe('This WAD has no textures that can be shown.')
    expect(one('quake-wad-notes').textContent).toContain('2 other lumps')
    expect(t.events).toEqual(['empty'])
  })

  it('says so when the worker fails', async () => {
    const t = harness()
    await t.show()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await act(async () => void t.workers[0]!.onerror?.({} as ErrorEvent))
    expect(document.querySelector('[role="alert"]')!.textContent).toBe('Could not preview this file. Reload the page to try again.')
    expect(all('quake-loading')).toHaveLength(0)
  })

  it('keeps one live region from "Reading the WAD" to the result, so that the result is announced', async () => {
    const t = harness()
    await t.show()
    const region = one('quake-loading')
    expect(region.textContent).toBe('Reading the WAD…')
    await t.answer({ ok: true, sheet: sheet() })
    expect(region.isConnected, 'the same node').toBe(true)
    expect(region.getAttribute('role')).toBe('status')
    expect(region.textContent).toBe('WAD2 texture archive: 2 textures listed.')
    expect(all('quake-loading')).toHaveLength(0)
  })

  it('names the scrolling list of tiles, and puts a checker behind the pictures', async () => {
    const t = harness()
    await t.show()
    await t.answer({ ok: true, sheet: sheet() })
    expect(one('quake-texture').closest('ul')!.getAttribute('aria-label')).toBe('Textures')
    expect(one('quake-texture-picture').getAttribute('style')).toContain('gradient')
  })

  it('ends the worker on another source and on unmount, and forgets the old sheet at once', async () => {
    const t = harness()
    await t.show()
    await t.answer({ ok: true, sheet: sheet() })
    await t.show({ url: '/files/8/raw', fileRecordId: 8 })
    expect(all('quake-texture')).toHaveLength(0)
    expect(t.workers).toHaveLength(2)
    expect(t.workers[1]!.terminated).toBe(0)
    await unmount()
    expect(t.workers[1]!.terminated).toBe(1)
  })
})

// ------------------------------------------------------------------ what is where

describe('the tabbed bottom inspector strip', () => {
  const room = buildViewerScene(utf8(roomMap()), [
    { name: 'floor', width: 64, height: 64 },
    { name: 'pillar', width: 64, height: 64 },
  ])
  const picture = { width: 64, height: 64, close() {} }
  const images = new Map([
    ['floor', picture],
    ['pillar', picture],
  ]) as never

  function InspectorHarness({ scene = room }: { scene?: ViewerScene }) {
    const [hidden, setHidden] = useState(() => defaultView(scene).hidden)
    const [selectedTexture, setSelectedTexture] = useState<number | null>(null)
    const filter = pickFilter(scene, { hidden, showTools: false, showSky: true, showMarkers: true })
    return createElement(QuakeInspectorTabs, {
      scene,
      images,
      fileName: 'room.map',
      wadNotes: [],
      hidden,
      onToggleLayer: (entity, shown) =>
        setHidden((before) => {
          const next = before.slice()
          next[entity] = shown ? 0 : 1
          return next
        }),
      selectedTexture,
      onSelectTexture: setSelectedTexture,
      showTools: false,
      showSky: true,
      filter,
      onGoTo() {},
    })
  }

  it('organizes Entities, Layers, Textures and About this level behind accessible tabs with keyboard navigation', async () => {
    await render(createElement(InspectorHarness))
    const container = one('quake-inspector-tabs')
    const tablist = container.querySelector('[role="tablist"]')!
    expect(tablist).not.toBeNull()
    const ids = ['quake-tab-entities', 'quake-tab-layers', 'quake-tab-textures', 'quake-tab-facts'] as const
    const tabs = ids.map((id) => one<HTMLButtonElement>(id))
    expect(tabs.map((t) => t.getAttribute('role'))).toEqual(['tab', 'tab', 'tab', 'tab'])
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false'])
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1])
    for (const tab of tabs) {
      const panelId = tab.getAttribute('aria-controls')
      expect(panelId).toBeTruthy()
      const panel = document.getElementById(panelId!)!
      expect(panel).not.toBeNull()
      expect(panel.getAttribute('role')).toBe('tabpanel')
      expect(panel.getAttribute('aria-labelledby')).toBe(tab.id)
    }

    // ArrowRight moves through tabs and wraps; Home / End jump to ends.
    const press = (el: HTMLElement, key: string) => act(async () => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
    tabs[0]!.focus()
    await press(tabs[0]!, 'ArrowRight')
    expect(one('quake-tab-layers').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[1])
    await press(tabs[1]!, 'End')
    expect(one('quake-tab-facts').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[3])
    await press(tabs[3]!, 'ArrowRight')
    expect(one('quake-tab-entities').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[0])
    await press(tabs[0]!, 'ArrowLeft')
    expect(one('quake-tab-facts').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[3])
    await press(tabs[3]!, 'Home')
    expect(one('quake-tab-entities').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(tabs[0])
  })

  it('unmounts the Textures sheet when inactive while keeping quake-texture-chosen always mounted and accessible', async () => {
    await render(createElement(InspectorHarness))
    // Initially on Entities: sheet/grid is unmounted, chosen status is already mounted and not hidden.
    expect(all('quake-texture')).toHaveLength(0)
    expect(all('quake-texture-filter')).toHaveLength(0)
    expect(all('quake-texture-picture')).toHaveLength(0)
    const chosen = one('quake-texture-chosen')
    expect(chosen.getAttribute('role')).toBe('status')
    expect(chosen.closest('[hidden]')).toBeNull()
    expect(chosen.textContent).toBe('')

    // Open Textures tab: tiles mount, same status element stays connected.
    await click(one('quake-tab-textures'))
    expect(all('quake-texture').length).toBeGreaterThan(0)
    expect(one('quake-texture-chosen')).toBe(chosen)
    const floorTile = all('quake-texture').find((t) => t.textContent!.includes('floor'))!
    await click(floorTile)
    expect(chosen.textContent).toContain('Chosen: floor.')

    // Switch away to Entities: sheet unmounts, chosen status stays mounted/accessible with the selection.
    await click(one('quake-tab-entities'))
    expect(all('quake-texture')).toHaveLength(0)
    expect(all('quake-texture-picture')).toHaveLength(0)
    expect(one('quake-texture-chosen')).toBe(chosen)
    expect(chosen.isConnected).toBe(true)
    expect(chosen.closest('[hidden]')).toBeNull()
    expect(chosen.textContent).toContain('Chosen: floor.')
    expect(all('quake-texture-clear')).toHaveLength(1)

    // Clearing while on Entities clears status and moves focus cleanly to the Textures tab.
    await click(one('quake-texture-clear'))
    expect(chosen.textContent).toBe('')
    expect(document.activeElement).toBe(one('quake-tab-textures'))
  })

  it('computes LevelFactsPanel lazily only once About this level is opened', async () => {
    const spy = vi.spyOn(levelFactsModule, 'levelFacts')
    await render(createElement(InspectorHarness))
    expect(spy).toHaveBeenCalledTimes(0)
    expect(all('quake-fact-name')).toHaveLength(0)

    await click(one('quake-tab-layers'))
    await click(one('quake-tab-textures'))
    expect(spy).toHaveBeenCalledTimes(0)

    await click(one('quake-tab-facts'))
    expect(spy).toHaveBeenCalledTimes(1)
    expect(one('quake-fact-name').textContent).toBe('room.map')

    // Switching away and back reuses memoized facts without recomputing.
    await click(one('quake-tab-entities'))
    await click(one('quake-tab-facts'))
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('LevelFactsPanel stays idle when rendered standalone with active=false until activated', async () => {
    const spy = vi.spyOn(levelFactsModule, 'levelFacts')
    await render(createElement(LevelFactsPanel, { scene: room, images, fileName: 'room.map', active: false }))
    expect(spy).toHaveBeenCalledTimes(0)
    await render(createElement(LevelFactsPanel, { scene: room, images, fileName: 'room.map', active: true }))
    expect(spy).toHaveBeenCalledTimes(1)
    expect(one('quake-fact-name').textContent).toBe('room.map')
  })

  it('preserves Entities filter state across switching to Layers and back', async () => {
    await render(createElement(InspectorHarness))
    const filterInput = one<HTMLInputElement>('quake-entity-filter')
    await setValue(filterInput, 'light')
    expect(filterInput.value).toBe('light')
    await click(one('quake-tab-layers'))
    expect(one('quake-layers').closest('[hidden]')).toBeNull()
    await click(one('quake-tab-entities'))
    expect(one<HTMLInputElement>('quake-entity-filter').value).toBe('light')
  })
})

describe('the column beside the picture', () => {
  // The viewer needs a graphics context, so the order is read from its source; the DOM follows it.
  it('has the overview above the readout, which appears while flying and would push it down', () => {
    const source = fs.readFileSync(path.resolve('src/components/preview/quake/QuakeMapViewer.tsx'), 'utf8')
    const overview = source.indexOf('<OverviewPanel')
    const readout = source.indexOf('<ReadoutPanel')
    expect(overview).toBeGreaterThan(0)
    expect(readout).toBeGreaterThan(overview)
    expect(source).toContain('wadNotes={wadNotes}')
    expect(source).not.toContain('not shown yet')
  })

  it('keeps quake-legend and Notes outside QuakeInspectorTabs and preserves WebGL context-loss cleanup', () => {
    const source = fs.readFileSync(path.resolve('src/components/preview/quake/QuakeMapViewer.tsx'), 'utf8')
    const legend = source.indexOf('data-testid="quake-legend"')
    const notes = source.indexOf('<Notes source={source}')
    const tabs = source.indexOf('<QuakeInspectorTabs')
    expect(legend).toBeGreaterThan(0)
    expect(notes).toBeGreaterThan(legend)
    expect(tabs).toBeGreaterThan(notes)
    expect(source).toContain('<Viewport3dCanvas')
    expect(source).toContain('onContextLost={')
    expect(source).toContain('onReload={')
    const r3fViewport = fs.readFileSync(path.resolve('src/components/preview/r3fViewport.ts'), 'utf8')
    expect(r3fViewport).toContain('gl.forceContextLoss()')
  })
})
