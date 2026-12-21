'use client'

import { ContactShadows, Environment, Lightformer } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { useCallback, useEffect, useMemo, useState } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js'

import { LIGHTING_PRESET_DATA } from '@/preview/lightingPresets'
import type { ViewportPrefs } from '@/preview/viewport'

const DEG = Math.PI / 180

interface CachedHdriEntry {
  promise: Promise<THREE.WebGLRenderTarget>
  target?: THREE.WebGLRenderTarget
}

/** Per-renderer PMREM cache so switching presets or rotating the sky never reloads the .hdr file. */
const hdriCache = new WeakMap<THREE.WebGLRenderer, Map<string, CachedHdriEntry>>()
/** Per-renderer cached RoomEnvironment PMREM target so lighting slider ticks never rebake it. */
const roomEnvCache = new WeakMap<THREE.WebGLRenderer, THREE.WebGLRenderTarget>()
const contextLostHooked = new WeakSet<HTMLCanvasElement>()

/** Disposes all cached HDRI and RoomEnvironment PMREM render targets for `gl` and clears its cache entries. */
export function disposeHdriCache(gl: THREE.WebGLRenderer): void {
  const roomTarget = roomEnvCache.get(gl)
  if (roomTarget) {
    roomEnvCache.delete(gl)
    roomTarget.dispose()
  }
  const byUrl = hdriCache.get(gl)
  if (!byUrl) return
  hdriCache.delete(gl)
  for (const entry of byUrl.values()) {
    if (entry.target) {
      entry.target.dispose()
      entry.target = undefined
    } else {
      entry.promise.then((target) => target.dispose()).catch(() => undefined)
    }
  }
}

function getRoomEnvTarget(gl: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  if (gl.domElement && !contextLostHooked.has(gl.domElement)) {
    contextLostHooked.add(gl.domElement)
    gl.domElement.addEventListener('webglcontextlost', () => disposeHdriCache(gl), { once: true })
  }
  const cached = roomEnvCache.get(gl)
  if (cached) return cached
  const pmrem = new THREE.PMREMGenerator(gl)
  const room = new RoomEnvironment()
  try {
    const target = pmrem.fromScene(room, 0.04)
    roomEnvCache.set(gl, target)
    return target
  } finally {
    pmrem.dispose()
    room.dispose()
  }
}

function loadHdriTarget(gl: THREE.WebGLRenderer, url: string): Promise<THREE.WebGLRenderTarget> {
  if (gl.domElement && !contextLostHooked.has(gl.domElement)) {
    contextLostHooked.add(gl.domElement)
    gl.domElement.addEventListener('webglcontextlost', () => disposeHdriCache(gl), { once: true })
  }
  let byUrl = hdriCache.get(gl)
  if (!byUrl) {
    byUrl = new Map()
    hdriCache.set(gl, byUrl)
  }
  const existing = byUrl.get(url)
  if (existing) return existing.promise
  const entry: CachedHdriEntry = {
    promise: undefined as unknown as Promise<THREE.WebGLRenderTarget>,
  }
  entry.promise = (async () => {
    const loader = new HDRLoader()
    loader.setDataType(THREE.HalfFloatType)
    const raw = await loader.loadAsync(url)
    const pmrem = new THREE.PMREMGenerator(gl)
    pmrem.compileEquirectangularShader()
    try {
      const target = pmrem.fromEquirectangular(raw)
      if (hdriCache.get(gl)?.get(url) === entry) {
        entry.target = target
      } else {
        target.dispose()
      }
      return target
    } finally {
      raw.dispose()
      pmrem.dispose()
    }
  })().catch((err) => {
    if (byUrl!.get(url) === entry) byUrl!.delete(url)
    throw err
  })
  byUrl.set(url, entry)
  return entry.promise
}

/** Plain functions so the three.js scene objects from hooks are mutated outside React render. */
function setEnvPending(gl: THREE.WebGLRenderer, pending: boolean): void {
  if (!gl.domElement) return
  if (pending) gl.domElement.dataset.envPending = '1'
  else delete gl.domElement.dataset.envPending
}

function setSceneEnvironment(
  scene: THREE.Scene,
  tex: THREE.Texture | null,
  showBackground: boolean,
  rotationRad: number,
  intensity = 1,
  backgroundBlur = 0,
): void {
  scene.environment = tex
  scene.environmentIntensity = intensity
  scene.background = tex && showBackground ? tex : null
  scene.backgroundBlurriness = tex && showBackground ? backgroundBlur : 0
  scene.environmentRotation.set(0, rotationRad, 0)
  scene.backgroundRotation.set(0, rotationRad, 0)
}

/** Bundled offline CC0 HDRI environment map, baked via PMREMGenerator and cached per renderer. */
function HdriEnv({
  url,
  rotationRad,
  showBackground,
  intensity,
  backgroundBlur,
  onError,
}: {
  url: string
  rotationRad: number
  showBackground: boolean
  intensity: number
  backgroundBlur: number
  onError: (url: string) => void
}) {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  const invalidate = useThree((s) => s.invalidate)
  const [tex, setTex] = useState<THREE.Texture | null>(null)

  useEffect(() => {
    let cancelled = false
    setEnvPending(gl, true)
    loadHdriTarget(gl, url)
      .then((target) => {
        if (cancelled) return
        setTex(target.texture)
        setEnvPending(gl, false)
      })
      .catch(() => {
        if (!cancelled) {
          setTex(null)
          setEnvPending(gl, false)
          onError(url)
        }
      })
    return () => {
      cancelled = true
      setEnvPending(gl, false)
    }
  }, [gl, url, onError])

  useEffect(() => {
    if (!tex) return
    setSceneEnvironment(scene, tex, showBackground, rotationRad, intensity, backgroundBlur)
    invalidate()
  }, [scene, invalidate, tex, showBackground, rotationRad, intensity, backgroundBlur])

  useEffect(() => {
    return () => {
      if (tex && scene.environment === tex) {
        setSceneEnvironment(scene, null, false, 0, 1, 0)
        invalidate()
      }
    }
  }, [scene, invalidate, tex])

  return null
}

