// @vitest-environment jsdom
/**
 * Unit tests for SpritePlayer abort-during-init/decode WebGL & ImageBitmap cleanup
 * and SpriteSetFlipbook modal pause + key reset behavior.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

interface MockAppInstance {
  init: ReturnType<typeof vi.fn>
  destroy: ReturnType<typeof vi.fn>
  render: ReturnType<typeof vi.fn>
  loseContext: ReturnType<typeof vi.fn>
  canvas: HTMLCanvasElement
  renderer: unknown
}

const mockApps: MockAppInstance[] = []
let initDeferred: Deferred<void> | null = null
let destroyCallsLoseContext = false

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
    private contextLost = false
    loseContext = vi.fn(() => {
      this.contextLost = true
      this.canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
    })
    render = vi.fn()
    destroy = vi.fn(() => {
      if (destroyCallsLoseContext && !this.contextLost) this.loseContext()
      this.canvas.remove()
      this.renderer = null
    })
    init = vi.fn(async () => {
      if (initDeferred) await initDeferred.promise
      this.renderer = {
        gl: {
          isContextLost: () => this.contextLost,
          getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext: this.loseContext } : null),
        },
      }
    })
    constructor() {
      this.canvas = document.createElement('canvas')
      mockApps.push(this as unknown as MockAppInstance)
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

const useModalPauseSpy = vi.fn()
vi.mock('@/components/app/runtimeActivity', () => ({
  useModalPause: (open: boolean) => useModalPauseSpy(open),
}))

let flipbookPlayerMounts = 0
let lastFlipbookCallbacks: { onRendered: () => void; onFrame: (i: number) => void } | null = null
vi.mock('next/dynamic', () => ({
  default: () =>
    function MockDynamicSpritePlayer({ onRendered, onFrame }: { onRendered: () => void; onFrame: (i: number) => void }) {
      React.useEffect(() => {
        flipbookPlayerMounts++
        lastFlipbookCallbacks = { onRendered, onFrame }
      }, [onRendered, onFrame])
      return React.createElement('div', { 'data-testid': 'mock-sprite-player' })
    },
}))

import { SpriteSetFlipbook } from '@/components/app/SpriteSetFlipbook'
import { SpritePlayer } from '@/components/preview/SpritePlayer'
import type { SpriteSetSummary } from '@/lib/spriteSets'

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
  mockApps.length = 0
  initDeferred = null
  destroyCallsLoseContext = false
  useModalPauseSpy.mockReset()
  flipbookPlayerMounts = 0
  lastFlipbookCallbacks = null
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

describe('SpritePlayer abort-during-init cleanup', () => {
  it('destroys the Pixi app, loses the WebGL context, removes any canvas, and closes bitmaps when unmounted during app.init', async () => {
    const bmClose = vi.fn()
    globalThis.fetch = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['png']) })) as unknown as typeof fetch
    globalThis.createImageBitmap = vi.fn(async () => ({ width: 16, height: 16, close: bmClose })) as unknown as typeof createImageBitmap
    initDeferred = deferred<void>()
    const onRendered = vi.fn()

    await act(async () => {
      root.render(
        React.createElement(SpritePlayer, {
          source: { kind: 'sprite', frames: ['/files/1/raw'], fps: 12 },
          onRendered,
          onFrame: vi.fn(),
        }),
      )
    })
    await flush()

    expect(mockApps).toHaveLength(1)
    const app = mockApps[0]!
    expect(app.init).toHaveBeenCalledTimes(1)
    expect(app.destroy).not.toHaveBeenCalled()

    // Unmount while app.init() is still in flight.
    await act(async () => {
      root.unmount()
    })
    expect(bmClose).toHaveBeenCalledTimes(1)
    expect(app.destroy).not.toHaveBeenCalled()

    // Now app.init() settles after unmount: must destroy app, lose WebGL context, and never leave a canvas behind.
    await act(async () => {
      initDeferred!.resolve()
      await initDeferred!.promise
    })
    await flush()

    expect(app.destroy).toHaveBeenCalledTimes(1)
    expect(app.destroy).toHaveBeenCalledWith({ removeView: true }, { children: true, texture: true, textureSource: true })
    expect(app.loseContext).toHaveBeenCalledTimes(1)
    expect(app.canvas.isConnected).toBe(false)
    expect(onRendered).not.toHaveBeenCalled()
  })

  it('closes a late ImageBitmap that resolves after unmount during createImageBitmap', async () => {
    const bitmapDeferred = deferred<{ width: number; height: number; close: ReturnType<typeof vi.fn> }>()
    globalThis.fetch = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['png']) })) as unknown as typeof fetch
    globalThis.createImageBitmap = vi.fn(() => bitmapDeferred.promise) as unknown as typeof createImageBitmap
    const onRendered = vi.fn()

    await act(async () => {
      root.render(
        React.createElement(SpritePlayer, {
          source: { kind: 'sprite', frames: ['/files/2/raw'], fps: 12 },
          onRendered,
          onFrame: vi.fn(),
        }),
      )
    })
    await flush()

    // Unmount before createImageBitmap resolves.
    await act(async () => {
      root.unmount()
    })

    const lateClose = vi.fn()
    await act(async () => {
      bitmapDeferred.resolve({ width: 16, height: 16, close: lateClose })
      await bitmapDeferred.promise
    })
    await flush()

    expect(lateClose).toHaveBeenCalledTimes(1)
    expect(mockApps[0]?.init).not.toHaveBeenCalled()
    expect(onRendered).not.toHaveBeenCalled()
  })

  it('guards webglcontextlost during intentional unmount and closes bitmaps cleanly', async () => {
    destroyCallsLoseContext = true
    const bmClose = vi.fn()
    globalThis.fetch = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['png']) })) as unknown as typeof fetch
    globalThis.createImageBitmap = vi.fn(async () => ({ width: 16, height: 16, close: bmClose })) as unknown as typeof createImageBitmap
    const onRendered = vi.fn()

    await act(async () => {
      root.render(
        React.createElement(SpritePlayer, {
          source: { kind: 'sprite', frames: ['/files/3/raw'], fps: 12 },
          onRendered,
          onFrame: vi.fn(),
        }),
      )
    })
    await flush()

    expect(onRendered).toHaveBeenCalledTimes(1)
    expect(mockApps[0]?.canvas.isConnected).toBe(true)

    await act(async () => {
      root.unmount()
    })

    expect(mockApps[0]?.destroy).toHaveBeenCalledTimes(1)
    expect(mockApps[0]?.loseContext).toHaveBeenCalledTimes(1)
    expect(bmClose).toHaveBeenCalledTimes(1)
    expect(mockApps[0]?.canvas.isConnected).toBe(false)
  })
})

describe('SpriteSetFlipbook modal pause and key reset', () => {
  const mkSet = (key: string, label: string, ids: number[]): SpriteSetSummary => ({
    key,
    kind: 'sequence',
    label,
    frameCount: ids.length,
    memberIds: ids,
  })

  it('calls useModalPause with modal open state and resets SpritePlayer + rendered/frame state when set.key changes', async () => {
    const renderFlipbook = async (set: SpriteSetSummary | null) => {
      await act(async () => {
        root.render(
          React.createElement(
            MantineProvider,
            null,
            React.createElement(SpriteSetFlipbook, { set, onClose: vi.fn() }),
          ),
        )
      })
      await flush()
    }

    await renderFlipbook(null)
    expect(useModalPauseSpy).toHaveBeenLastCalledWith(false)
    expect(document.querySelector('[data-testid="sprite-set-flipbook"]')).toBeNull()

    await renderFlipbook(mkSet('set-a', 'hero_run', [1, 2, 3]))
    expect(useModalPauseSpy).toHaveBeenLastCalledWith(true)
    const boxA = document.querySelector('[data-testid="sprite-set-flipbook"]')
    expect(boxA).not.toBeNull()
    expect(boxA?.getAttribute('data-rendered')).toBe('false')
    expect(boxA?.getAttribute('data-frame')).toBe('0')
    expect(boxA?.textContent).toContain('Nothing on disk is changed.')
    expect(flipbookPlayerMounts).toBe(1)

    await act(async () => {
      lastFlipbookCallbacks?.onRendered()
      lastFlipbookCallbacks?.onFrame(2)
    })
    expect(document.querySelector('[data-testid="sprite-set-flipbook"]')?.getAttribute('data-rendered')).toBe('true')
    expect(document.querySelector('[data-testid="sprite-set-flipbook"]')?.getAttribute('data-frame')).toBe('2')

    // Switching directly to a different set.key remounts SpritePlayer and resets rendered/frame cleanly.
    await renderFlipbook(mkSet('set-b', 'slime_jump', [4, 5]))
    expect(flipbookPlayerMounts).toBe(2)
    const boxB = document.querySelector('[data-testid="sprite-set-flipbook"]')
    expect(boxB?.getAttribute('data-rendered')).toBe('false')
    expect(boxB?.getAttribute('data-frame')).toBe('0')
    expect(boxB?.textContent).toContain('Nothing on disk is changed.')

    await renderFlipbook(null)
    expect(useModalPauseSpy).toHaveBeenLastCalledWith(false)
  })
})
