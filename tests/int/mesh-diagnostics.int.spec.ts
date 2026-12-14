import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import {
  buildHumanScaleRef,
  disposeDiagnosticGroup,
  formatBoundsDimensions,
  formatMeshStats,
  hasSkinnedMesh,
  HUMAN_REF_HEIGHT,
  inspectMeshStats,
} from '@/components/preview/meshDiagnostics'

describe('meshDiagnostics', () => {
  it('formats bounding box dimensions and returns empty string for an empty box', () => {
    expect(formatBoundsDimensions(new THREE.Box3())).toBe('')

    const box = new THREE.Box3(new THREE.Vector3(-1, 0, -0.5), new THREE.Vector3(1, 2.5, 0.5))
    expect(formatBoundsDimensions(box)).toBe('2.00 x 2.50 x 1.00 units')
  })

  it('builds a 1.80-unit human scale silhouette beside and aligned with the model floor', () => {
    const box = new THREE.Box3(new THREE.Vector3(-1, -2, -1), new THREE.Vector3(1, 2, 1))
    const refGroup = buildHumanScaleRef(box)
    refGroup.updateMatrixWorld(true)

    const refBounds = new THREE.Box3().setFromObject(refGroup)
    expect(refBounds.min.y).toBeCloseTo(-2, 3)
    expect(refBounds.max.y - refBounds.min.y).toBeCloseTo(HUMAN_REF_HEIGHT, 2)
    expect(refBounds.min.x).toBeGreaterThan(box.max.x)

    disposeDiagnosticGroup(refGroup)
  })

  it('detects whether a Three.js hierarchy contains any SkinnedMesh', () => {
    const plain = new THREE.Group()
    plain.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1)))
    expect(hasSkinnedMesh(plain)).toBe(false)

    const rigged = new THREE.Group()
    const skinned = new THREE.SkinnedMesh(new THREE.BoxGeometry(1, 1, 1))
    rigged.add(skinned)
    expect(hasSkinnedMesh(rigged)).toBe(true)
  })

  it('counts live meshes, triangles, vertices, shared materials, and bones accurately', () => {
    const mat = new THREE.MeshStandardMaterial()
    const group = new THREE.Group()
    const boxA = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat)
    const boxB = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat)
    const bone = new THREE.Bone()
    group.add(boxA, boxB, bone)

    const stats = inspectMeshStats(group)
    expect(stats.meshes).toBe(2)
    expect(stats.triangles).toBe(24) // 12 triangles per BoxGeometry
    expect(stats.vertices).toBe(48) // 24 vertices per BoxGeometry
    expect(stats.materials).toBe(1) // deduplicated shared material
    expect(stats.bones).toBe(1)
    expect(formatMeshStats(stats)).toBe('24 tris · 48 verts · 2 meshes · 1 mat · 1 bone')
  })
})
