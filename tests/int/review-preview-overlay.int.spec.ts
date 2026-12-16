// @vitest-environment jsdom
/**
 * v1.3.2 review player + preview hardening:
 * - video/sprite draw-over marks show only on/near their pinned time or frame (3D pose gating unchanged)
 * - the draw-over layer is confined to the rendered media stage, never the scrubber / controls bar
 * - the review layout stacks below 960px (no rigid two-column grid at 768px)
 * - ImagePreview: pixelated only for small pixel art, smooth for large textures
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { NoteAnnotation } from '@/model/noteAnnotation'

const state = vi.hoisted(() => ({ kind: 'video' as 'video' | 'sprite', selected: null as unknown }))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('next/link', () => ({ default: (p: React.ComponentProps<'a'>) => React.createElement('a', p) }))
vi.mock('@/components/app/reviewActions', () => ({ changeReview: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/components/app/reviewQueueActions', () => ({
  exportPlaylistSummaryAction: vi.fn(async () => ({ ok: true, filename: 'q.md', markdown: '', count: 0 })),
  loadReviewItemAction: vi.fn(async () => ({ ok: false, error: 'none' })),
}))
vi.mock('@/components/app/BudgetStrip', () => ({ BudgetStrip: () => null, PerfDeltaStrip: () => null }))
vi.mock('@/components/app/CompareWithPrefs', () => ({ CompareWithPrefs: () => null }))
// A viewer shaped like the real ones: the picture first, then a scrubber and a controls bar below it.
vi.mock('@/components/app/PreviewWithPrefs', () => ({
  PreviewWithPrefs: () =>
    React.createElement(
      'div',
      { 'data-testid': 'preview', 'data-frame': '0' },
      state.kind === 'video'
        ? React.createElement('video', {
            'data-testid': 'mock-video',
            ref: (el: HTMLVideoElement | null) => {
              if (el && !Object.getOwnPropertyDescriptor(el, 'currentTime')) {
                let t = 0
                Object.defineProperty(el, 'currentTime', { configurable: true, get: () => t, set: (v: number) => void (t = v) })
              }
            },
          })
        : React.createElement('canvas', { 'data-testid': 'mock-canvas' }),
      React.createElement('input', { type: 'range', 'data-testid': 'mock-scrubber' }),
      React.createElement('div', { role: 'group', 'data-testid': 'mock-controls-bar' }, 'controls'),
    ),
}))
vi.mock('@/components/app/NoteThread', () => ({
  NoteThread: ({ onSelectAnnotation }: { onSelectAnnotation?: (a: NoteAnnotation, id: number) => void }) =>
    React.createElement(
      'button',
      { type: 'button', 'data-testid': 'mock-select-note', onClick: () => onSelectAnnotation?.(state.selected as NoteAnnotation, 1) },
      'select',
    ),
}))

import { is3DPreviewKind, ReviewQueuePlayer } from '@/components/app/ReviewQueuePlayer'
import type { ReviewItemData } from '@/components/app/reviewQueueActions'
import { VersionPreview, type VersionPreviewItem } from '@/components/app/VersionPreview'
import {
  mediaPinMatches,
  PIN_FRAME_TOLERANCE,
  PIN_TIME_TOLERANCE_S,
} from '@/components/preview/AnnotationOverlay'
import { isPixelArtSize, PreviewPanel } from '@/components/preview/PreviewPanel'
import type { PlaylistView } from '@/model/playlists'
import { PrefsProvider } from '@/prefs/PrefsProvider'

let root: Root
let box: HTMLDivElement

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
})

beforeEach(() => {
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`)
const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))))
const render = async (el: React.ReactElement) => {
  await act(async () => {
    root.render(
      React.createElement(
        MantineProvider,
        { env: 'test' } as React.ComponentProps<typeof MantineProvider>,
        React.createElement(PrefsProvider, { initialPrefs: {}, profileId: '1' } as React.ComponentProps<typeof PrefsProvider>, el),
      ),
    )
  })
  await tick()
}

describe('mediaPinMatches', () => {
  it('uses time for video within the tolerance, and frames for sprites', () => {
    expect(mediaPinMatches({ timeS: 5 }, { timeS: 5 })).toBe(true)
    expect(mediaPinMatches({ timeS: 5 }, { timeS: 5 + PIN_TIME_TOLERANCE_S })).toBe(true)
    expect(mediaPinMatches({ timeS: 5 }, { timeS: 5 + PIN_TIME_TOLERANCE_S + 0.05 })).toBe(false)
    expect(mediaPinMatches({ timeS: 5, frame: 150 }, { timeS: 9, frame: 150 })).toBe(false)
    expect(mediaPinMatches({ frame: 3 }, { frame: 3 + PIN_FRAME_TOLERANCE })).toBe(true)
    expect(mediaPinMatches({ frame: 3 }, { frame: 3 + PIN_FRAME_TOLERANCE + 1 })).toBe(false)
  })

  it('keeps marks visible when either side has no comparable position', () => {
    expect(mediaPinMatches({}, { timeS: 9 })).toBe(true)
    expect(mediaPinMatches({ timeS: 5 }, {})).toBe(true)
    expect(mediaPinMatches({ frame: 5 }, { timeS: 1 })).toBe(true)
  })
})

describe('isPixelArtSize', () => {
  it('flags only small images', () => {
    expect(isPixelArtSize(16, 16)).toBe(true)
    expect(isPixelArtSize(256, 256)).toBe(true)
    expect(isPixelArtSize(257, 64)).toBe(false)
    expect(isPixelArtSize(1024, 1024)).toBe(false)
    expect(isPixelArtSize(0, 0)).toBe(false)
  })
})

const playlist: PlaylistView = {
  id: 7,
  projectId: 1,
  name: 'Dailies',
  kind: 'dynamic',
  filter: { review: 'pending' },
  versionIds: [10],
  updatedAt: '2026-12-01T10:00:00.000Z',
}
const itemFor = (kind: 'video' | 'sprite'): ReviewItemData => ({
  versionId: 10,
  versionNumber: 1,
  assetId: 5,
  assetName: 'Clip',
  description: '',
  reviewStatus: 'pending',
  createTaskDefault: true,
  previewItems: [
    {
      id: 101,
      name: kind === 'video' ? 'clip.mp4' : 'walk.png',
      relPath: 'x',
      status: 'present',
      isCode: false,
      source: (kind === 'video' ? { kind: 'video', url: '/v.mp4' } : { kind: 'sprite', url: '/s.png' }) as never,
      previous: null,
    },
  ],
  truncatedCount: 0,
  budgetEvaluation: null,
  notes: [],
  me: 1,
})
const rectStroke = { kind: 'rect', color: '#ffffff', size: 0.008, x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.5 } as const

async function mountPlayer(kind: 'video' | 'sprite', ann: NoteAnnotation) {
  state.kind = kind
  state.selected = ann
  await render(React.createElement(ReviewQueuePlayer, { playlist, versionIds: [10], initialItem: itemFor(kind) }))
  await act(async () => byId('mock-select-note')!.click())
  await tick()
}
const overlayVisible = () => byId('annotation-overlay')!.getAttribute('data-visible')

describe('ReviewQueuePlayer draw-over gating', () => {
  it('shows video marks only on or near the pinned time', async () => {
    await mountPlayer('video', { schema: 1, timeS: 5, strokes: [rectStroke] })
    const video = byId<HTMLVideoElement>('mock-video')!
    // Selecting the note jumps the player to its pin.
    expect(video.currentTime).toBe(5)
    expect(overlayVisible()).toBe('true')

    video.currentTime = 20
    await act(async () => void video.dispatchEvent(new Event('timeupdate')))
    expect(overlayVisible()).toBe('false')

    video.currentTime = 5.05
    await act(async () => void video.dispatchEvent(new Event('seeked')))
    expect(overlayVisible()).toBe('true')
  })

  it('shows sprite marks only on or near the pinned frame', async () => {
    await mountPlayer('sprite', { schema: 1, frame: 3, strokes: [rectStroke] })
    const preview = byId('preview')!
    expect(overlayVisible()).toBe('false')

    preview.setAttribute('data-frame', '3')
    await tick()
    expect(overlayVisible()).toBe('true')

    preview.setAttribute('data-frame', '9')
    await tick()
    expect(overlayVisible()).toBe('false')
  })

  it('keeps the draw-over layer inside the media stage, away from the scrubber and controls', async () => {
    await mountPlayer('video', { schema: 1, timeS: 5, strokes: [rectStroke] })
    await act(async () => byId('review-draw-toggle')!.click())
    expect(byId('annotation-overlay')!.getAttribute('data-drawing')).toBe('true')

    const stage = byId('annotation-stage')!
    expect(stage.contains(byId('annotation-overlay')!)).toBe(true)
    expect(stage.contains(byId('mock-scrubber')!)).toBe(false)
    expect(stage.contains(byId('mock-controls-bar')!)).toBe(false)
    expect(byId('mock-controls-bar')!.contains(stage)).toBe(false)
    // Not a sibling that fills the whole preview wrapper.
    expect(stage.style.position).toBe('absolute')
    expect(stage.style.pointerEvents).toBe('none')
  })

  it('stacks the screening layout below 960px instead of a rigid two-column grid', async () => {
    await mountPlayer('video', { schema: 1, timeS: 5, strokes: [rectStroke] })
    const layout = byId('review-queue-layout')!
    expect(layout.className).toContain('gg-review-split')
    expect(layout.style.gridTemplateColumns).toBe('')
    const css = Array.from(document.querySelectorAll('style')).map((s) => s.textContent ?? '').join('\n')
    expect(css).toMatch(/\.gg-review-split\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/)
    expect(css).toMatch(/@container gg-review-split \(min-width: 960px\)/)
  })
})

describe('VersionPreview media stage', () => {
  it('mounts a passed overlay inside the rendered media stage wrapper', async () => {
    state.kind = 'video'
    const item: VersionPreviewItem = {
      id: 1,
      name: 'a.png',
      relPath: 'a.png',
      status: 'present',
      isCode: false,
      source: { kind: 'image', url: '/a.png' },
      previous: null,
    }
    await render(
      React.createElement(VersionPreview, { versionId: 1, versionNumber: 1, items: [item], overlay: React.createElement('i', { 'data-testid': 'ov' }) }),
    )
    expect(byId('annotation-stage')!.contains(byId('ov')!)).toBe(true)
  })
})

describe('ImagePreview rendering', () => {
  const load = async (w: number, h: number) => {
    await render(React.createElement(PreviewPanel, { source: { kind: 'image', url: '/a.png' } }))
    const img = document.querySelector('img')!
    Object.defineProperty(img, 'naturalWidth', { configurable: true, value: w })
    Object.defineProperty(img, 'naturalHeight', { configurable: true, value: h })
    await act(async () => void img.dispatchEvent(new Event('load')))
    return img
  }

  it('uses pixelated scaling for small pixel art only', async () => {
    const img = await load(64, 64)
    expect(img.style.imageRendering).toBe('pixelated')
    expect(byId('preview')!.getAttribute('data-rendered')).toBe('true')
  })

  it('uses smooth scaling for large textures and photos', async () => {
    const img = await load(2048, 2048)
    expect(img.style.imageRendering).toBe('auto')
  })

  it('recognizes all 3D preview kinds for camera-pose annotation gating', () => {
    for (const kind of ['mesh', 'fbx', 'obj', 'stl', 'ply', 'dae', 'material', 'scene-3d', 'godot-shader', 'quake-map']) {
      expect(is3DPreviewKind(kind), kind).toBe(true)
    }
    for (const kind of ['image', 'video', 'audio', 'none', undefined]) {
      expect(is3DPreviewKind(kind), String(kind)).toBe(false)
    }
  })
})
