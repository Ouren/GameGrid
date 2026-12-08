// @vitest-environment jsdom
/**
 * Integration tests for Wave 3B shared ViewerBar, compact `?` keyboard-shortcut popovers,
 * 3D viewport overlay safety (HIDE_VIEWPORT_OVERLAYS), ViewportControls invariants, and
 * media/2D viewer key isolation (AudioPlayer, VideoPlayer, SpritePlayer, GmRoomViewer).
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('pixi.js/unsafe-eval', () => ({}))

vi.mock('pixi.js', () => {
  class MockImageSource {
    resource: unknown
    width = 16
    height = 16
    destroyed = false
    constructor(opts: { resource: unknown }) {
      this.resource = opts.resource
    }
    destroy() {
      this.destroyed = true
      this.resource = null
    }
  }
  class MockRectangle {
    constructor(
      public x: number,
      public y: number,
      public width: number,
      public height: number,
    ) {}
  }
  class MockTexture {
    static EMPTY = new MockTexture()
    source?: MockImageSource
    width = 16
    height = 16
    destroyed = false
    constructor(opts?: { source?: MockImageSource; frame?: MockRectangle }) {
      this.source = opts?.source
      if (opts?.frame) {
        this.width = opts.frame.width
        this.height = opts.frame.height
      }
    }
    destroy() {
      this.destroyed = true
    }
  }
  class MockSprite {
    texture: unknown
    visible = true
    alpha = 1
    scale = { set: vi.fn() }
    constructor(tex?: unknown) {
      this.texture = tex
    }
  }
  class MockGraphics {
    clear() {
      return this
    }
    rect() {
      return this
    }
    moveTo() {
      return this
    }
    lineTo() {
      return this
    }
    circle() {
      return this
    }
    stroke() {
      return this
    }
  }
  class MockApplication {
    stage = { addChild: vi.fn() }
    ticker = { stop: vi.fn() }
    renderer: unknown = null
    canvas: HTMLCanvasElement
    render = vi.fn()
    destroy = vi.fn(() => {
      this.canvas.remove()
      this.renderer = null
    })
    init = vi.fn(async () => {
      this.renderer = {}
    })
    constructor() {
      this.canvas = document.createElement('canvas')
    }
  }
  return {
    Application: MockApplication,
    Graphics: MockGraphics,
    ImageSource: MockImageSource,
    Rectangle: MockRectangle,
    Sprite: MockSprite,
    Texture: MockTexture,
  }
})

import { AudioPlayer } from '@/components/preview/AudioPlayer'
import { GmRoomViewer } from '@/components/preview/gamemaker/GmRoomViewer'
import { SpritePlayer } from '@/components/preview/SpritePlayer'
import { VideoPlayer } from '@/components/preview/VideoPlayer'
import { ViewerBar, ViewerShortcutsPopover } from '@/components/preview/ViewerBar'
import { ViewportControls } from '@/components/preview/ViewportControls'
import { defaultViewport } from '@/preview/viewport'
import { HIDE_VIEWPORT_OVERLAYS } from '../helpers/viewportOverlays'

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

let host: HTMLDivElement
let root: Root
const origFetch = globalThis.fetch
const origCreateImageBitmap = globalThis.createImageBitmap

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  globalThis.fetch = origFetch
  globalThis.createImageBitmap = origCreateImageBitmap
})

const flush = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)))

/** Extracts the CSS selector list from HIDE_VIEWPORT_OVERLAYS so we verify elements against the real screenshot rule. */
const OVERLAY_HIDE_SELECTOR = HIDE_VIEWPORT_OVERLAYS.split('{')[0]!.trim()

