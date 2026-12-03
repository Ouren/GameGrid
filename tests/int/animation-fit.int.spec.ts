/**
 * The 3D viewer's two guards on a loaded model (src/components/preview/animationFit.ts): a clip in which
 * nothing changes is a static pose (the viewer opens at rest), and one skinned mesh far out of scale with
 * the rest is left out of the camera fit. Built from plain three.js objects; no file data is changed.
 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { fitBounds, isStaticClip, OUTLIER_RATIO } from '@/components/preview/animationFit'

const vec = (name: string, times: number[], values: number[]) => new THREE.VectorKeyframeTrack(name, times, values)
const quat = (name: string, times: number[], values: number[]) => new THREE.QuaternionKeyframeTrack(name, times, values)

describe('isStaticClip', () => {
  it('is true when every track holds one value across its keys (a leftover one-pose take)', () => {
    const clip = new THREE.AnimationClip('Take 001', 1.3, [
      quat('root.quaternion', [0, 1.3], [0, 0, 0, 1, 0, 0, 0, 1]), // identity, where the rest pose is -90 degrees about X
      vec('leg.position', [0, 1.3], [1, 2, 3, 1, 2, 3]),
    ])
    expect(isStaticClip(clip)).toBe(true)
  })

  it('is false when any value changes over the keys', () => {
    const clip = new THREE.AnimationClip('walk', 1, [vec('a.position', [0, 1], [0, 0, 0, 0, 0, 0]), vec('b.position', [0, 1], [0, 0, 0, 0, 0.5, 0])])
    expect(isStaticClip(clip)).toBe(false)
  })

  it('is false for a small change and true for noise below the tolerance', () => {
    expect(isStaticClip(new THREE.AnimationClip('a', 1, [vec('a.position', [0, 1], [0, 0, 0, 0.001, 0, 0])]))).toBe(false)
    expect(isStaticClip(new THREE.AnimationClip('b', 1, [vec('a.position', [0, 1], [0, 0, 0, 1e-7, 0, 0])]))).toBe(true)
  })

  it('treats single-key tracks and a clip with no tracks as one pose', () => {
    expect(isStaticClip(new THREE.AnimationClip('one', 1, [vec('a.position', [0], [1, 2, 3])]))).toBe(true)
    expect(isStaticClip(new THREE.AnimationClip('none', 1, []))).toBe(true)
  })

  it('checks every key, not only the first and last', () => {
    const clip = new THREE.AnimationClip('bump', 2, [vec('a.position', [0, 1, 2], [0, 0, 0, 5, 0, 0, 0, 0, 0])])
    expect(isStaticClip(clip)).toBe(false)
  })
})

/** A skinned box of `size` on one bone, with the bone moved by `bonePos`. */
function skinned(name: string, size: number, bonePos = new THREE.Vector3()): { mesh: THREE.SkinnedMesh; bone: THREE.Bone } {
  const geometry = new THREE.BoxGeometry(size, size, size)
  const n = geometry.attributes.position!.count
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0), 4))
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4))
  const bone = new THREE.Bone()
  bone.position.copy(bonePos)
  const mesh = new THREE.SkinnedMesh(geometry, new THREE.MeshBasicMaterial())
  mesh.name = name
  mesh.add(bone)
  mesh.bind(new THREE.Skeleton([bone]))
  return { mesh, bone }
}

const sceneOf = (...objects: THREE.Object3D[]) => {
  const root = new THREE.Group()
  root.add(...objects)
  return root
}

describe('fitBounds', () => {
  it('measures a skinned mesh as it is drawn now, not as it was first measured', () => {
    const { mesh, bone } = skinned('body', 1)
    const root = sceneOf(mesh)
    expect(fitBounds(root).box.min.x).toBeCloseTo(-0.5)
    bone.position.set(10, 0, 0) // the pose moves
    root.updateMatrixWorld(true)
    const after = fitBounds(root).box
    expect(after.min.x).toBeCloseTo(9.5)
    expect(after.max.x).toBeCloseTo(10.5)
  })

  it('leaves out one skinned mesh far out of scale with the others, and names it', () => {
    const body = skinned('Zepp_Geo', 1).mesh
    const eyeL = skinned('Zepp_L_Eye_Geo', 0.1).mesh
    const eyeR = skinned('Zepp_R_Eye_Geo', 0.1).mesh
    const shell = skinned('Zepp_Shell', 100).mesh // centimetres beside metres
    const { box, skipped } = fitBounds(sceneOf(body, eyeL, eyeR, shell))
    expect(skipped).toEqual(['Zepp_Shell'])
    expect(box.getSize(new THREE.Vector3()).x).toBeLessThan(2)
  })

  it('fits everything when the meshes are of one scale', () => {
    const { box, skipped } = fitBounds(sceneOf(skinned('a', 1).mesh, skinned('b', 2).mesh, skinned('c', 0.5).mesh))
    expect(skipped).toEqual([])
    expect(box.getSize(new THREE.Vector3()).x).toBeCloseTo(2)
  })

  it('keeps a large static mesh such as a ground plane', () => {
    const ground = new THREE.Mesh(new THREE.BoxGeometry(500, 0.1, 500), new THREE.MeshBasicMaterial())
    ground.name = 'ground'
    const { box, skipped } = fitBounds(sceneOf(ground, skinned('hero', 1).mesh))
    expect(skipped).toEqual([])
    expect(box.getSize(new THREE.Vector3()).x).toBeCloseTo(500)
  })

  it('only counts a step down of more than the ratio', () => {
    const near = fitBounds(sceneOf(skinned('big', OUTLIER_RATIO * 0.9).mesh, skinned('small', 1).mesh))
    expect(near.skipped).toEqual([])
    const far = fitBounds(sceneOf(skinned('big', OUTLIER_RATIO * 1.5).mesh, skinned('small', 1).mesh))
    expect(far.skipped).toEqual(['big'])
  })

  it('never leaves out more than half of the meshes, so a lone large mesh is the model', () => {
    expect(fitBounds(sceneOf(skinned('only', 100).mesh)).skipped).toEqual([])
    expect(fitBounds(sceneOf(skinned('a', 100).mesh, skinned('b', 100).mesh, skinned('c', 1).mesh)).skipped).toEqual([])
  })

  it('is empty, without throwing, when there is nothing with a size', () => {
    const { box, skipped } = fitBounds(new THREE.Group())
    expect(box.isEmpty()).toBe(true)
    expect(skipped).toEqual([])
  })
})
