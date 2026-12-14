'use client'

import React, { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js'

import type { PbrChannel, PbrSetMember } from '@/model/pbrSets'

type ShapeKind = 'sphere' | 'cube' | 'torus' | 'plane'
type EnvPreset = 'studio' | 'neutral' | 'outdoor'

const ENV_URLS: Readonly<Record<EnvPreset, string>> = {
  studio: '/env/studio-softbox.hdr',
  neutral: '/env/neutral.hdr',
  outdoor: '/env/outdoor.hdr',
}

function makeGeometry(shape: ShapeKind): THREE.BufferGeometry {
  let geo: THREE.BufferGeometry
  switch (shape) {
    case 'cube':
      geo = new THREE.BoxGeometry(1.55, 1.55, 1.55, 1, 1, 1)
      break
    case 'torus':
      geo = new THREE.TorusKnotGeometry(0.72, 0.24, 128, 32)
      break
    case 'plane':
      geo = new THREE.PlaneGeometry(2.2, 2.2, 1, 1)
      break
    default:
      geo = new THREE.SphereGeometry(1.05, 64, 48)
      break
  }
  const uv = geo.getAttribute('uv')
  if (uv && !geo.getAttribute('uv1')) geo.setAttribute('uv1', uv)
  return geo
}

function firstByChannel(members: readonly PbrSetMember[], channel: PbrChannel): PbrSetMember | undefined {
  return members.find((m) => m.channel === channel && m.loadable)
}

/**
 * Interactive Three.js PBR material previewer using bundled CC0 HDRI lighting.
 * Renders on demand unless auto-spin or user drag is active, and disposes all GPU objects on unmount.
 */
export function PbrMaterialBall({ members }: { members: readonly PbrSetMember[] }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const renderOnceRef = useRef<() => void>(() => {})
  const meshRef = useRef<THREE.Mesh | null>(null)
  const materialRef = useRef<THREE.MeshStandardMaterial | null>(null)
  const loadedTexturesRef = useRef<THREE.Texture[]>([])
  const sceneRef = useRef<THREE.Scene | null>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const envTargetRef = useRef<THREE.WebGLRenderTarget | null>(null)

  const [shape, setShape] = useState<ShapeKind>('sphere')
  const [tiling, setTiling] = useState<number>(1)
  const [envPreset, setEnvPreset] = useState<EnvPreset>('studio')
  const [autoSpin, setAutoSpin] = useState(false)
  const [webglError, setWebglError] = useState<string | null>(null)

  const autoSpinRef = useRef(autoSpin)
  const tilingRef = useRef(tiling)
  useEffect(() => {
    autoSpinRef.current = autoSpin
  }, [autoSpin])
  useEffect(() => {
    tilingRef.current = tiling
  }, [tiling])

  // Initialize Three.js renderer, camera, lights, material, and loaded PBR textures once.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    let disposed = false
    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'default' })
    } catch {
      queueMicrotask(() => {
        if (!disposed) setWebglError('WebGL is unavailable for 3D material preview.')
      })
      return
    }
    rendererRef.current = renderer
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 1.05
    renderer.setSize(host.clientWidth || 360, host.clientHeight || 260)
    host.innerHTML = ''
    host.appendChild(renderer.domElement)
    renderer.domElement.style.display = 'block'
    renderer.domElement.style.width = '100%'
    renderer.domElement.style.height = '100%'

    const scene = new THREE.Scene()
    sceneRef.current = scene
    const camera = new THREE.PerspectiveCamera(38, (host.clientWidth || 360) / (host.clientHeight || 260), 0.1, 100)
    camera.position.set(0, 0.25, 3.2)
    camera.lookAt(0, 0, 0)

    const hemi = new THREE.HemisphereLight(0xffffff, 0x262930, 0.6)
    const key = new THREE.DirectionalLight(0xfff5e8, 1.35)
    key.position.set(2.5, 3.2, 2.8)
    const rim = new THREE.DirectionalLight(0xc2dcff, 0.5)
    rim.position.set(-2.5, 1.4, -2.5)
    scene.add(hemi, key, rim)

    const material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.75,
      metalness: 0.0,
    })
    materialRef.current = material

    const mesh = new THREE.Mesh(makeGeometry('sphere'), material)
    meshRef.current = mesh
    scene.add(mesh)

    const renderOnce = () => {
      if (disposed) return
      renderer.render(scene, camera)
    }
    renderOnceRef.current = renderOnce

    // Load PBR textures cleanly.
    const texLoader = new THREE.TextureLoader()
    const textures: THREE.Texture[] = []
    loadedTexturesRef.current = textures

    const attachTexture = (url: string, colorSpace: THREE.ColorSpace, apply: (tex: THREE.Texture) => void) => {
      texLoader.load(
        url,
        (tex) => {
          if (disposed) {
            tex.dispose()
            return
          }
          tex.wrapS = THREE.RepeatWrapping
          tex.wrapT = THREE.RepeatWrapping
          tex.repeat.set(tilingRef.current, tilingRef.current)
          tex.colorSpace = colorSpace
          tex.needsUpdate = true
          textures.push(tex)
          apply(tex)
          material.needsUpdate = true
          renderOnce()
        },
        undefined,
        () => {
          // Ignore individual unreadable maps so valid channels still render cleanly.
        },
      )
    }

    const albedo = firstByChannel(members, 'albedo')
    const normal = firstByChannel(members, 'normal')
    const orm = firstByChannel(members, 'orm')
    const rough = firstByChannel(members, 'roughness')
    const metal = firstByChannel(members, 'metallic')
    const ao = firstByChannel(members, 'ao')
    const emissive = firstByChannel(members, 'emissive')
    const opacity = firstByChannel(members, 'opacity')

    if (albedo) attachTexture(albedo.url, THREE.SRGBColorSpace, (t) => (material.map = t))
    if (normal) attachTexture(normal.url, THREE.NoColorSpace, (t) => (material.normalMap = t))
    if (orm) {
      material.roughness = 1
      material.metalness = 1
      attachTexture(orm.url, THREE.NoColorSpace, (t) => {
        material.aoMap = t
        material.roughnessMap = t
        material.metalnessMap = t
      })
    } else {
      if (rough) {
        material.roughness = 1
        attachTexture(rough.url, THREE.NoColorSpace, (t) => (material.roughnessMap = t))
      }
      if (metal) {
        material.metalness = 1
        attachTexture(metal.url, THREE.NoColorSpace, (t) => (material.metalnessMap = t))
      }
      if (ao) attachTexture(ao.url, THREE.NoColorSpace, (t) => (material.aoMap = t))
    }
    if (emissive) {
      material.emissive = new THREE.Color(0xffffff)
      material.emissiveIntensity = 1
      attachTexture(emissive.url, THREE.SRGBColorSpace, (t) => (material.emissiveMap = t))
    }
    if (opacity) {
      material.transparent = true
      attachTexture(opacity.url, THREE.NoColorSpace, (t) => (material.alphaMap = t))
    }

    renderOnce()

    // Drag-to-orbit on mesh.
    let dragging = false
    let lastX = 0
    let lastY = 0
    const dom = renderer.domElement
    const onPointerDown = (e: PointerEvent) => {
      dragging = true
      lastX = e.clientX
      lastY = e.clientY
      dom.setPointerCapture?.(e.pointerId)
    }
    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return
      const dx = e.clientX - lastX
      const dy = e.clientY - lastY
      lastX = e.clientX
      lastY = e.clientY
      mesh.rotation.y += dx * 0.01
      mesh.rotation.x = Math.max(-1.3, Math.min(1.3, mesh.rotation.x + dy * 0.01))
      renderOnce()
    }
    const onPointerUp = (e: PointerEvent) => {
      dragging = false
      dom.releasePointerCapture?.(e.pointerId)
    }
    dom.addEventListener('pointerdown', onPointerDown)
    dom.addEventListener('pointermove', onPointerMove)
    dom.addEventListener('pointerup', onPointerUp)
    dom.addEventListener('pointercancel', onPointerUp)

    const ro = new ResizeObserver(() => {
      if (disposed) return
      const w = Math.max(120, host.clientWidth)
      const h = Math.max(120, host.clientHeight)
      camera.aspect = w / h
      camera.updateProjectionMatrix()
      renderer.setSize(w, h)
      renderOnce()
    })
    ro.observe(host)

    return () => {
      disposed = true
      ro.disconnect()
      dom.removeEventListener('pointerdown', onPointerDown)
      dom.removeEventListener('pointermove', onPointerMove)
      dom.removeEventListener('pointerup', onPointerUp)
      dom.removeEventListener('pointercancel', onPointerUp)
      for (const tex of textures) tex.dispose()
      mesh.geometry.dispose()
      material.dispose()
      envTargetRef.current?.dispose()
      envTargetRef.current = null
      renderer.dispose()
      rendererRef.current = null
      sceneRef.current = null
      meshRef.current = null
      materialRef.current = null
    }
  }, [members])

  // Switch geometry shape dynamically without tearing down the renderer or loaded textures.
  useEffect(() => {
    const mesh = meshRef.current
    if (!mesh) return
    const nextGeo = makeGeometry(shape)
    const oldGeo = mesh.geometry
    mesh.geometry = nextGeo
    oldGeo.dispose()
    renderOnceRef.current()
  }, [shape])

  const updateTiling = (nextTiling: number) => {
    setTiling(nextTiling)
    tilingRef.current = nextTiling
    for (const tex of loadedTexturesRef.current) {
      tex.repeat.set(nextTiling, nextTiling)
    }
    renderOnceRef.current()
  }

  // Load selected bundled CC0 HDRI environment cleanly.
  useEffect(() => {
    const renderer = rendererRef.current
    const scene = sceneRef.current
    if (!renderer || !scene) return
    let stale = false
    const loader = new RGBELoader()
    loader.setDataType(THREE.HalfFloatType)
    void loader
      .loadAsync(ENV_URLS[envPreset])
      .then((hdr) => {
        if (stale) {
          hdr.dispose()
          return
        }
        const pmrem = new THREE.PMREMGenerator(renderer)
        pmrem.compileEquirectangularShader()
        try {
          const nextTarget = pmrem.fromEquirectangular(hdr)
          envTargetRef.current?.dispose()
          envTargetRef.current = nextTarget
          scene.environment = nextTarget.texture
          renderOnceRef.current()
        } finally {
          hdr.dispose()
          pmrem.dispose()
        }
      })
      .catch(() => {
        // Keep directional/hemisphere fallback lighting active if HDR load fails.
      })
    return () => {
      stale = true
    }
  }, [envPreset])

  // On-demand spin loop only while Auto-spin is checked.
  useEffect(() => {
    if (!autoSpin) return
    let raf = 0
    const tick = () => {
      if (!autoSpinRef.current) return
      const mesh = meshRef.current
      if (mesh) mesh.rotation.y += 0.01
      renderOnceRef.current()
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [autoSpin])

  return (
    <div data-testid="pbr-material-ball" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, fontSize: 12 }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span>Shape</span>
          <select aria-label="Material preview shape" value={shape} onChange={(e) => setShape(e.target.value as ShapeKind)}>
            <option value="sphere">Sphere</option>
            <option value="cube">Cube</option>
            <option value="torus">Torus knot</option>
            <option value="plane">Plane</option>
          </select>
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span>Environment</span>
          <select aria-label="Material preview environment" value={envPreset} onChange={(e) => setEnvPreset(e.target.value as EnvPreset)}>
            <option value="studio">Studio softbox</option>
            <option value="neutral">Neutral</option>
            <option value="outdoor">Outdoor</option>
          </select>
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <span>Tiling ({tiling}x)</span>
          <input
            type="range"
            aria-label="Material UV tiling"
            min={1}
            max={4}
            step={0.5}
            value={tiling}
            onChange={(e) => updateTiling(Number(e.target.value))}
          />
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <input type="checkbox" checked={autoSpin} onChange={(e) => setAutoSpin(e.target.checked)} /> Spin
        </label>
      </div>

      {webglError ? (
        <p role="status" style={{ margin: 0, fontSize: 12 }}>
          {webglError}
        </p>
      ) : (
        <div
          ref={hostRef}
          aria-label="Interactive 3D PBR material preview canvas"
          style={{
            width: '100%',
            height: 260,
            borderRadius: 4,
            background: 'radial-gradient(circle at 50% 35%, #2b303a 0%, #14161a 100%)',
            cursor: 'grab',
            overflow: 'hidden',
          }}
        />
      )}
    </div>
  )
}
