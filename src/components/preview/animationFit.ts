/**
 * Two checks the 3D viewer runs on a loaded model, neither of which changes the file's data:
 *  - `isStaticClip`: a clip in which nothing changes over its keys (one pose, as a leftover export take can be).
 *    Playing it replaces the rest pose with that pose, which can tip a model over, so the viewer opens at rest.
 *  - `fitBounds`: the box the camera and the ground are fitted to. It is measured after skinning (what is
 *    drawn now, not the bind pose a skinned mesh was first measured in), and one skinned mesh that is far out
 *    of scale with the others (a shell exported in centimetres beside a body in metres) is left out of it.
 */
import * as THREE from 'three'

/** Two keys of a track are the same when every component is within this. */
const SAME = 1e-5
/** A skinned mesh this many times larger than the next one down is out of scale. */
export const OUTLIER_RATIO = 20

/** True when no track of the clip changes over its keys, or the clip has no tracks. */
export function isStaticClip(clip: THREE.AnimationClip): boolean {
  for (const track of clip.tracks) {
    const keys = track.times.length
    if (keys < 2) continue
    const stride = track.values.length / keys
    for (let key = 1; key < keys; key++) {
      for (let c = 0; c < stride; c++) {
        if (Math.abs(track.values[key * stride + c]! - track.values[c]!) > SAME) return false
      }
    }
  }
  return true
}

export interface FitBounds {
  /** The box to fit to. Empty when nothing has a size. */
  box: THREE.Box3
  /** Names of the meshes left out of it for being far out of scale. */
  skipped: string[]
}

interface Part {
  name: string
  box: THREE.Box3
  size: number
  skinned: boolean
}

/** What every mesh occupies now, in world space. A skinned mesh is measured with its bones as they are. */
function parts(root: THREE.Object3D): Part[] {
  root.updateMatrixWorld(true)
  const found: Part[] = []
  root.traverseVisible((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.geometry) return
    const skinned = (o as THREE.SkinnedMesh).isSkinnedMesh === true
    const instanced = (o as THREE.InstancedMesh).isInstancedMesh === true
    let local: THREE.Box3 | null
    if (skinned) {
      const s = o as THREE.SkinnedMesh
      s.skeleton.update()
      s.computeBoundingBox()
      local = s.boundingBox
    } else if (instanced) {
      const im = o as THREE.InstancedMesh
      if (im.boundingBox === null) im.computeBoundingBox()
      local = im.boundingBox
    } else {
      if (mesh.geometry.boundingBox === null) mesh.geometry.computeBoundingBox()
      local = mesh.geometry.boundingBox
    }
    if (!local || local.isEmpty()) return
    const box = local.clone().applyMatrix4(o.matrixWorld)
    found.push({ name: o.name || 'unnamed mesh', box, size: box.getSize(new THREE.Vector3()).length(), skinned })
  })
  return found
}

/** The box to fit the camera and the ground to. See the file comment. */
export function fitBounds(root: THREE.Object3D): FitBounds {
  const all = parts(root)
  const sized = all.filter((p) => p.size > 0).sort((a, b) => b.size - a.size)
  // The first big step down in size, among the larger half of the meshes, decides; only skinned meshes are left out.
  let leave = 0
  const most = Math.max(1, Math.floor(sized.length / 2))
  for (let k = 0; k < most && k + 1 < sized.length; k++) {
    if (sized[k]!.size / sized[k + 1]!.size > OUTLIER_RATIO) {
      if (sized.slice(0, k + 1).every((p) => p.skinned)) leave = k + 1
      break
    }
  }
  const out = new Set(sized.slice(0, leave))
  const box = new THREE.Box3()
  for (const p of all) if (!out.has(p)) box.union(p.box)
  return { box, skipped: sized.slice(0, leave).map((p) => p.name) }
}
