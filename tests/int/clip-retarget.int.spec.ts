import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { isIdentity, reexpressPositions, reexpressQuaternions, reexpression, retargetClip } from '@/components/preview/clipRetarget'

const rot = (x: number, y: number, z: number) => new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(x, y, z))
const compose = (q: THREE.Quaternion) => new THREE.Matrix4().compose(new THREE.Vector3(), q, new THREE.Vector3(1, 1, 1))
const close = (a: THREE.Matrix4, b: THREE.Matrix4) => a.elements.forEach((v, i) => expect(v).toBeCloseTo(b.elements[i], 5))

describe('clip retargeting: root-level re-expression', () => {
  // Synthetic: the clip file turns its parent +90 degrees about X and the model's parent is identity.
  const parentClip = rot(Math.PI / 2, 0, 0)
  const parentModel = new THREE.Matrix4()

  it('keeps the world transform of every key', () => {
    const m = reexpression(parentModel, parentClip)
    const keys = [new THREE.Quaternion(), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, -1.1, 2)), new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0.2, 0))]
    for (const q of keys) {
      const out = reexpressQuaternions([q.x, q.y, q.z, q.w], m)
      const was = parentClip.clone().multiply(compose(q))
      const now = parentModel.clone().multiply(compose(new THREE.Quaternion(out[0], out[1], out[2], out[3])))
      close(now, was)
    }
  })

  it('moves positions through the whole matrix, translation and scale included', () => {
    const clipParent = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.4, 0.1, -0.7)), new THREE.Vector3(0.01, 0.01, 0.01))
    const modelParent = new THREE.Matrix4().compose(new THREE.Vector3(-4, 0, 1), new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.2, 0.9, 0)), new THREE.Vector3(1, 1, 1))
    const m = reexpression(modelParent, clipParent)
    const p = [5, -6, 7]
    const [x, y, z] = reexpressPositions(p, m)
    const was = new THREE.Vector3(...p).applyMatrix4(clipParent)
    const now = new THREE.Vector3(x, y, z).applyMatrix4(modelParent)
    expect(now.distanceTo(was)).toBeLessThan(1e-4)
  })

  it('leaves the keys alone when the parents agree', () => {
    expect(isIdentity(reexpression(parentClip, parentClip.clone()))).toBe(true)
  })

  it('rewrites only root-level tracks and drops tracks the model lacks', () => {
    const build = (armatureRotX: number) => {
      const armature = new THREE.Object3D()
      armature.name = 'Armature'
      armature.rotation.x = armatureRotX
      const root = new THREE.Bone()
      root.name = 'root'
      const hip = new THREE.Bone()
      hip.name = 'hip'
      root.add(hip)
      armature.add(root)
      const scene = new THREE.Group()
      scene.add(armature)
      return scene
    }
    const clipScene = build(Math.PI / 2)
    const modelScene = build(0)
    const id = [0, 0, 0, 1]
    const clip = new THREE.AnimationClip('c', 1, [
      new THREE.QuaternionKeyframeTrack('root.quaternion', [0, 1], [...id, ...id]),
      new THREE.QuaternionKeyframeTrack('hip.quaternion', [0, 1], [...id, ...id]),
      new THREE.QuaternionKeyframeTrack('gone.quaternion', [0, 1], [...id, ...id]),
    ])
    const out = retargetClip(clip, clipScene, modelScene)
    expect(out.tracks.map((t) => t.name)).toEqual(['root.quaternion', 'hip.quaternion'])
    // root: its parent is the Armature (not a joint), so its key now carries the +90 degrees about X.
    const v = out.tracks[0].values
    const q = new THREE.Quaternion(v[0], v[1], v[2], v[3])
    expect(q.angleTo(new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0)))).toBeLessThan(1e-3)
    // hip: its parent is a joint, so the track is the same object.
    expect(out.tracks[1]).toBe(clip.tracks[1])
  })
})
