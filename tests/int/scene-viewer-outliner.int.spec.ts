// @vitest-environment jsdom
/**
 * Unit tests for Godot SceneViewer outliner positioning/Escape/WebGL unmount cleanup
 * and ViewportControls View mode consolidation.
 */
import { MantineProvider } from '@mantine/core'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as THREE from 'three'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

interface MockGlHandle {
  domElement: HTMLCanvasElement
  dispose: ReturnType<typeof vi.fn>
  forceContextLoss: ReturnType<typeof vi.fn>
  getContext: () => { isContextLost: () => boolean }
  isLost: () => boolean
  scene: THREE.Scene
  envDispose: ReturnType<typeof vi.fn>
}

const createdCanvases: MockGlHandle[] = []
let callOrder: string[] = []

const sharedThreeState = {
  camera: new THREE.PerspectiveCamera(45, 1, 0.1, 100),
  gl: { domElement: typeof document !== 'undefined' ? document.createElement('canvas') : ({ dataset: {} } as unknown as HTMLCanvasElement), toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 1 },
  invalidate: vi.fn(),
}

vi.mock('@react-three/fiber', () => ({
  Canvas: ({
    onCreated,
  }: {
    onCreated?: (state: { gl: THREE.WebGLRenderer; scene: THREE.Scene }) => void
    children?: React.ReactNode
  }) => {
    const canvasRef = React.useRef<HTMLCanvasElement>(null)
    const onCreatedRef = React.useRef(onCreated)
    onCreatedRef.current = onCreated
    React.useEffect(() => {
      const domElement = canvasRef.current ?? document.createElement('canvas')
      let lost = false
      const envDispose = vi.fn(() => {
        callOrder.push('env.dispose')
      })
      const scene = new THREE.Scene()
      const fakeEnv = new THREE.Texture()
      fakeEnv.dispose = envDispose
      scene.environment = fakeEnv
      const gl = {
        domElement,
        dispose: vi.fn(() => {
          callOrder.push('gl.dispose')
        }),
        forceContextLoss: vi.fn(() => {
          callOrder.push('gl.forceContextLoss')
          lost = true
          domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
        }),
        getContext: () => ({ isContextLost: () => lost }),
      }
      createdCanvases.push({
        domElement,
        dispose: gl.dispose,
        forceContextLoss: gl.forceContextLoss,
        getContext: gl.getContext,
        isLost: () => lost,
        scene,
        envDispose,
      })
      onCreatedRef.current?.({ gl: gl as unknown as THREE.WebGLRenderer, scene })
    }, [])
    return React.createElement('canvas', { ref: canvasRef, 'data-testid': 'mock-r3f-canvas' })
  },
  useThree: () => ({
    camera: sharedThreeState.camera,
    gl: sharedThreeState.gl,
    scene: new THREE.Scene(),
    invalidate: sharedThreeState.invalidate,
  }),
  useFrame: vi.fn(),
}))

vi.mock('@react-three/drei', () => ({
  OrbitControls: () => null,
  ContactShadows: () => null,
  Environment: () => null,
  Lightformer: () => null,
}))

vi.mock('@/components/preview/Lighting', () => ({
  Lighting: () => null,
  RoomEnv: () => null,
  disposeHdriCache: () => {},
}))

const mockBuiltDispose = vi.fn(() => {
  callOrder.push('built.dispose')
})

vi.mock('@/components/preview/scene3d/buildScene3d', () => ({
  buildScene3d: vi.fn(async () => ({
    scene: new THREE.Group(),
    radius: 2,
    empty: false,
    sceneLights: [],
    setWireframe: vi.fn(),
    setSceneLightsEnabled: vi.fn(),
    setNodeVisible: vi.fn(),
    dispose: mockBuiltDispose,
  })),
}))

import { SceneStage, SceneViewer } from '@/components/preview/scene3d/SceneViewer'
import { Viewport3dCanvas } from '@/components/preview/Viewport3dCanvas'
import { loadImageBitmaps, useCanvas2dViewport } from '@/components/preview/useCanvas2dViewport'
import { ViewportControls } from '@/components/preview/ViewportControls'
import type { Scene3dSource } from '@/preview/types'
import { defaultViewport, VIEW_MODES } from '@/preview/viewport'

