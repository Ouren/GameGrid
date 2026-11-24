'use client'

import { ContactShadows, Environment, Lightformer } from '@react-three/drei'
import { useThree } from '@react-three/fiber'
import { useEffect } from 'react'
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'

import { LIGHTING_PRESET_DATA } from '@/preview/lightingPresets'
import type { ViewportPrefs } from '@/preview/viewport'

const DEG = Math.PI / 180

/** Plain functions so the three.js scene objects from hooks are mutated outside React render. */
function setSceneEnvironment(scene: THREE.Scene, tex: THREE.Texture | null, showBackground: boolean, rotationRad: number, intensity = 1): void {
  scene.environment = tex
  scene.environmentIntensity = intensity
  scene.background = tex && showBackground ? tex : null
  scene.environmentRotation.set(0, rotationRad, 0)
  scene.backgroundRotation.set(0, rotationRad, 0)
}

/** The neutral look: three.js RoomEnvironment, generated in the browser. */
function RoomEnv({ rotationRad, showBackground, intensity }: { rotationRad: number; showBackground: boolean; intensity: number }) {
  const gl = useThree((s) => s.gl)
  const scene = useThree((s) => s.scene)
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl)
    const room = new RoomEnvironment()
    const target = pmrem.fromScene(room, 0.04)
    setSceneEnvironment(scene, target.texture, showBackground, rotationRad, intensity)
    return () => {
      // Only clear what is still ours: when switching to a Lightformer preset its Environment has
      // already set scene.environment (layout effect) before this passive cleanup runs.
      if (scene.environment === target.texture) setSceneEnvironment(scene, null, false, 0)
      target.dispose()
      pmrem.dispose()
      room.dispose()
    }
  }, [gl, scene, showBackground, rotationRad, intensity])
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
export function Lighting({ prefs, radius }: { prefs: ViewportPrefs; radius: number }) {
  const { preset: id, rotationDeg, shadows, ground, showEnvironment } = prefs.lighting
  const preset = LIGHTING_PRESET_DATA[id]
  const rot = rotationDeg * DEG
  const lift = radius * 0.001
  const soft = shadows === 'soft'
  const debug = lightDebug()
  const useEnv = debug !== 'key'
  const useKey = debug !== 'env'

  return (
    <>
      {!useEnv ? null : preset.room ? (
        <RoomEnv rotationRad={rot} showBackground={showEnvironment} intensity={preset.environmentIntensity} />
      ) : (
        // Remounts per preset: the environment cube is rendered once (frames = 1) from these emitters.
        <Environment key={id} resolution={256} frames={1} environmentIntensity={preset.environmentIntensity} background={showEnvironment} environmentRotation={[0, rot, 0]} backgroundRotation={[0, rot, 0]}>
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
      {shadows === 'contact' && <ContactShadows position={[0, lift, 0]} opacity={0.55} scale={radius * 6} blur={2.5} far={radius * 2} resolution={512} />}
    </>
  )
}
