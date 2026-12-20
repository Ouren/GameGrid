'use client'

import { Canvas } from '@react-three/fiber'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { disposeHdriCache } from '../Lighting'
import { attachWebGlCleanup } from '../r3fViewport'

export interface Viewport3dCanvasProps {
  fov: number
  cameraPosition: [number, number, number]
  /** Set false while an error or empty state hides the canvas so cleanup runs cleanly. */
  active?: boolean
  children?: ReactNode
}

/**
 * Shared demand-rendered R3F `<Canvas>` with WebGL resource cleanup and `webglcontextlost` recovery UI.
 */
export function Viewport3dCanvas({
  fov,
  cameraPosition,
  active = true,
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
      <div role="alert" className="gg-vp-lost">
        Preview paused: the graphics context was lost.{' '}
        <button
          type="button"
          onClick={() => {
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
      shadows
      camera={{ fov, position: cameraPosition }}
      gl={{ preserveDrawingBuffer: true, antialias: true, alpha: true }}
      onCreated={({ gl, scene }) =>
        attachWebGlCleanup(gl, scene, {
          unmountingRef,
          rendererCleanupRef,
          onLost: () => setContextLost(true),
          onBeforeDispose: disposeHdriCache,
        })
      }
    >
      {children}
    </Canvas>
  )
}