const SAMPLE_SCENE: Scene3dSource = {
  kind: 'scene-3d',
  engine: 'godot',
  fileRecordId: 1,
  nodes: [
    { name: 'World', type: 'Node3D', parent: -1 },
    { name: 'Floor', type: 'MeshInstance3D', parent: 0 },
  ],
  materials: {},
  missingAssets: [],
  truncated: false,
  stats: { nodeCount: 2, meshCount: 1, lightCount: 0, subSceneCount: 0 },
}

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
  createdCanvases.length = 0
  callOrder = []
  mockBuiltDispose.mockClear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const flush = () => act(async () => new Promise<void>((r) => setTimeout(r, 0)))

describe('SceneViewer outliner positioning and keyboard close', () => {
  it('starts closed, opens below ViewportControls with gg-vp-outliner class, and closes cleanly on Escape', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(SceneViewer, {
            source: SAMPLE_SCENE,
            onRendered: vi.fn(),
          }),
        ),
      )
    })
    await flush()

    const viewer = host.querySelector('[data-testid="godot-scene-viewer"]')
    expect(viewer).not.toBeNull()
    expect(viewer?.querySelector('canvas')).not.toBeNull()
    expect(viewer?.getAttribute('data-viewport-preset')).toBe('neutral')
    expect(viewer?.getAttribute('data-view-mode')).toBe('shaded')
    expect(host.querySelector('[data-testid="godot-scene-summary"]')).not.toBeNull()

    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="godot-outliner-toggle"]')!
    expect(toggle).not.toBeNull()
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(host.querySelector('[data-testid="godot-scene-outliner"]')).toBeNull()

    // Open outliner.
    await act(async () => {
      toggle.click()
    })
    expect(toggle.getAttribute('aria-pressed')).toBe('true')

    const outliner = host.querySelector<HTMLElement>('[data-testid="godot-scene-outliner"]')!
    expect(outliner).not.toBeNull()
    expect(outliner.classList.contains('gg-vp-outliner')).toBe(true)
    expect(outliner.hasAttribute('data-vp-overlay')).toBe(true)
    expect(outliner.style.position).toBe('absolute')
    expect(outliner.style.top).toBe('56px')
    expect(outliner.style.left).toBe('8px')
    expect(outliner.style.zIndex).toBe('4')
    expect(outliner.style.maxHeight).toBe('calc(100% - 108px)')
    // jsdom's cssstyle drops container-query units (cqw), so verify the exact React inline style prop too.
    const reactPropsKey = Object.keys(outliner).find((k) => k.startsWith('__reactProps$'))
    const reactStyle = reactPropsKey ? (outliner as unknown as Record<string, { style?: React.CSSProperties }>)[reactPropsKey]?.style : undefined
    expect(reactStyle?.width).toBe('min(240px, calc(100cqw - 16px))')

    // Escape inside outliner closes it and restores focus to the Tree toggle button.
    const checkbox = outliner.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    checkbox.focus()
    expect(document.activeElement).toBe(checkbox)
    await act(async () => {
      checkbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[data-testid="godot-scene-outliner"]')).toBeNull()
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    expect(document.activeElement).toBe(toggle)

    // Reopen and press Escape on window while focus is outside outliner -> also closes cleanly.
    await act(async () => {
      toggle.click()
    })
    expect(host.querySelector('[data-testid="godot-scene-outliner"]')).not.toBeNull()
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[data-testid="godot-scene-outliner"]')).toBeNull()
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
  })

  it('releases scene/environment resources before forceContextLoss on unmount and ignores intentional webglcontextlost', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(SceneViewer, {
            source: SAMPLE_SCENE,
            onRendered: vi.fn(),
          }),
        ),
      )
    })
    await flush()

    expect(createdCanvases).toHaveLength(1)
    const handle = createdCanvases[0]!

    // Unmount triggers built.dispose, env.dispose, gl.dispose, then gl.forceContextLoss (which dispatches webglcontextlost).
    await act(async () => {
      root.unmount()
    })

    expect(mockBuiltDispose).toHaveBeenCalledTimes(1)
    expect(handle.envDispose).toHaveBeenCalledTimes(1)
    expect(handle.dispose).toHaveBeenCalledTimes(1)
    expect(handle.forceContextLoss).toHaveBeenCalledTimes(1)
    expect(callOrder.indexOf('built.dispose')).toBeLessThan(callOrder.indexOf('gl.forceContextLoss'))
    expect(callOrder.indexOf('env.dispose')).toBeLessThan(callOrder.indexOf('gl.forceContextLoss'))
    expect(callOrder.indexOf('gl.dispose')).toBeLessThan(callOrder.indexOf('gl.forceContextLoss'))
  })

  it('shows the context-lost alert on a genuine unexpected webglcontextlost while mounted', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(SceneViewer, {
            source: SAMPLE_SCENE,
            onRendered: vi.fn(),
          }),
        ),
      )
    })
    await flush()

    const handle = createdCanvases[0]!
    await act(async () => {
      handle.domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true }))
    })

    const alert = host.querySelector('[role="alert"]')
    expect(alert?.textContent).toContain('graphics context was lost')
  })
})

