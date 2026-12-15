/**
 * Subject-only Three.js view-mode overrides (`shaded`, `wireframe`, `normals`, `uv`).
 * Replaces `scene.overrideMaterial` so ground planes, shadow catchers, grids, and axes helpers
 * keep their own appearance.
 */
import * as THREE from 'three'

import type { ViewportPrefs } from '@/preview/viewport'

/**
 * Applies `mode` strictly to meshes under `root` and returns a cleanup callback that restores the
 * original mesh materials / wireframe flags and disposes any temporary override resources.
 */
export function applySubjectViewMode(
  root: THREE.Object3D,
  mode: ViewportPrefs['viewMode'],
  makeUvTex: () => THREE.Texture,
): () => void {
  if (mode === 'wireframe') {
    const savedWireframe = new Map<THREE.Material, boolean>()
    root.traverse((o) => {
      const mats = (o as THREE.Mesh).material
      for (const m of Array.isArray(mats) ? mats : mats ? [mats] : []) {
        if ('wireframe' in m && !savedWireframe.has(m)) {
          const wm = m as THREE.MeshBasicMaterial
          savedWireframe.set(m, wm.wireframe)
          wm.wireframe = true
        }
      }
    })
    return () => {
      for (const [m, prev] of savedWireframe) {
        ;(m as THREE.MeshBasicMaterial).wireframe = prev
      }
    }
  }

  if (mode === 'normals' || mode === 'uv') {
    const uvTex = mode === 'uv' ? makeUvTex() : null
    const overrideMat =
      mode === 'normals'
        ? new THREE.MeshNormalMaterial()
        : new THREE.MeshBasicMaterial({ map: uvTex! })
    const savedMats = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>()
    root.traverse((o) => {
      const m = o as THREE.Mesh
      if (!m.isMesh) return
      savedMats.set(m, m.material)
      m.material = overrideMat
    })
    return () => {
      for (const [m, prev] of savedMats) {
        m.material = prev
      }
      uvTex?.dispose()
      overrideMat.dispose()
    }
  }

  return () => undefined
}
