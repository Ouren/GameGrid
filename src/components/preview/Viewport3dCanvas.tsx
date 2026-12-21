'use client'

import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type * as THREE from 'three'

import { disposeHdriCache } from './Lighting'
import { attachWebGlCleanup, SETTLE_FRAMES, stampFrame } from './r3fViewport'

export interface Viewport3dCanvasProps {
  fov: number
  cameraPosition: [number, number, number]
  /** Set false while an error or empty state hides the canvas so cleanup runs cleanly. */
  active?: boolean
  shadows?: boolean
  /** Disable tone mapping (e.g. unlit Quake `.map` textures). */
  flat?: boolean
  canvasStyle?: CSSProperties
  lostStyle?: CSSProperties
  /** Runs before scene/renderer disposal on unmount or context loss (defaults to `disposeHdriCache`). */
  onBeforeDispose?: ((gl: THREE.WebGLRenderer) => void) | null
  /** Optional hook invoked right after WebGL cleanup registration when the renderer is created. */
  onCreated?: (state: { gl: THREE.WebGLRenderer; scene: THREE.Scene }) => void
  onContextLost?: () => void
  onReload?: () => void
  lostMessage?: string
  children?: ReactNode
}

/**
 * Shared demand-rendered R3F `<Canvas>` with StrictMode-safe WebGL resource cleanup and
 * `webglcontextlost` recovery UI. Used across all 5 3D viewers (`SceneViewer`, `MaterialViewer`,
 * `MeshViewer`, `ShaderViewer`, and `QuakeMapViewer`).
 */
export function Viewport3dCanvas({
  fov,
  cameraPosition,
  active = true,
  shadows = true,
  flat = false,
  canvasStyle,
  lostStyle,
  onBeforeDispose = disposeHdriCache,
  onCreated,
  onContextLost,
  onReload,
  lostMessage = 'Preview paused: the graphics context was lost.',
  children,
}: Viewport3dCanvasProps) {
  const [contextLost, setContextLost] = useState(false)
  const [canvasKey, setCanvasKey] = useState(0)
  const unmountingRef = useRef(false)
  const mountedRef = useRef(false)
  const rendererCleanupRef = useRef<(() => void) | null>(null)

  const showCanvas = active && !contextLost
  useEffect(() => {
    if (!showCanvas) return
    mountedRef.current = true
    unmountingRef.current = false
    return () => {
      mountedRef.current = false
      const cleanup = rendererCleanupRef.current
      queueMicrotask(() => {
        if (mountedRef.current) return
        if (cleanup && rendererCleanupRef.current === cleanup) {
          unmountingRef.current = true
          rendererCleanupRef.current = null
          cleanup()
        }
      })
    }
  }, [showCanvas, canvasKey])

  if (!active) return null

  if (contextLost) {
    return (
      <div role="alert" className="gg-vp-lost" style={lostStyle}>
        {lostMessage}{' '}
        <button
          type="button"
          onClick={() => {
            onReload?.()
            setContextLost(false)
            setCanvasKey((k) => k + 1)
          }}
        >
          Reload preview
        </button>
      </div>
    )
  }

  return (
    <Canvas
      key={canvasKey}
      frameloop="demand"
      resize={{ scroll: false, debounce: { scroll: 50, resize: 0 } }}
      shadows={shadows}
      flat={flat}
      style={canvasStyle}
      camera={{ fov, position: cameraPosition }}
      gl={{ preserveDrawingBuffer: true, antialias: true, alpha: true }}
      onCreated={({ gl, scene }) => {
        attachWebGlCleanup(gl, scene, {
          unmountingRef,
          rendererCleanupRef,
          onLost: () => {
            onContextLost?.()
            setContextLost(true)
          },
          ...(onBeforeDispose ? { onBeforeDispose } : {}),
        })
        onCreated?.({ gl, scene })
      }}
    >
      {children}
    </Canvas>
  )
}

/** Shared demand-render settle countdown and first-frame callback for R3F stages. */
export function useStageSettle(
  onFirstFrame: () => void,
  opts?: { onTick?: (delta: number) => boolean | void; resetClockOnRedraw?: boolean; stamp?: boolean },
): { redraw: (resumed?: boolean) => void; settleRef: React.MutableRefObject<number> } {
  const { gl, clock, invalidate } = useThree()
  const settleRef = useRef(0)
  const drawnRef = useRef(false)
  const onFirstFrameRef = useRef(onFirstFrame)
  const onTickRef = useRef(opts?.onTick)
  const stamp = opts?.stamp !== false
  const resetClock = opts?.resetClockOnRedraw === true

  useEffect(() => {
    onFirstFrameRef.current = onFirstFrame
  }, [onFirstFrame])
  useEffect(() => {
    onTickRef.current = opts?.onTick
  }, [opts?.onTick])

  const redraw = useCallback(
    (resumed = false) => {
      if (resetClock && resumed) clock.getDelta()
      settleRef.current = SETTLE_FRAMES
      invalidate()
    },
    [clock, invalidate, resetClock],
  )

  useFrame((_, dt) => {
    if (stamp) stampFrame(gl)
    const keepGoing = onTickRef.current?.(dt) === true
    if (!drawnRef.current) {
      drawnRef.current = true
      onFirstFrameRef.current()
    }
    if (settleRef.current > 0) settleRef.current--
    if (settleRef.current > 0 || keepGoing) invalidate()
  })

  return { redraw, settleRef }
}

/** Shared grid and axes guide helpers for 3D viewer stages. */
export function StageGuides({ radius, grid, axes, lift = 0.002 }: { radius: number; grid: boolean; axes: boolean; lift?: number }) {
  return (
    <>
      {grid && <gridHelper args={[radius * 8, 16, '#777777', '#444444']} position-y={lift} />}
      {axes && <axesHelper args={[radius * 1.2]} position-y={lift * 2} />}
    </>
  )
}
