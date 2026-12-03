/**
 * Playing a clip from another file on a model. Joints are bound by name, so the only difference left is how
 * the two files split the same world pose between the joint and the nodes above it (an Armature node turned
 * 90 degrees in one file and identity in the other, with the root joint turned the other way). A root-level
 * track (its node's parent is not a joint) is rewritten so that the model's parent matrix times the new
 * local transform equals the clip file's parent matrix times the old one. That is exact for every key, so no
 * file is changed and no pose is guessed. A model's own clips are never touched.
 */
import * as THREE from 'three'

const EPS = 1e-6

/** `M` with parentModel * (M * local) = parentClip * local, for any local transform. */
export function reexpression(parentModel: THREE.Matrix4, parentClip: THREE.Matrix4): THREE.Matrix4 {
  return parentModel.clone().invert().multiply(parentClip)
}

export function isIdentity(m: THREE.Matrix4): boolean {
  const id = new THREE.Matrix4()
  return m.elements.every((v, i) => Math.abs(v - id.elements[i]) < EPS)
}

/** Rotation keys (x, y, z, w per key): the rotation part of `m` applied before each key's rotation. */
export function reexpressQuaternions(values: ArrayLike<number>, m: THREE.Matrix4): Float32Array {
  const out = new Float32Array(values.length)
  const r = new THREE.Quaternion()
  m.decompose(new THREE.Vector3(), r, new THREE.Vector3())
  const q = new THREE.Quaternion()
  for (let i = 0; i + 3 < values.length; i += 4) {
    q.set(values[i], values[i + 1], values[i + 2], values[i + 3])
    q.premultiply(r).normalize()
    out[i] = q.x
    out[i + 1] = q.y
    out[i + 2] = q.z
    out[i + 3] = q.w
  }
  return out
}

/** Position keys (x, y, z per key): each point moved through the whole of `m`, scale and translation included. */
export function reexpressPositions(values: ArrayLike<number>, m: THREE.Matrix4): Float32Array {
  const out = new Float32Array(values.length)
  const v = new THREE.Vector3()
  for (let i = 0; i + 2 < values.length; i += 3) {
    v.set(values[i], values[i + 1], values[i + 2]).applyMatrix4(m)
    out[i] = v.x
    out[i + 1] = v.y
    out[i + 2] = v.z
  }
  return out
}

const byName = (root: THREE.Object3D): Map<string, THREE.Object3D> => {
  const map = new Map<string, THREE.Object3D>()
  root.traverse((o) => {
    if (o.name && !map.has(o.name)) map.set(o.name, o)
  })
  return map
}

const isJoint = (o: THREE.Object3D | null): boolean => !!o && (o as THREE.Bone).isBone === true

/**
 * The clip as the model should play it. `clipRoot` is the clip file's scene and `modelRoot` the model's.
 * Tracks of nodes the model does not have are dropped (they could not play).
 */
export function retargetClip(clip: THREE.AnimationClip, clipRoot: THREE.Object3D, modelRoot: THREE.Object3D): THREE.AnimationClip {
  clipRoot.updateMatrixWorld(true)
  modelRoot.updateMatrixWorld(true)
  const source = byName(clipRoot)
  const target = byName(modelRoot)
  const tracks: THREE.KeyframeTrack[] = []
  for (const track of clip.tracks) {
    const dot = track.name.lastIndexOf('.')
    const node = track.name.slice(0, dot)
    const property = track.name.slice(dot + 1)
    const from = source.get(node)
    const to = target.get(node)
    if (!to) continue
    const rootLevel = from?.parent != null && to.parent != null && !isJoint(from.parent) && !isJoint(to.parent)
    if (!from || !rootLevel || (property !== 'quaternion' && property !== 'position')) {
      tracks.push(track)
      continue
    }
    const m = reexpression(to.parent!.matrixWorld, from.parent!.matrixWorld)
    if (isIdentity(m)) {
      tracks.push(track)
    } else if (property === 'quaternion') {
      tracks.push(new THREE.QuaternionKeyframeTrack(track.name, Array.from(track.times), Array.from(reexpressQuaternions(track.values, m))))
    } else {
      tracks.push(new THREE.VectorKeyframeTrack(track.name, Array.from(track.times), Array.from(reexpressPositions(track.values, m))))
    }
  }
  return new THREE.AnimationClip(clip.name, clip.duration, tracks)
}
