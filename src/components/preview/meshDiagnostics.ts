import * as THREE from 'three'

export const HUMAN_REF_HEIGHT = 1.8

function formatAxis(n: number): string {
  const abs = Math.abs(n)
  if (!Number.isFinite(abs)) return '0'
  if (abs >= 100) return abs.toFixed(0)
  if (abs >= 10) return abs.toFixed(1)
  if (abs >= 0.05) return abs.toFixed(2)
  return abs.toFixed(3)
}

/** Formats axis-aligned bounding box dimensions as `W x H x D units`, or `""` when empty. */
export function formatBoundsDimensions(box: THREE.Box3): string {
  if (box.isEmpty()) return ''
  const size = box.getSize(new THREE.Vector3())
  return `${formatAxis(size.x)} x ${formatAxis(size.y)} x ${formatAxis(size.z)} units`
}

/** Checks whether any descendant of `root` is a skinned mesh. */
export function hasSkinnedMesh(root: THREE.Object3D): boolean {
  let found = false
  root.traverse((obj) => {
    if (found) return
    if ((obj as { isSkinnedMesh?: boolean }).isSkinnedMesh === true) found = true
  })
  return found
}

/**
 * Builds a semi-transparent 1.80-unit human silhouette placed beside `box` and resting on `box.min.y`
 * so 3D technical artists can visually sanity-check model export scale (cm vs m).
 */
export function buildHumanScaleRef(box: THREE.Box3): THREE.Group {
  const group = new THREE.Group()
  group.name = 'gg-human-scale-ref'

  const mat = new THREE.MeshBasicMaterial({
    color: '#74c0fc',
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    wireframe: false,
  })

  const parts: { geom: THREE.BufferGeometry; y: number }[] = [
    // Legs / lower body (0.00 -> 0.88)
    { geom: new THREE.CylinderGeometry(0.14, 0.11, 0.88, 10), y: 0.44 },
    // Torso (0.88 -> 1.48)
    { geom: new THREE.CylinderGeometry(0.19, 0.14, 0.6, 10), y: 1.18 },
    // Shoulders bar
    { geom: new THREE.BoxGeometry(0.46, 0.1, 0.18), y: 1.44 },
    // Neck (1.48 -> 1.56)
    { geom: new THREE.CylinderGeometry(0.055, 0.065, 0.08, 8), y: 1.52 },
    // Head (1.56 -> 1.80, radius 0.12)
    { geom: new THREE.SphereGeometry(0.12, 12, 10), y: 1.68 },
  ]

  for (const part of parts) {
    const mesh = new THREE.Mesh(part.geom, mat)
    mesh.position.y = part.y
    mesh.castShadow = false
    mesh.receiveShadow = false
    group.add(mesh)
  }

  if (!box.isEmpty()) {
    const size = box.getSize(new THREE.Vector3())
    const center = box.getCenter(new THREE.Vector3())
    const margin = Math.max(0.35, size.x * 0.15)
    group.position.set(box.max.x + margin, box.min.y, center.z)
  }

  return group
}

export interface LiveMeshStats {
  meshes: number
  triangles: number
  vertices: number
  materials: number
  bones: number
  skinnedMeshes: number
}

const formatCompactCount = (n: number): string => {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(n)
}

/** Collects live triangle, vertex, sub-mesh, material, and bone counts from a loaded Three.js object. */
export function inspectMeshStats(root: THREE.Object3D): LiveMeshStats {
  let meshes = 0
  let triangles = 0
  let vertices = 0
  let skinnedMeshes = 0
  const materialSet = new Set<THREE.Material>()
  const boneSet = new Set<THREE.Object3D>()

  root.traverse((obj) => {
    if ((obj as { isBone?: boolean }).isBone === true) boneSet.add(obj)
    const mesh = obj as THREE.Mesh
    if (!mesh.isMesh) return

    meshes++
    if ((obj as { isSkinnedMesh?: boolean }).isSkinnedMesh === true) {
      skinnedMeshes++
      const skel = (obj as THREE.SkinnedMesh).skeleton
      if (skel?.bones) {
        for (const bone of skel.bones) boneSet.add(bone)
      }
    }

    const pos = mesh.geometry?.getAttribute('position')
    const vCount = pos ? pos.count : 0
    vertices += vCount
    const idx = mesh.geometry?.getIndex()
    triangles += Math.floor((idx ? idx.count : vCount) / 3)

    if (mesh.material) {
      if (Array.isArray(mesh.material)) {
        for (const m of mesh.material) materialSet.add(m)
      } else {
        materialSet.add(mesh.material)
      }
    }
  })

  return {
    meshes,
    triangles,
    vertices,
    materials: materialSet.size,
    bones: boneSet.size,
    skinnedMeshes,
  }
}

/** Formats `LiveMeshStats` into a compact single-line HUD readout. */
export function formatMeshStats(stats: LiveMeshStats): string {
  const parts = [
    `${formatCompactCount(stats.triangles)} tris`,
    `${formatCompactCount(stats.vertices)} verts`,
    `${stats.meshes} ${stats.meshes === 1 ? 'mesh' : 'meshes'}`,
    `${stats.materials} ${stats.materials === 1 ? 'mat' : 'mats'}`,
  ]
  if (stats.bones > 0) parts.push(`${stats.bones} ${stats.bones === 1 ? 'bone' : 'bones'}`)
  return parts.join(' · ')
}

/** Disposes geometries and materials owned by `buildHumanScaleRef`. */
export function disposeDiagnosticGroup(group: THREE.Object3D): void {
  const materials = new Set<THREE.Material>()
  group.traverse((obj) => {
    const mesh = obj as THREE.Mesh
    if (mesh.geometry) mesh.geometry.dispose()
    if (mesh.material) {
      if (Array.isArray(mesh.material)) mesh.material.forEach((m) => materials.add(m))
      else materials.add(mesh.material)
    }
  })
  for (const m of materials) m.dispose()
}