describe('ViewportControls View mode consolidation', () => {
  it('removes the standalone Wireframe toggle while keeping View mode select and Reset to defaults last', async () => {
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

    expect(host.querySelector('input[aria-label="Wireframe"]')).toBeNull()
    expect(host.querySelector('input[aria-label="Grid"]')).not.toBeNull()
    expect(host.querySelector('input[aria-label="Axes"]')).not.toBeNull()
    expect(host.querySelector('button[aria-label="Reset view"]')).not.toBeNull()

    const select = host.querySelector<HTMLSelectElement>('select[aria-label="View mode"]')!
    expect(select).not.toBeNull()
    expect(Array.from(select.options).map((o) => o.value)).toEqual([...VIEW_MODES])

    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'wireframe')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ viewMode: 'wireframe' }))

    const panel = host.querySelector<HTMLDetailsElement>('[data-testid="viewport-controls"]')!
    expect(panel).not.toBeNull()
    expect(panel.querySelector('summary')).not.toBeNull()
    expect(panel.querySelector('[role="status"]')).not.toBeNull()
    const controls = panel.querySelectorAll('select, input, button')
    expect(controls[controls.length - 1]?.classList.contains('gg-vp-reset')).toBe(true)
  })
})

describe('SceneStage FOV vs camera framing', () => {
  it('updates camera FOV without resetting user-orbited camera pose, while resetTick still re-frames', async () => {
    const built = {
      scene: new THREE.Group(),
      content: new THREE.Group(),
      nodeObjects: [],
      radius: 2,
      empty: false,
      sceneLights: [],
      setWireframe: vi.fn(),
      setSceneLightsEnabled: vi.fn(),
      setCollidersVisible: vi.fn(),
      colliderCount: 0,
      setNodeVisible: vi.fn(),
      dispose: vi.fn(),
    }
    const basePrefs = defaultViewport()
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(SceneStage, {
            built,
            nodeHidden: {},
            prefs: basePrefs,
            sceneLightsOn: false,
            collidersOn: false,
            resetTick: 0,
            onFirstFrame: vi.fn(),
          }),
        ),
      )
    })

    sharedThreeState.camera.position.set(11, 22, 33)
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(SceneStage, {
            built,
            nodeHidden: {},
            prefs: { ...basePrefs, fov: 70 },
            sceneLightsOn: false,
            collidersOn: false,
            resetTick: 0,
            onFirstFrame: vi.fn(),
          }),
        ),
      )
    })

    expect(sharedThreeState.camera.fov).toBe(70)
    expect(sharedThreeState.camera.position.toArray()).toEqual([11, 22, 33])

    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(SceneStage, {
            built,
            nodeHidden: {},
            prefs: { ...basePrefs, fov: 70 },
            sceneLightsOn: false,
            collidersOn: false,
            resetTick: 1,
            onFirstFrame: vi.fn(),
          }),
        ),
      )
    })

    expect(sharedThreeState.camera.position.toArray()).not.toEqual([11, 22, 33])
  })
})

