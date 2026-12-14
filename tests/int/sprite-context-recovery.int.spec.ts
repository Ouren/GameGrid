// @vitest-environment jsdom
/** Verifies SpritePlayer handles WebGL context loss with a recoverable Reload preview action. */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

let appInitCount = 0
vi.mock('pixi.js', () => {
  class MockTexture {
    destroyed = false
    width = 16
    height = 16
    destroy() {
      this.destroyed = true
    }
    static EMPTY = new MockTexture()
  }
  class MockImageSource {
    destroyed = false
    constructor(public opts: unknown) {}
    destroy() {
      this.destroyed = true
    }
  }
  class MockSprite {
    scale = { set: () => {} }
    visible = true
    texture: unknown
    constructor(t: unknown) {
      this.texture = t
    }
  }
  class MockGraphics {
    clear() {}
    rect() {}
    stroke() {}
  }
  class MockApplication {
    canvas = document.createElement('canvas')
    stage = { addChild: () => {} }
    ticker = { stop: () => {} }
    renderer = {}
    async init() {
      appInitCount += 1
    }
    render() {}
    destroy() {}
  }
  return {
    Application: MockApplication,
    Graphics: MockGraphics,
    ImageSource: MockImageSource,
    Rectangle: class {},
    Sprite: MockSprite,
    Texture: MockTexture,
  }
})

import { SpritePlayer } from '@/components/preview/SpritePlayer'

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
  globalThis.createImageBitmap = (async () => ({ width: 16, height: 16, close: () => {} })) as unknown as typeof createImageBitmap
  globalThis.fetch = (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as typeof fetch
})

let box: HTMLDivElement
let root: Root

beforeEach(() => {
  appInitCount = 0
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})

afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})

const wait = (ms = 30) => act(async () => new Promise<void>((r) => setTimeout(r, ms)))

describe('SpritePlayer WebGL context-loss recovery', () => {
  it('shows Reload preview on webglcontextlost and re-initializes Pixi when clicked', async () => {
    await act(async () =>
      root.render(
        React.createElement(SpritePlayer, {
          source: {
            kind: 'sprite',
            width: 16,
            height: 16,
            fps: 4,
            frames: ['/files/1/raw'],
          },
          onRendered: () => undefined,
          onFrame: () => undefined,
        }),
      ),
    )
    await wait()
    expect(appInitCount).toBe(1)

    const canvas = box.querySelector('canvas')!
    expect(canvas).not.toBeNull()

    await act(async () => {
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
    })
    await wait()

    const banner = box.querySelector('[data-testid="sprite-context-lost"]')
    const reload = box.querySelector<HTMLButtonElement>('[data-testid="sprite-reload-preview"]')
    expect(banner?.textContent).toContain('graphics context was lost')
    expect(reload).not.toBeNull()

    await act(async () => {
      reload!.click()
    })
    await wait()

    expect(appInitCount).toBe(2)
    expect(box.querySelector('[data-testid="sprite-context-lost"]')).toBeNull()
    expect(box.querySelector('canvas')).not.toBeNull()
  })
})