describe('ViewerBar & ViewerShortcutsPopover', () => {
  const sampleShortcuts = [
    { keys: 'Space', action: 'Play or pause' },
    { keys: '← / →', action: 'Step frame' },
  ]

  it('opens and closes the ? popover via click, Close button, and outside click, with focus return', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          ViewerBar,
          {
            ariaLabel: 'Sample controls',
            testId: 'sample-bar',
            shortcuts: sampleShortcuts,
            shortcutsTitle: 'Sample shortcuts',
            shortcutsNotes: ['Helpful note'],
          },
          React.createElement('button', { type: 'button' }, 'Play'),
        ),
      )
    })

    const bar = host.querySelector('[data-testid="sample-bar"]')!
    expect(bar).not.toBeNull()
    expect(bar.getAttribute('role')).toBe('group')
    expect(bar.getAttribute('aria-label')).toBe('Sample controls')

    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="viewer-shortcuts-trigger"]')!
    expect(trigger).not.toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
    expect(trigger.hasAttribute('aria-controls')).toBe(false)
    expect(host.querySelector('[data-testid="viewer-shortcuts-popover"]')).toBeNull()

    // Open popover -> moves focus into dialog and sets aria-expanded/aria-controls.
    await act(async () => {
      trigger.click()
    })
    const popover = host.querySelector<HTMLElement>('[data-testid="viewer-shortcuts-popover"]')!
    expect(popover).not.toBeNull()
    expect(popover.getAttribute('role')).toBe('dialog')
    expect(popover.getAttribute('aria-label')).toBe('Sample shortcuts')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-controls')).toBe(popover.id)
    expect(document.activeElement).toBe(popover)
    expect(popover.textContent).toContain('Space')
    expect(popover.textContent).toContain('Play or pause')
    expect(popover.textContent).toContain('Helpful note')

    // Close button closes popover and restores focus to trigger.
    const closeBtn = popover.querySelector<HTMLButtonElement>('button[aria-label="Close keyboard shortcuts"]')!
    expect(closeBtn).not.toBeNull()
    await act(async () => {
      closeBtn.click()
    })
    expect(host.querySelector('[data-testid="viewer-shortcuts-popover"]')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)

    // Reopen and click outside -> closes popover.
    await act(async () => {
      trigger.click()
    })
    expect(host.querySelector('[data-testid="viewer-shortcuts-popover"]')).not.toBeNull()
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(host.querySelector('[data-testid="viewer-shortcuts-popover"]')).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it('isolates Escape and Space inside an open popover from React ancestors and window listeners', async () => {
    const parentKeyDown = vi.fn()
    const windowKeyDown = vi.fn()
    window.addEventListener('keydown', windowKeyDown)

    try {
      await act(async () => {
        root.render(
          React.createElement(
            'div',
            { onKeyDown: parentKeyDown },
            React.createElement(
              ViewerBar,
              {
                ariaLabel: 'Isolated bar',
                shortcuts: sampleShortcuts,
              },
              React.createElement('button', { type: 'button' }, 'Action'),
            ),
          ),
        )
      })

      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="viewer-shortcuts-trigger"]')!

      // When closed, Escape on the trigger bubbles normally to parent views.
      trigger.focus()
      await act(async () => {
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(parentKeyDown).toHaveBeenCalledTimes(1)
      parentKeyDown.mockClear()
      windowKeyDown.mockClear()

      // Space on the trigger itself does not bubble to parent play/pause handlers.
      await act(async () => {
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
      })
      expect(parentKeyDown).not.toHaveBeenCalled()
      expect(windowKeyDown).not.toHaveBeenCalled()

      // Open popover.
      await act(async () => {
        trigger.click()
      })
      const popover = host.querySelector<HTMLElement>('[data-testid="viewer-shortcuts-popover"]')!
      expect(popover).not.toBeNull()

      // Space on the popover dialog container does not bubble and prevents default scroll.
      const spaceEvt = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
      await act(async () => {
        popover.dispatchEvent(spaceEvt)
      })
      expect(spaceEvt.defaultPrevented).toBe(true)
      expect(parentKeyDown).not.toHaveBeenCalled()
      expect(windowKeyDown).not.toHaveBeenCalled()

      // Space on the inner Close button also does not bubble to parent/window (without preventing native button activation).
      const closeBtn = popover.querySelector<HTMLButtonElement>('button[aria-label="Close keyboard shortcuts"]')!
      const btnSpaceEvt = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
      await act(async () => {
        closeBtn.dispatchEvent(btnSpaceEvt)
      })
      expect(btnSpaceEvt.defaultPrevented).toBe(false)
      expect(parentKeyDown).not.toHaveBeenCalled()
      expect(windowKeyDown).not.toHaveBeenCalled()

      // Escape inside the open popover closes it, restores focus to trigger, and does NOT bubble to parent or window.
      await act(async () => {
        closeBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(host.querySelector('[data-testid="viewer-shortcuts-popover"]')).toBeNull()
      expect(document.activeElement).toBe(trigger)
      expect(parentKeyDown).not.toHaveBeenCalled()
      expect(windowKeyDown).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', windowKeyDown)
    }
  })

  it('marks overlay ViewerBar and standalone overlay ? trigger/popover to match HIDE_VIEWPORT_OVERLAYS', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(
            ViewerBar,
            {
              variant: 'overlay',
              className: 'gg-vp-tools',
              ariaLabel: 'Overlay tools',
              testId: 'overlay-bar',
              shortcuts: sampleShortcuts,
              shortcutsTriggerTestId: 'overlay-bar-trigger',
              shortcutsPopoverTestId: 'overlay-bar-popover',
            },
            React.createElement('button', { type: 'button', className: 'gg-vp-btn' }, 'Tool'),
          ),
          React.createElement(ViewerShortcutsPopover, {
            overlay: true,
            shortcuts: sampleShortcuts,
            triggerTestId: 'standalone-trigger',
            popoverTestId: 'standalone-popover',
          }),
        ),
      )
    })

    const bar = host.querySelector<HTMLElement>('[data-testid="overlay-bar"]')!
    expect(bar.classList.contains('gg-vp-bar')).toBe(true)
    expect(bar.hasAttribute('data-vp-overlay')).toBe(true)
    expect(bar.matches(OVERLAY_HIDE_SELECTOR)).toBe(true)

    const barTrigger = host.querySelector<HTMLButtonElement>('[data-testid="overlay-bar-trigger"]')!
    expect(barTrigger.hasAttribute('data-vp-overlay')).toBe(true)
    expect(barTrigger.matches(OVERLAY_HIDE_SELECTOR)).toBe(true)
    await act(async () => {
      barTrigger.click()
    })
    const barPopover = host.querySelector<HTMLElement>('[data-testid="overlay-bar-popover"]')!
    expect(barPopover.hasAttribute('data-vp-overlay')).toBe(true)
    expect(barPopover.matches(OVERLAY_HIDE_SELECTOR)).toBe(true)

    const standaloneTrigger = host.querySelector<HTMLButtonElement>('[data-testid="standalone-trigger"]')!
    expect(standaloneTrigger.hasAttribute('data-vp-overlay')).toBe(true)
    expect(standaloneTrigger.matches(OVERLAY_HIDE_SELECTOR)).toBe(true)
    await act(async () => {
      standaloneTrigger.click()
    })
    const standalonePopover = host.querySelector<HTMLElement>('[data-testid="standalone-popover"]')!
    expect(standalonePopover.hasAttribute('data-vp-overlay')).toBe(true)
    expect(standalonePopover.matches(OVERLAY_HIDE_SELECTOR)).toBe(true)
  })
})

