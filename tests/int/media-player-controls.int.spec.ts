// @vitest-environment jsdom
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { AudioPlayer } from '@/components/preview/AudioPlayer'
import { VideoPlayer } from '@/components/preview/VideoPlayer'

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

beforeEach(() => {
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

describe('VideoPlayer pro review shortcuts & playback speed', () => {
  it('supports J/K/L/,/./M shortcuts and playbackRate speed selector while isolating open ?', async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined)
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined)

    try {
      await act(async () => {
        root.render(
          React.createElement(
            MantineProvider,
            null,
            React.createElement(VideoPlayer, {
              source: { kind: 'video', url: '/files/5/raw', durationS: 20, fps: 25 },
              onRendered: vi.fn(),
            }),
          ),
        )
      })

      const player = host.querySelector<HTMLElement>('[data-testid="video-player"]')!
      const video = host.querySelector<HTMLVideoElement>('video')!
      const speedSelect = host.querySelector<HTMLSelectElement>('[data-testid="video-speed"]')!
      expect(speedSelect.value).toBe('1')

      // Change speed to 1.5x
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(speedSelect, '1.5')
        speedSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(video.playbackRate).toBe(1.5)

      // M toggles mute
      expect(video.muted).toBe(true)
      await act(async () => {
        player.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true, cancelable: true }))
      })
      expect(video.muted).toBe(false)

      // L seeks +5s
      await act(async () => {
        player.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true, cancelable: true }))
      })
      expect(video.currentTime).toBe(5)

      // J seeks -5s
      await act(async () => {
        player.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, cancelable: true }))
      })
      expect(video.currentTime).toBe(0)

      // . steps forward one frame (middle of frame 1 at 25 fps = 1.5 / 25 = 0.06 s)
      await act(async () => {
        player.dispatchEvent(new KeyboardEvent('keydown', { key: '.', bubbles: true, cancelable: true }))
      })
      expect(video.currentTime).toBeCloseTo(0.06, 4)

      // , steps back one frame (middle of frame 0 at 25 fps = 0.5 / 25 = 0.02 s)
      await act(async () => {
        player.dispatchEvent(new KeyboardEvent('keydown', { key: ',', bubbles: true, cancelable: true }))
      })
      expect(video.currentTime).toBeCloseTo(0.02, 4)

      // K triggers play
      await act(async () => {
        player.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true }))
      })
      expect(playSpy).toHaveBeenCalled()

      // Shortcuts inside open ? popover do NOT trigger video actions
      playSpy.mockClear()
      await act(async () => {
        host.querySelector<HTMLButtonElement>('[data-testid="video-shortcuts-trigger"]')!.click()
      })
      const popover = host.querySelector<HTMLElement>('[data-testid="video-shortcuts-popover"]')!
      await act(async () => {
        popover.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true, cancelable: true }))
      })
      expect(playSpy).not.toHaveBeenCalled()
    } finally {
      playSpy.mockRestore()
      pauseSpy.mockRestore()
    }
  })
})

describe('AudioPlayer click-to-seek waveform & playback speed', () => {
  it('preserves aria-hidden waveform, seeks on pointer click, and updates playbackRate', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(AudioPlayer, {
            source: {
              kind: 'audio',
              url: '/files/6/raw',
              durationS: 10,
              peaks: [40, 120, 200, 80],
            },
            onRendered: vi.fn(),
          }),
        ),
      )
    })

    const audio = host.querySelector<HTMLAudioElement>('audio')!
    const svg = host.querySelector<SVGSVGElement>('[data-testid="audio-waveform"]')!
    expect(svg.getAttribute('aria-hidden')).toBe('true')

    vi.spyOn(svg, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      right: 500,
      width: 400,
      top: 0,
      bottom: 64,
      height: 64,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect)

    // Click at 50% across the waveform (left=100 + 200 = 300) -> 5.0 s of 10 s
    await act(async () => {
      svg.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 300 }))
    })
    expect(audio.currentTime).toBeCloseTo(5, 4)

    const speedSelect = host.querySelector<HTMLSelectElement>('[data-testid="audio-speed"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(speedSelect, '2')
      speedSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(audio.playbackRate).toBe(2)
  })
})
