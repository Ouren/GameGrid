/**
 * Display-only corrections for a parsed FBX (the file is never changed): unit scale to metres, and the
 * up axis. The installed FBXLoader already rotates the scene -90° about X when UpAxis is 2 (Z-up), so
 * that case must NOT be rotated again here; it only handles what the loader leaves alone (X-up).
 */
import * as THREE from 'three'

const MIN_SCALE_CM = 1e-4
const MAX_SCALE_CM = 1e4

/** The unit scale in centimetres per unit, clamped; undefined unless it is a finite number > 0. */
export function usableUnitScaleCm(v: unknown): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return undefined
  return Math.min(MAX_SCALE_CM, Math.max(MIN_SCALE_CM, v))
}

/** Wraps a loaded FBX scene in a group carrying the display scale and axis correction. */
export function wrapFbxForDisplay(model: THREE.Object3D, unitScaleCm: unknown, upAxis: unknown): THREE.Group {
  const wrapper = new THREE.Group()
  wrapper.add(model)
  const cm = usableUnitScaleCm(unitScaleCm)
  if (cm !== undefined) wrapper.scale.setScalar(cm / 100)
  // upAxis 2 (Z-up): FBXLoader has already rotated `model`. upAxis 1 (Y-up): nothing to do.
  if (upAxis === 0) wrapper.rotation.z = Math.PI / 2 // X-up: the loader does not handle it
  wrapper.updateMatrixWorld(true)
  return wrapper
}

/** Whether anything would be drawn: at least one mesh or point set with vertices. A skeleton-only or animation-only file has none. */
export function hasGeometry(root: THREE.Object3D): boolean {
  let found = false
  root.traverse((o) => {
    const d = o as THREE.Mesh & { isPoints?: boolean }
    if ((d.isMesh || d.isPoints) && (d.geometry?.getAttribute('position')?.count ?? 0) > 0) found = true
  })
  return found && !new THREE.Box3().setFromObject(root).isEmpty()
}