describe('ViewportControls invariants with shared ViewerBar', () => {
  it('preserves viewport-controls details/summary, Escape focus return, reset button last, role=status, aria-labels, and hides permanent hint behind ?', async () => {
    const onChange = vi.fn()
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(ViewportControls, {
            prefs: defaultViewport(),
            onChange,
            onResetView: vi.fn(),
          }),
        ),
      )
    })

    // Permanent hint wall is gone; toolbar uses .gg-vp-bar.gg-vp-tools + data-vp-overlay.
    expect(host.querySelector('.gg-vp-hint')).toBeNull()
    const toolsBar = host.querySelector<HTMLElement>('[role="group"][aria-label="Viewport tools"]')!
    expect(toolsBar).not.toBeNull()
    expect(toolsBar.classList.contains('gg-vp-bar')).toBe(true)
    expect(toolsBar.classList.contains('gg-vp-tools')).toBe(true)
    expect(toolsBar.hasAttribute('data-vp-overlay')).toBe(true)

    // All existing aria-labels remain intact.
    for (const label of [
      'Grid',
      'Axes',
      'Reset view',
      'View mode',
      'Lighting preset',
      'Environment rotation',
      'Shadows',
      'Ground plane',
      'Show environment as background',
      'Exposure',
      'Field of view',
      'Tone mapping',
    ]) {
      expect(host.querySelector(`[aria-label="${label}"]`), `missing aria-label="${label}"`).not.toBeNull()
    }

    // Settings panel invariants: <details data-testid="viewport-controls">, <summary>, .gg-vp-reset last, role="status", Escape closes with focus return.
    const panel = host.querySelector<HTMLDetailsElement>('[data-testid="viewport-controls"]')!
    expect(panel).not.toBeNull()
    expect(panel.tagName).toBe('DETAILS')
    const summary = panel.querySelector<HTMLElement>('summary')!
    expect(summary).not.toBeNull()
    expect(panel.querySelector('[role="status"]')).not.toBeNull()
    const controls = panel.querySelectorAll('select, input, button')
    expect(controls[controls.length - 1]?.classList.contains('gg-vp-reset')).toBe(true)

    panel.open = true
    const exposure = panel.querySelector<HTMLInputElement>('input[aria-label="Exposure"]')!
    exposure.focus()
    await act(async () => {
      exposure.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(panel.open).toBe(false)
    expect(document.activeElement).toBe(summary)

    // Compact `?` shortcut popover carries overlay markers and shows 3D navigation controls.
    const helpBtn = host.querySelector<HTMLButtonElement>('[data-testid="viewport-shortcuts-trigger"]')!
    expect(helpBtn).not.toBeNull()
    expect(helpBtn.matches(OVERLAY_HIDE_SELECTOR)).toBe(true)
    await act(async () => {
      helpBtn.click()
    })
    const helpPopover = host.querySelector<HTMLElement>('[data-testid="viewport-shortcuts-popover"]')!
    expect(helpPopover).not.toBeNull()
    expect(helpPopover.matches(OVERLAY_HIDE_SELECTOR)).toBe(true)
    expect(helpPopover.textContent).toContain('Rotate camera')
    expect(helpPopover.textContent).toContain('Pan camera')
    expect(helpPopover.textContent).toContain('Zoom in / out')

    await act(async () => {
      helpPopover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[data-testid="viewport-shortcuts-popover"]')).toBeNull()
    expect(document.activeElement).toBe(helpBtn)
  })
})