/** Procedural fallback for the neutral look: three.js RoomEnvironment, generated once and cached per renderer. */
export function RoomEnv({
  rotationRad,
  showBackground,
  intensity,
  backgroundBlur,
}: {
  rotationRad: number
  showBackground: boolean
  intensity: number
  backgroundBlur: number
}) {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  const invalidate = useThree((s) => s.invalidate)
  const tex = useMemo(() => getRoomEnvTarget(gl).texture, [gl])

  useEffect(() => {
    setSceneEnvironment(scene, tex, showBackground, rotationRad, intensity, backgroundBlur)
    invalidate()
  }, [scene, invalidate, tex, showBackground, rotationRad, intensity, backgroundBlur])

  useEffect(() => {
    return () => {
      if (scene.environment === tex) {
        setSceneEnvironment(scene, null, false, 0)
        invalidate()
      }
    }
  }, [scene, invalidate, tex])

  return null
}

/** Test-only URL switch for calibrating presets: `?lightdebug=key` lights with the key only, `?lightdebug=env` with the environment only. */
function lightDebug(): 'key' | 'env' | null {
  const v = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('lightdebug')
  return v === 'key' || v === 'env' ? v : null
}

/**
 * Lights, environment, ground and shadows for one preset. The model sits centred on the origin with its
 * lowest point at y = 0 (MeshViewer does that), so the ground and shadows are at y = 0.
 */
export function Lighting({
  prefs,
  radius,
  dynamicShadows = false,
  contactShadowKey,
}: {
  prefs: ViewportPrefs
  radius: number
  dynamicShadows?: boolean
  contactShadowKey?: string | number
}) {
  const { preset: id, source = 'hdri', rotationDeg, envIntensity = 1, backgroundBlur = 0.15, shadows, ground, showEnvironment } = prefs.lighting
  const preset = LIGHTING_PRESET_DATA[id]
  const rot = rotationDeg * DEG
  const lift = radius * 0.001
  const soft = shadows === 'soft'
  const debug = lightDebug()
  const useEnv = debug !== 'key'
  const useKey = debug !== 'env'

  const [failedUrls, setFailedUrls] = useState<Record<string, true>>({})
  const handleHdriError = useCallback((url: string) => {
    setFailedUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }))
  }, [])
  const wantHdri = source === 'hdri' && Boolean(preset.hdriPath) && !failedUrls[preset.hdriPath]

  return (
    <>
      {!useEnv ? null : wantHdri ? (
        <HdriEnv
          url={preset.hdriPath}
          rotationRad={rot + preset.hdriRotationDeg * DEG}
          showBackground={showEnvironment}
          intensity={preset.hdriIntensity * envIntensity}
          backgroundBlur={backgroundBlur}
          onError={handleHdriError}
        />
      ) : preset.room ? (
        <RoomEnv
          rotationRad={rot}
          showBackground={showEnvironment}
          intensity={preset.environmentIntensity * envIntensity}
          backgroundBlur={backgroundBlur}
        />
      ) : (
        // Remounts per preset: the environment cube is rendered once (frames = 1) from these emitters.
        <Environment
          key={id}
          resolution={256}
          frames={1}
          environmentIntensity={preset.environmentIntensity * envIntensity}
          background={showEnvironment}
          backgroundBlurriness={showEnvironment ? backgroundBlur : 0}
          environmentRotation={[0, rot, 0]}
          backgroundRotation={[0, rot, 0]}
        >
          {preset.forms.map((f, i) => (
            <Lightformer key={i} form="rect" position={f.position} scale={f.size} color={f.color} intensity={f.intensity} target={[0, 0, 0]} />
          ))}
        </Environment>
      )}
      <ambientLight intensity={debug ? 0 : preset.ambient} />
      <directionalLight
        position={[preset.key.position[0] * radius, preset.key.position[1] * radius, preset.key.position[2] * radius]}
        color={preset.key.color}
        intensity={useKey ? preset.key.intensity : 0}
        castShadow={soft}
        shadow-mapSize={[2048, 2048]}
        shadow-bias={-0.0005}
        shadow-normalBias={radius * 0.02}
        shadow-camera-left={-radius * 3}
        shadow-camera-right={radius * 3}
        shadow-camera-top={radius * 3}
        shadow-camera-bottom={-radius * 3}
        shadow-camera-near={radius * 0.1}
        shadow-camera-far={radius * 30}
      />
      {ground ? (
        <mesh rotation-x={-Math.PI / 2} position-y={-lift} receiveShadow>
          <circleGeometry args={[radius * 6, 64]} />
          <meshStandardMaterial color={preset.groundColor} roughness={preset.groundRoughness} metalness={0} />
        </mesh>
      ) : (
        soft && (
          <mesh rotation-x={-Math.PI / 2} position-y={-lift} receiveShadow>
            <circleGeometry args={[radius * 6, 64]} />
            <shadowMaterial opacity={0.35} />
          </mesh>
        )
      )}
      {shadows === 'contact' && (
        <ContactShadows
          key={contactShadowKey}
          frames={dynamicShadows ? Infinity : 1}
          position={[0, lift, 0]}
          opacity={0.55}
          scale={radius * 6}
          blur={2.5}
          far={radius * 2}
          resolution={512}
        />
      )}
    </>
  )
}