describe('Viewport3dCanvas, Escape coordination, and 2D viewport regressions', () => {
  it('does not mount Canvas when active={false}, and keeps WebGL alive across StrictMode replay', async () => {
    await act(async () => {
      root.render(React.createElement(Viewport3dCanvas, { fov: 45, cameraPosition: [1, 1, 1], active: false }))
    })
    expect(createdCanvases).toHaveLength(0)

    await act(async () => {
      root.render(
        React.createElement(
          React.StrictMode,
          null,
          React.createElement(Viewport3dCanvas, { fov: 45, cameraPosition: [1, 1, 1], active: true }),
        ),
      )
    })
    await flush()
    expect(createdCanvases.length).toBeGreaterThanOrEqual(1)
    const last = createdCanvases[createdCanvases.length - 1]!
    expect(last.dispose).not.toHaveBeenCalled()
    expect(last.forceContextLoss).not.toHaveBeenCalled()
  })

  it('Escape inside open ViewportControls details panel closes only the panel, not SceneOutliner', async () => {
    await act(async () => {
      root.render(
        React.createElement(
          MantineProvider,
          null,
          React.createElement(SceneViewer, { source: SAMPLE_SCENE, onRendered: vi.fn() }),
        ),
      )
    })
    await flush()
    const toggle = host.querySelector<HTMLButtonElement>('[data-testid="godot-outliner-toggle"]')!
    await act(async () => toggle.click())
    const panel = host.querySelector<HTMLDetailsElement>('[data-testid="viewport-controls"]')!
    panel.open = true
    const select = panel.querySelector('select')!
    select.focus()
    await act(async () => {
      select.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(panel.open).toBe(false)
    expect(host.querySelector('[data-testid="godot-scene-outliner"]')).not.toBeNull()
  })

  it('useCanvas2dViewport tracks total drag distance, ignores pointercancel for onPick, compounds rapid wheels, and closes overwritten duplicate ImageBitmaps', async () => {
    const onPick = vi.fn()
    let latestZoom = 1
    function Harness() {
      const ref = React.useRef<HTMLCanvasElement>(null)
      const vp = useCanvas2dViewport({
        canvasRef: ref,
        viewW: 400,
        viewH: 300,
        initialCamera: { zoom: 1, x: 0, y: 0 },
        fitCameraFn: () => ({ zoom: 1, x: 0, y: 0 }),
        onPick,
      })
      latestZoom = vp.cam.zoom
      return React.createElement('canvas', {
        ref,
        'data-testid': 'vp2d-test',
        onPointerDown: vp.onPointerDown,
        onPointerMove: vp.onPointerMove,
        onPointerUp: vp.onPointerUp,
        onPointerCancel: (vp as { onPointerCancel?: React.PointerEventHandler<HTMLCanvasElement> }).onPointerCancel,
      })
    }
    await act(async () => {
      root.render(React.createElement(Harness))
    })
    const canvas = host.querySelector<HTMLCanvasElement>('[data-testid="vp2d-test"]')!
    canvas.setPointerCapture = vi.fn()
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect

    // Pan 20px in 2px steps -> must count as a drag, NOT a click pick
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 100, bubbles: true }))
      for (let step = 1; step <= 10; step++) {
        canvas.dispatchEvent(new PointerEvent('pointermove', { button: 0, pointerId: 1, clientX: 100 + step * 2, clientY: 100, bubbles: true }))
      }
      canvas.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 1, clientX: 120, clientY: 100, bubbles: true }))
    })
    expect(onPick).not.toHaveBeenCalled()

    // pointercancel must never fire onPick
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 2, clientX: 50, clientY: 50, bubbles: true }))
      canvas.dispatchEvent(new PointerEvent('pointercancel', { button: 0, pointerId: 2, clientX: 50, clientY: 50, bubbles: true }))
    })
    expect(onPick).not.toHaveBeenCalled()

    // Two synchronous wheel events must compound on the next animation frame flush
    await act(async () => {
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 200, clientY: 150, cancelable: true }))
      canvas.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, clientX: 200, clientY: 150, cancelable: true }))
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    })
    expect(latestZoom).toBeCloseTo(Math.exp(0.3), 3)

    // Duplicate key in loadImageBitmaps closes overwritten bitmap
    const closed: string[] = []
    let n = 0
    const origFetch = globalThis.fetch
    const origCreate = (globalThis as { createImageBitmap?: unknown }).createImageBitmap
    globalThis.fetch = vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x']) })) as unknown as typeof fetch
    ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = vi.fn(async () => {
      const id = `b${++n}`
      return { close: () => closed.push(id) }
    })
    try {
      const map = await loadImageBitmaps(
        [
          ['dup', '/a.png'],
          ['dup', '/b.png'],
        ],
        new AbortController().signal,
        { maxConcurrent: 1 },
      )
      expect(map.size).toBe(1)
      expect(closed).toEqual(['b1'])
    } finally {
      globalThis.fetch = origFetch
      ;(globalThis as { createImageBitmap?: unknown }).createImageBitmap = origCreate
    }
  })
})
