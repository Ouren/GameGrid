'use client'

import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

import {
  isModelSource,
  POSTER_SIZE,
  POSTER_TIMEOUT_MS,
  SHADER_POSTER_TIMEOUT_MS,
  type PosterableSource,
  type PosterState,
} from '@/preview/poster'
import { defaultViewport } from '@/preview/viewport'

import { buildGodotMaterialScene, type BuiltGodotMaterial } from './godot/buildGodotMaterial'
import { buildGodotScene, type BuiltGodotScene } from './godot/buildGodotScene'
import { buildGodotShaderScene, type BuiltGodotShader } from './godot/buildGodotShader'
import { disposeObject, fitCamera, loadModel } from './loadModel'

/** Deterministic time snapshot (in seconds) for animated Godot shader posters. */
const SHADER_POSTER_TIME_S = 1.5

/**
 * Renders one 3D model, Godot material, or Godot shader to a square WebP and POSTs it to `uploadUrl`.
 * Meant for a hidden Electron window driven by the job queue, not for people. One fixed look
 * (neutral room light, one key light, solid background, 3/4 view fitted to the bounds), so the
 * same asset gives the same poster.
 *
 * The root publishes `data-testid="poster"` and `data-poster-state` = rendering | done | error
 * (plus `data-poster-error` with a short reason) for the host window and for tests.
 */
export function PosterRenderer({ source, uploadUrl, size = POSTER_SIZE }: { source: PosterableSource; uploadUrl: string; size?: number }) {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<PosterState>('rendering')
  const [reason, setReason] = useState<string | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    const timeoutMs = source.kind === 'godot-shader' ? SHADER_POSTER_TIMEOUT_MS : POSTER_TIMEOUT_MS
    const timer = setTimeout(() => abort.abort(new Error('timeout')), timeoutMs)
    let renderer: THREE.WebGLRenderer | null = null
    let loadedScene: THREE.Object3D | null = null
    let builtMat: BuiltGodotMaterial | null = null
    let builtScene: BuiltGodotScene | null = null
    let builtShader: BuiltGodotShader | null = null
    const fail = (why: string) => {
      setReason(why)
      setState('error')
    }

    ;(async () => {
      try {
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
        const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000)

        let envTarget: THREE.WebGLRenderTarget | null = null
        let pmrem: THREE.PMREMGenerator | null = null
        let room: RoomEnvironment | null = null

        if (isModelSource(source)) {
          const loaded = await loadModel(source, abort.signal)
          loadedScene = loaded.scene
          if (abort.signal.aborted) throw new Error('timeout')
          if (loaded.empty) throw new Error('no geometry') // never cache a blank poster
          pmrem = new THREE.PMREMGenerator(renderer)
          room = new RoomEnvironment()
          envTarget = pmrem.fromScene(room, 0.04)
          scene.environment = envTarget.texture
          const key = new THREE.DirectionalLight('#ffffff', 0.8)
          key.position.set(4 * loaded.radius, 3.5 * loaded.radius, 4 * loaded.radius)
          scene.add(key, new THREE.AmbientLight('#ffffff', 0.15), loaded.scene)
          fitCamera(camera, loaded.scene, null)
          camera.lookAt(0, loaded.radius * 0.5, 0)
        } else if (source.kind === 'godot-material') {
          builtMat = await buildGodotMaterialScene(source, abort.signal, 'sphere')
          if (abort.signal.aborted) throw new Error('timeout')
          if (!builtMat.isSky && !builtMat.is2d) {
            pmrem = new THREE.PMREMGenerator(renderer)
            room = new RoomEnvironment()
            envTarget = pmrem.fromScene(room, 0.04)
            scene.environment = envTarget.texture
            const key = new THREE.DirectionalLight('#ffffff', 0.9)
            key.position.set(4, 3.5, 4)
            scene.add(key, new THREE.AmbientLight('#ffffff', 0.2))
            camera.position.set(1.75, 1.5, 2.05)
            camera.lookAt(0, 1.0, 0)
          } else if (builtMat.is2d) {
            camera.position.set(0, 1.0, 2.5)
            camera.lookAt(0, 1.0, 0)
          } else {
            camera.position.set(0, 0, 0.1)
            camera.lookAt(0, 0, -1)
          }
          scene.add(builtMat.scene)
        } else if (source.kind === 'godot-scene') {
          builtScene = await buildGodotScene(source, abort.signal)
          if (abort.signal.aborted) throw new Error('timeout')
          if (builtScene.empty) throw new Error('no geometry')
          pmrem = new THREE.PMREMGenerator(renderer)
          room = new RoomEnvironment()
          envTarget = pmrem.fromScene(room, 0.04)
          scene.environment = envTarget.texture
          const r = builtScene.radius || 1
          const key = new THREE.DirectionalLight('#ffffff', 0.85)
          key.position.set(4 * r, 3.5 * r, 4 * r)
          scene.add(key, new THREE.AmbientLight('#ffffff', 0.2), builtScene.scene)
          fitCamera(camera, builtScene.scene, null)
          camera.lookAt(0, r * 0.5, 0)
        } else {
          const res = await buildGodotShaderScene(source, abort.signal, 'sphere')
          if (abort.signal.aborted) throw new Error('timeout')
          if (!res.ok) throw new Error(res.reason)
          builtShader = res.built
          if (builtShader.isSky) {
            camera.position.set(0, 0, 0.1)
            camera.lookAt(0, 0, -1)
          } else if (builtShader.is2d) {
            camera.position.set(0, 1.0, 2.5)
            camera.lookAt(0, 1.0, 0)
          } else {
            camera.position.set(1.75, 1.5, 2.05)
            camera.lookAt(0, 1.0, 0)
          }
          camera.updateMatrixWorld(true)
          builtShader.setFrameState(builtShader.transpiled.usesTime ? SHADER_POSTER_TIME_S : 0, size, size)
          builtShader.applyLighting(defaultViewport(), camera)
          scene.add(builtShader.scene)
        }

        renderer.render(scene, camera)

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.85))
        envTarget?.dispose()
        pmrem?.dispose()
        room?.dispose()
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
      builtMat?.dispose()
      builtScene?.dispose()
      builtShader?.dispose()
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
