'use client'

import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

import { POSTER_SIZE, POSTER_TIMEOUT_MS, type PosterState } from '@/preview/poster'
import type { ModelSource } from '@/preview/types'

import { disposeObject, fitCamera, loadModel } from './loadModel'

/**
 * Renders one model to a square WebP and POSTs it to `uploadUrl`. Meant for a hidden Electron window
 * driven by the job queue, not for people. One fixed look (neutral room light, one key light, solid
 * background, 3/4 view fitted to the bounds, no animation), so the same model gives the same poster.
 *
 * The root publishes `data-testid="poster"` and `data-poster-state` = rendering | done | error
 * (plus `data-poster-error` with a short reason) for the host window and for tests.
 */
export function PosterRenderer({ source, uploadUrl, size = POSTER_SIZE }: { source: ModelSource; uploadUrl: string; size?: number }) {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<PosterState>('rendering')
  const [reason, setReason] = useState<string | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(new Error('timeout')), POSTER_TIMEOUT_MS)
    let renderer: THREE.WebGLRenderer | null = null
    let loadedScene: THREE.Object3D | null = null
    const fail = (why: string) => {
      setReason(why)
      setState('error')
    }

    ;(async () => {
      try {
        const loaded = await loadModel(source, abort.signal)
        loadedScene = loaded.scene
        if (abort.signal.aborted) throw new Error('timeout')
        if (loaded.empty) throw new Error('no geometry') // never cache a blank poster
        renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
        renderer.setPixelRatio(1)
        renderer.setSize(size, size, false)
        renderer.toneMapping = THREE.NeutralToneMapping
        renderer.toneMappingExposure = 1
        const canvas = renderer.domElement
        canvas.addEventListener('webglcontextlost', (e) => {
          e.preventDefault()
          fail('graphics context lost')
        })
        host.current?.appendChild(canvas)

        const scene = new THREE.Scene()
        scene.background = new THREE.Color('#2b2f36')
        const pmrem = new THREE.PMREMGenerator(renderer)
        const room = new RoomEnvironment()
        const envTarget = pmrem.fromScene(room, 0.04)
        scene.environment = envTarget.texture
        const key = new THREE.DirectionalLight('#ffffff', 0.8)
        key.position.set(4 * loaded.radius, 3.5 * loaded.radius, 4 * loaded.radius)
        scene.add(key, new THREE.AmbientLight('#ffffff', 0.15), loaded.scene)

        const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000)
        fitCamera(camera, loaded.scene, null)
        camera.lookAt(0, loaded.radius * 0.5, 0)
        renderer.render(scene, camera)

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85))
        envTarget.dispose()
        pmrem.dispose()
        room.dispose()
        if (!blob || blob.type !== 'image/webp') throw new Error('webp encoding unavailable')
        const res = await fetch(uploadUrl, { method: 'POST', headers: { 'Content-Type': 'image/webp' }, body: blob, signal: abort.signal })
        if (!res.ok) throw new Error(`upload refused (${res.status})`)
        setState('done')
      } catch (e) {
        if (abort.signal.aborted && !(e instanceof Error && e.message === 'timeout') && abort.signal.reason?.message !== 'timeout') return // unmounted
        fail(abort.signal.reason?.message === 'timeout' ? 'timeout' : 'could not render this file')
      }
    })()

    return () => {
      clearTimeout(timer)
      abort.abort()
      if (loadedScene) disposeObject(loadedScene)
      if (renderer) {
        renderer.dispose()
        renderer.forceContextLoss()
        renderer.domElement.remove()
      }
    }
  }, [source, uploadUrl, size])

  return (
    <div data-testid="poster" data-poster-state={state} {...(reason ? { 'data-poster-error': reason } : {})}>
      <div ref={host} style={{ width: size, height: size }} />
    </div>
  )
}
