'use client'

import { OrbitControls } from '@react-three/drei'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

import { wrapFbxForDisplay } from '@/preview/fbxDisplay'
import { mapFbxUri, mapGltfUri } from '@/preview/uri'
import type { PreviewSource } from '@/preview/types'

type MeshSource = Extract<PreviewSource, { kind: 'mesh' | 'fbx' }>
interface Loaded {
  scene: THREE.Object3D
  clips: THREE.AnimationClip[]
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh
    mesh.geometry?.dispose()
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
    for (const m of mats) {
      for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose()
      m.dispose()
    }
  })
}

/** Fetches the model through the app's own routes. Sub-resources go through the URI policy. */
async function loadModel(source: MeshSource, signal: AbortSignal): Promise<Loaded> {
  const mainUrl = source.kind === 'fbx' ? source.url : source.glbUrl
  const res = await fetch(mainUrl, { signal })
  if (!res.ok) throw new Error('model failed to load')
  const data = await res.arrayBuffer()
  const manager = new THREE.LoadingManager()
  const mapUri = source.kind === 'fbx' ? mapFbxUri : mapGltfUri
  manager.setURLModifier((url) => mapUri(url, source.resolveBase, mainUrl) ?? 'data:,') // blocked refs load nothing
  if (source.kind === 'fbx') {
    const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js')
    const model = new FBXLoader(manager).parse(data, '')
    // Display only. FBXLoader already rotates Z-up scenes, so the wrapper must not rotate them again.
    const wrapper = wrapFbxForDisplay(model, source.unitScaleCm, source.upAxis)
    return { scene: wrapper, clips: [] } // FBX animation playback is out of v1
  }
  const loader = new GLTFLoader(manager)
  const gltf = await new Promise<{ scene: THREE.Object3D; animations: THREE.AnimationClip[] }>((resolve, reject) => loader.parse(data, '', resolve, reject))
  return { scene: gltf.scene, clips: gltf.animations }
}

/** Auto-fits the camera to the model bounds (a plain function: it mutates the three.js camera). */
function fitCamera(cam: THREE.PerspectiveCamera, scene: THREE.Object3D, controls: { target: THREE.Vector3; update(): void } | null): void {
  const box = new THREE.Box3().setFromObject(scene)
  if (box.isEmpty()) return
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  const radius = Math.max(size.length() / 2, 1e-3)
  const dist = radius / Math.sin((cam.fov * Math.PI) / 360)
  cam.position.copy(center).add(new THREE.Vector3(1, 0.7, 1).normalize().multiplyScalar(dist * 1.1))
  cam.near = dist / 100
  cam.far = dist * 100
  cam.updateProjectionMatrix()
  if (controls) {
    controls.target.copy(center)
    controls.update()
  }
}

function Model({ loaded, clip, playing, wireframe, onFirstFrame }: { loaded: Loaded; clip: number; playing: boolean; wireframe: boolean; onFirstFrame: () => void }) {
  const { camera, invalidate } = useThree()
  const controls = useRef<{ target: THREE.Vector3; update(): void } | null>(null)
  const mixer = useRef<THREE.AnimationMixer | null>(null)
  const drawn = useRef(false)

  useEffect(() => {
    fitCamera(camera as THREE.PerspectiveCamera, loaded.scene, controls.current)
  }, [loaded, camera])

  useEffect(() => {
    loaded.scene.traverse((o) => {
      const mats = (o as THREE.Mesh).material
      for (const m of Array.isArray(mats) ? mats : mats ? [mats] : []) (m as THREE.MeshBasicMaterial).wireframe = wireframe
    })
    invalidate()
  }, [loaded, wireframe, invalidate])

  useEffect(() => {
    mixer.current?.stopAllAction()
    mixer.current = null
    const c = loaded.clips[clip]
    if (!c) return
    const m = new THREE.AnimationMixer(loaded.scene)
    m.clipAction(c).play()
    mixer.current = m
    return () => {
      m.stopAllAction()
      m.uncacheRoot(loaded.scene)
    }
  }, [loaded, clip])

  useFrame((_, dt) => {
    if (playing) mixer.current?.update(dt)
    if (!drawn.current) {
      drawn.current = true
      onFirstFrame()
    }
  })

  return (
    <>
      <primitive object={loaded.scene} />
      <OrbitControls ref={controls as never} makeDefault enableDamping={false} />
    </>
  )
}

export function MeshViewer({ source, onRendered }: { source: MeshSource; onRendered: () => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [clip, setClip] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [wireframe, setWireframe] = useState(false)
  const [contextLost, setContextLost] = useState(false)
  const [canvasKey, setCanvasKey] = useState(0)

  useEffect(() => {
    const abort = new AbortController()
    let model: Loaded | null = null
    loadModel(source, abort.signal)
      .then((m) => {
        if (abort.signal.aborted) return disposeObject(m.scene)
        model = m
        setLoaded(m)
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('Could not preview this file.')
      })
    return () => {
      abort.abort()
      if (model) disposeObject(model.scene)
    }
  }, [source])

  if (error) return <p role="alert">{error}</p>
  return (
    <div>
      <div style={{ height: 400, background: '#2b2f36', position: 'relative' }}>
        {contextLost ? (
          <div role="alert" style={{ color: 'white', padding: 16 }}>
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
        ) : (
          <Canvas
            key={canvasKey}
            frameloop="always"
            camera={{ fov: 45, position: [2, 2, 2] }}
            gl={{ preserveDrawingBuffer: true, antialias: true }}
            onCreated={({ gl }) => {
              gl.domElement.addEventListener('webglcontextlost', (e) => {
                e.preventDefault()
                setContextLost(true)
              })
            }}
          >
            <hemisphereLight args={['#ffffff', '#555566', 1.2]} />
            <directionalLight position={[3, 5, 4]} intensity={2} />
            {loaded && <Model loaded={loaded} clip={clip} playing={playing} wireframe={wireframe} onFirstFrame={onRendered} />}
          </Canvas>
        )}
      </div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 8, flexWrap: 'wrap' }}>
        <label>
          <input type="checkbox" checked={wireframe} onChange={(e) => setWireframe(e.target.checked)} aria-label="Wireframe" /> Wireframe
        </label>
        {loaded && loaded.clips.length > 0 && (
          <>
            <label>
              Animation{' '}
              <select value={clip} onChange={(e) => setClip(Number(e.target.value))} aria-label="Animation clip">
                {loaded.clips.map((c, i) => (
                  <option key={i} value={i}>
                    {c.name || `Clip ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" onClick={() => setPlaying((p) => !p)} aria-label={playing ? 'Pause animation' : 'Play animation'}>
              {playing ? 'Pause' : 'Play'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}