describe('Media and 2D viewers with shared ViewerBar & ? popover', () => {
  it('AudioPlayer preserves testids/aria-labels, hides always-on hint wall, and isolates Space/Escape inside ?', async () => {
    const parentKeyDown = vi.fn()
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)

    try {
      await act(async () => {
        root.render(
          React.createElement(
            'div',
            { onKeyDown: parentKeyDown },
            React.createElement(AudioPlayer, {
              source: { kind: 'audio', url: '/files/1/raw', durationS: 5 },
              onRendered: vi.fn(),
            }),
          ),
        )
      })

      const player = host.querySelector('[data-testid="audio-player"]')!
      expect(player.getAttribute('role')).toBe('group')
      expect(player.getAttribute('aria-label')).toBe('Audio player')
      expect(host.querySelector('[data-testid="audio-readout"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="audio-volume"]')).not.toBeNull()
      expect(host.querySelector('[data-testid="audio-controls-bar"]')).not.toBeNull()
      expect(host.querySelector('.gg-hint')).toBeNull()

      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="audio-shortcuts-trigger"]')!
      await act(async () => {
        trigger.click()
      })
      const popover = host.querySelector<HTMLElement>('[data-testid="audio-shortcuts-popover"]')!
      expect(popover).not.toBeNull()
      expect(popover.textContent).toContain('Space')

      // Space inside open popover must NOT trigger audio playback.
      await act(async () => {
        popover.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
      })
      expect(playSpy).not.toHaveBeenCalled()

      // Escape inside open popover closes it without bubbling to parent.
      await act(async () => {
        popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(host.querySelector('[data-testid="audio-shortcuts-popover"]')).toBeNull()
      expect(document.activeElement).toBe(trigger)
      expect(parentKeyDown).not.toHaveBeenCalled()
    } finally {
      playSpy.mockRestore()
      pauseSpy.mockRestore()
    }
  })

  it('VideoPlayer preserves testids/buttons, hides always-on hint when fps is known, and toggles ? popover', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(VideoPlayer, {
            source: { kind: 'video', url: '/files/2/raw', durationS: 4, fps: 30 },
            onRendered: vi.fn(),
          }),
        ),
      )
    })

    expect(host.querySelector('[data-testid="video-player"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="video-readout"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="video-controls-bar"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label="Play video"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label="Previous frame"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label="Next frame"]')).not.toBeNull()
    expect(host.querySelector('.gg-hint')).toBeNull()

    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="video-shortcuts-trigger"]')!
    await act(async () => {
      trigger.click()
    })
    const popover = host.querySelector<HTMLElement>('[data-testid="video-shortcuts-popover"]')!
    expect(popover).not.toBeNull()
    expect(popover.textContent).toContain('Video starts muted')

    await act(async () => {
      popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[data-testid="video-shortcuts-popover"]')).toBeNull()
  })

  it('SpritePlayer preserves aria-label and isolates Space/Arrow/Escape inside its ? popover', async () => {
    const parentKeyDown = vi.fn()
    const onFrame = vi.fn()
    globalThis.fetch = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['png']) })) as unknown as typeof fetch
    globalThis.createImageBitmap = vi.fn(async () => ({ width: 16, height: 16, close: vi.fn() })) as unknown as typeof createImageBitmap

    await act(async () => {
      root.render(
        React.createElement(
          'div',
          { onKeyDown: parentKeyDown },
          React.createElement(SpritePlayer, {
            source: { kind: 'sprite', frames: ['/files/10/raw', '/files/11/raw'], fps: 12 },
            onRendered: vi.fn(),
            onFrame,
          }),
        ),
      )
    })
    await flush()

    const viewer = host.querySelector<HTMLElement>('[aria-label^="Sprite viewer"]')!
    expect(viewer).not.toBeNull()
    expect(host.querySelector('[data-testid="sprite-controls-bar"]')).not.toBeNull()

    // Pause first so playback state is deterministic.
    const pauseBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Pause animation"]')
    if (pauseBtn) {
      await act(async () => {
        pauseBtn.click()
      })
    }
    expect(host.querySelector('button[aria-label="Play animation"]')).not.toBeNull()
    onFrame.mockClear()

    // Open ? popover and press Space + ArrowRight -> must NOT resume playback or step frame.
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="sprite-shortcuts-trigger"]')!
    await act(async () => {
      trigger.click()
    })
    const popover = host.querySelector<HTMLElement>('[data-testid="sprite-shortcuts-popover"]')!
    expect(popover).not.toBeNull()

    await act(async () => {
      popover.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))
      popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('button[aria-label="Play animation"]')).not.toBeNull()
    expect(onFrame).not.toHaveBeenCalled()

    // Escape closes popover and never leaks to parent.
    await act(async () => {
      popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[data-testid="sprite-shortcuts-popover"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(parentKeyDown).not.toHaveBeenCalled()
  })

  it('GmRoomViewer preserves role="application" aria-label and isolates Escape inside its ? popover', async () => {
    const parentKeyDown = vi.fn()
    const getCtxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    const roomJson = JSON.stringify({
      resourceType: 'GMRoom',
      name: 'rm_level1',
      roomSettings: { Width: 320, Height: 240 },
      layers: [],
      views: [],
      viewSettings: { enableViews: false },
    })
    globalThis.fetch = vi.fn(async () => new Response(roomJson, { status: 200 })) as unknown as typeof fetch

    try {
      await act(async () => {
        root.render(
          React.createElement(
            'div',
            { onKeyDown: parentKeyDown },
            React.createElement(GmRoomViewer, {
              source: {
                kind: 'gm-room',
                fileRecordId: 20,
                name: 'rm_level1',
                url: '/files/20/raw',
                width: 320,
                height: 240,
                sprites: {},
                tilesets: {},
                objects: {},
                paths: {},
                missingSprites: [],
                incomplete: false,
              },
              onRendered: vi.fn(),
              onEmpty: vi.fn(),
            }),
          ),
        )
      })
      await flush()

      const canvas = host.querySelector<HTMLCanvasElement>('canvas[role="application"]')!
      expect(canvas).not.toBeNull()
      expect(canvas.getAttribute('aria-label')).toContain('GameMaker room rm_level1')
      expect(host.querySelector('[data-testid="gm-room-controls-bar"]')).not.toBeNull()

      const trigger = host.querySelector<HTMLButtonElement>('[data-testid="gm-room-shortcuts-trigger"]')!
      await act(async () => {
        trigger.click()
      })
      const popover = host.querySelector<HTMLElement>('[data-testid="gm-room-shortcuts-popover"]')!
      expect(popover).not.toBeNull()
      expect(popover.textContent).toContain('Fit room to view')

      await act(async () => {
        popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(host.querySelector('[data-testid="gm-room-shortcuts-popover"]')).toBeNull()
      expect(document.activeElement).toBe(trigger)
      expect(parentKeyDown).not.toHaveBeenCalled()
    } finally {
      getCtxSpy.mockRestore()
    }
  })
})
