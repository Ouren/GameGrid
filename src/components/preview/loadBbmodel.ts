/**
 * Clean-room Three.js builder for Blockbench (`.bbmodel`) models.
 * Reconstructs nested `outliner` pivot groups, per-face and `box_uv` UV-mapped cuboids,
 * polygon mesh elements, and `NearestFilter` embedded/sibling textures.
 * Scales 16 Blockbench units to 1 meter. Guarantees abort-safe GPU resource cleanup.
 */
import * as THREE from 'three'

import {
  BB_CUBE_FACES,
  parseBbmodel,
  type BbCubeElement,
  type BbCubeFaceName,
  type BbElement,
  type BbMeshElement,
  type BbOutlinerNode,
  type BbTexture,
} from '@/engine/mesh/bbmodel'
import { hasGeometry } from '@/preview/fbxDisplay'
import { mapFbxUri } from '@/preview/uri'

import { disposeTexture, loadBitmapTexture } from './threeMedia'

const DEFAULT_COLOR = '#b8bcc4'
const DEG2RAD = Math.PI / 180
const BLOCK_SCALE = 1 / 16

function neutralMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: DEFAULT_COLOR,
    roughness: 0.7,
    metalness: 0,
    side: THREE.DoubleSide,
  })
}

function makeVoxelMaterial(tex: THREE.Texture): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map: tex,
    roughness: 0.85,
    metalness: 0,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
  })
}

async function decodeDataUriTexture(dataUri: string, signal: AbortSignal): Promise<THREE.Texture | null> {
  if (signal.aborted) return null
  const res = await fetch(dataUri, { signal })
  if (!res.ok) return null
  const blob = await res.blob()
  if (signal.aborted) return null
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(blob)
  } catch {
    return null
  }
  if (signal.aborted) {
    bmp.close()
    return null
  }
  const tex = new THREE.Texture(bmp)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.magFilter = THREE.NearestFilter
  tex.minFilter = THREE.NearestFilter
  tex.generateMipmaps = false
  tex.flipY = true
  tex.needsUpdate = true
  return tex
}

/** Standard Minecraft Box UV face rectangles in texture pixels for a cube of size `(dx, dy, dz)` at `(u, v)`. */
function boxUvRects(dx: number, dy: number, dz: number, u: number, v: number): Record<BbCubeFaceName, [number, number, number, number]> {
  const w = Math.floor(Math.abs(dx))
  const h = Math.floor(Math.abs(dy))
  const d = Math.floor(Math.abs(dz))
  return {
    up: [u + d + w, v + d, u + d, v],
    down: [u + d + w + w, v, u + d + w, v + d],
    west: [u, v + d, u + d, v + d + h],
    north: [u + d, v + d, u + d + w, v + d + h],
    east: [u + d + w, v + d, u + d + w + d, v + d + h],
    south: [u + d + w + d, v + d, u + d + w + d + w, v + d + h],
  }
}

interface FaceQuadDef {
  name: BbCubeFaceName
  corners: (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => [[number, number, number], [number, number, number], [number, number, number], [number, number, number]]
  normal: [number, number, number]
}

const CUBE_FACE_DEFS: readonly FaceQuadDef[] = [
  // Winding is CCW when viewed from outside the cube.
  { name: 'north', corners: (x0, y0, z0, x1, y1, _z1) => [[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]], normal: [0, 0, -1] },
  { name: 'south', corners: (x0, y0, _z0, x1, y1, z1) => [[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]], normal: [0, 0, 1] },
  { name: 'east', corners: (_x0, y0, z0, x1, y1, z1) => [[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]], normal: [1, 0, 0] },
  { name: 'west', corners: (x0, y0, z0, _x1, y1, z1) => [[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]], normal: [-1, 0, 0] },
  { name: 'up', corners: (x0, _y0, z0, x1, y1, z1) => [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]], normal: [0, 1, 0] },
  { name: 'down', corners: (x0, y0, z0, x1, _y1, z1) => [[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]], normal: [0, -1, 0] },
]

function rotateUvCorners(uvs: [[number, number], [number, number], [number, number], [number, number]], deg: number): [[number, number], [number, number], [number, number], [number, number]] {
  const steps = (((Math.round(deg / 90) % 4) + 4) % 4)
  if (steps === 0) return uvs
  const out = [...uvs] as [[number, number], [number, number], [number, number], [number, number]]
  for (let s = 0; s < steps; s++) {
    const last = out.pop()!
    out.unshift(last)
  }
  return out
}

function buildPivotObject(origin: [number, number, number], rotation: [number, number, number], parentOrigin: [number, number, number], name: string): THREE.Group {
  const g = new THREE.Group()
  g.name = name
  g.position.set(origin[0] - parentOrigin[0], origin[1] - parentOrigin[1], origin[2] - parentOrigin[2])
  g.rotation.order = 'ZYX'
  g.rotation.set(rotation[0] * DEG2RAD, rotation[1] * DEG2RAD, rotation[2] * DEG2RAD)
  return g
}

function buildCubeObject(
  cube: BbCubeElement,
  parentOrigin: [number, number, number],
  res: { width: number; height: number },
  textures: readonly BbTexture[],
  materials: readonly THREE.MeshStandardMaterial[],
  fallbackMat: THREE.MeshStandardMaterial,
): THREE.Object3D | null {
  if (!cube.visible) return null
  const x0 = Math.min(cube.from[0], cube.to[0]) - cube.inflate
  const y0 = Math.min(cube.from[1], cube.to[1]) - cube.inflate
  const z0 = Math.min(cube.from[2], cube.to[2]) - cube.inflate
  const x1 = Math.max(cube.from[0], cube.to[0]) + cube.inflate
  const y1 = Math.max(cube.from[1], cube.to[1]) + cube.inflate
  const z1 = Math.max(cube.from[2], cube.to[2]) + cube.inflate

  const dx = cube.to[0] - cube.from[0]
  const dy = cube.to[1] - cube.from[1]
  const dz = cube.to[2] - cube.from[2]
  const autoBoxUvs = cube.boxUv ? boxUvRects(dx, dy, dz, cube.uvOffset[0], cube.uvOffset[1]) : null

  const positions: number[] = []
  const normals: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  const matSlots: THREE.Material[] = []
  const slotByMat = new Map<THREE.Material, number>()
  const groups: { start: number; count: number; materialIndex: number }[] = []

  const slotFor = (mat: THREE.Material): number => {
    const existing = slotByMat.get(mat)
    if (existing !== undefined) return existing
    const idx = matSlots.length
    matSlots.push(mat)
    slotByMat.set(mat, idx)
    return idx
  }

  for (const def of CUBE_FACE_DEFS) {
    const face = cube.faces[def.name]
    const hasExplicitFaces = Object.keys(cube.faces).length > 0
    if (hasExplicitFaces && !face) continue

    const texIdx = face?.texture ?? (cube.boxUv && !hasExplicitFaces && materials.length > 0 ? 0 : null)
    const mat = texIdx !== null && materials[texIdx] ? materials[texIdx]! : fallbackMat
    const uvW = (texIdx !== null ? textures[texIdx]?.uvWidth : undefined) ?? res.width
    const uvH = (texIdx !== null ? textures[texIdx]?.uvHeight : undefined) ?? res.height

    const rawUv = autoBoxUvs ? autoBoxUvs[def.name] : face?.uv ?? [0, 0, uvW, uvH]
    const u0 = rawUv[0] / uvW
    const v0 = 1 - rawUv[1] / uvH
    const u1 = rawUv[2] / uvW
    const v1 = 1 - rawUv[3] / uvH

    // Corners order: top-left, top-right, bottom-right, bottom-left.
    const rawCorners = def.corners(
      x0 - cube.origin[0],
      y0 - cube.origin[1],
      z0 - cube.origin[2],
      x1 - cube.origin[0],
      y1 - cube.origin[1],
      z1 - cube.origin[2],
    )
    const faceUv = rotateUvCorners(
      [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1],
      ],
      face?.rotation ?? 0,
    )

    const baseVert = positions.length / 3
    for (let i = 0; i < 4; i++) {
      positions.push(rawCorners[i]![0], rawCorners[i]![1], rawCorners[i]![2])
      normals.push(def.normal[0], def.normal[1], def.normal[2])
      uvs.push(faceUv[i]![0], faceUv[i]![1])
    }
    const start = indices.length
    indices.push(baseVert, baseVert + 2, baseVert + 1, baseVert, baseVert + 3, baseVert + 2)
    groups.push({ start, count: 6, materialIndex: slotFor(mat) })
  }

  if (indices.length === 0) return null
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  for (const g of groups) geo.addGroup(g.start, g.count, g.materialIndex)

  const mesh = new THREE.Mesh(geo, matSlots.length === 1 ? matSlots[0]! : matSlots)
  mesh.name = cube.name
  mesh.position.set(cube.origin[0] - parentOrigin[0], cube.origin[1] - parentOrigin[1], cube.origin[2] - parentOrigin[2])
  mesh.rotation.order = 'ZYX'
  mesh.rotation.set(cube.rotation[0] * DEG2RAD, cube.rotation[1] * DEG2RAD, cube.rotation[2] * DEG2RAD)
  return mesh
}

function buildMeshObject(
  el: BbMeshElement,
  parentOrigin: [number, number, number],
  res: { width: number; height: number },
  textures: readonly BbTexture[],
  materials: readonly THREE.MeshStandardMaterial[],
  fallbackMat: THREE.MeshStandardMaterial,
): THREE.Object3D | null {
  if (!el.visible || el.faces.length === 0) return null
  const positions: number[] = []
  const uvs: number[] = []
  const matSlots: THREE.Material[] = []
  const slotByMat = new Map<THREE.Material, number>()
  const groups: { start: number; count: number; materialIndex: number }[] = []

  const slotFor = (mat: THREE.Material): number => {
    const existing = slotByMat.get(mat)
    if (existing !== undefined) return existing
    const idx = matSlots.length
    matSlots.push(mat)
    slotByMat.set(mat, idx)
    return idx
  }

  for (const face of el.faces) {
    const verts = face.vertices.map((id) => el.vertices[id]).filter((v): v is [number, number, number] => Boolean(v))
    if (verts.length < 3) continue
    const texIdx = face.texture
    const mat = texIdx !== null && materials[texIdx] ? materials[texIdx]! : fallbackMat
    const uvW = (texIdx !== null ? textures[texIdx]?.uvWidth : undefined) ?? res.width
    const uvH = (texIdx !== null ? textures[texIdx]?.uvHeight : undefined) ?? res.height

    const start = positions.length / 3
    for (let i = 1; i < verts.length - 1; i++) {
      const triIds = [face.vertices[0]!, face.vertices[i]!, face.vertices[i + 1]!]
      for (const vid of triIds) {
        const v = el.vertices[vid]!
        positions.push(v[0], v[1], v[2])
        const uv = face.uv[vid]
        uvs.push(uv ? uv[0] / uvW : 0, uv ? 1 - uv[1] / uvH : 0)
      }
    }
    const count = positions.length / 3 - start
    if (count > 0) groups.push({ start, count, materialIndex: slotFor(mat) })
  }

  if (positions.length === 0) return null
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.computeVertexNormals()
  for (const g of groups) geo.addGroup(g.start, g.count, g.materialIndex)

  const mesh = new THREE.Mesh(geo, matSlots.length === 1 ? matSlots[0]! : matSlots)
  mesh.name = el.name
  mesh.position.set(el.origin[0] - parentOrigin[0], el.origin[1] - parentOrigin[1], el.origin[2] - parentOrigin[2])
  mesh.rotation.order = 'ZYX'
  mesh.rotation.set(el.rotation[0] * DEG2RAD, el.rotation[1] * DEG2RAD, el.rotation[2] * DEG2RAD)
  return mesh
}

function buildElement(
  el: BbElement,
  parentOrigin: [number, number, number],
  res: { width: number; height: number },
  textures: readonly BbTexture[],
  materials: readonly THREE.MeshStandardMaterial[],
  fallbackMat: THREE.MeshStandardMaterial,
): THREE.Object3D | null {
  return el.kind === 'cube'
    ? buildCubeObject(el, parentOrigin, res, textures, materials, fallbackMat)
    : buildMeshObject(el, parentOrigin, res, textures, materials, fallbackMat)
}

/** Loads a clean-room parsed `.bbmodel` into a Y-up `THREE.Group` (16 Blockbench units = 1m). */
export async function loadBbmodel(
  data: ArrayBuffer,
  resolveBase: string,
  mainUrl: string,
  signal: AbortSignal,
): Promise<THREE.Object3D> {
  const parsed = parseBbmodel(new Uint8Array(data))
  const loadedTextures: THREE.Texture[] = []
  const materials: THREE.MeshStandardMaterial[] = []
  let fallbackMat: THREE.MeshStandardMaterial | null = null
  let root: THREE.Group | null = null

  try {
    for (const texDef of parsed.textures) {
      let tex: THREE.Texture | null = null
      if (texDef.dataUri) {
        tex = await decodeDataUriTexture(texDef.dataUri, signal).catch(() => null)
      } else if (texDef.relativePath && resolveBase) {
        const mapped = mapFbxUri(texDef.relativePath, resolveBase, mainUrl)
        if (mapped) {
          tex = await loadBitmapTexture(mapped, { srgb: true, nearest: true, flipY: true, signal }).catch(() => null)
        }
      }
      if (signal.aborted) {
        if (tex) disposeTexture(tex)
        throw new Error('aborted')
      }
      if (tex) {
        loadedTextures.push(tex)
        materials.push(makeVoxelMaterial(tex))
      } else {
        materials.push(neutralMaterial())
      }
    }

    fallbackMat = neutralMaterial()
    root = new THREE.Group()
    root.name = parsed.scan.name ?? 'bbmodel'
    root.scale.setScalar(BLOCK_SCALE)

    const elByUuid = new Map<string, BbElement>()
    for (const el of parsed.elements) elByUuid.set(el.uuid, el)
    const placed = new Set<string>()

    const markHidden = (nodes: readonly BbOutlinerNode[]) => {
      for (const n of nodes) {
        if (n.kind === 'element') placed.add(n.uuid)
        else markHidden(n.children)
      }
    }

    const addNodes = (nodes: readonly BbOutlinerNode[], parent: THREE.Object3D, parentOrigin: [number, number, number]) => {
      for (const node of nodes) {
        if (node.kind === 'element') {
          const el = elByUuid.get(node.uuid)
          if (!el || placed.has(el.uuid)) continue
          placed.add(el.uuid)
          const obj = buildElement(el, parentOrigin, parsed.scan.resolution, parsed.textures, materials, fallbackMat!)
          if (obj) parent.add(obj)
        } else {
          if (!node.visible) {
            markHidden(node.children)
            continue
          }
          const grp = buildPivotObject(node.origin, node.rotation, parentOrigin, node.name)
          addNodes(node.children, grp, node.origin)
          parent.add(grp)
        }
      }
    }

    addNodes(parsed.outliner, root, [0, 0, 0])
    for (const el of parsed.elements) {
      if (placed.has(el.uuid)) continue
      const obj = buildElement(el, [0, 0, 0], parsed.scan.resolution, parsed.textures, materials, fallbackMat)
      if (obj) root.add(obj)
    }

    if (!hasGeometry(root)) {
      throw new Error('empty model')
    }

    // Dispose any materials/ImageBitmap textures that were never attached to a visible mesh.
    const usedMats = new Set<THREE.Material>()
    const usedTex = new Set<THREE.Texture>()
    root.traverse((o) => {
      const mesh = o as THREE.Mesh
      const list = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
      for (const m of list) {
        usedMats.add(m)
        const std = m as THREE.MeshStandardMaterial
        if (std.map) usedTex.add(std.map)
      }
    })
    for (const m of materials) {
      if (!usedMats.has(m)) m.dispose()
    }
    if (!usedMats.has(fallbackMat)) fallbackMat.dispose()
    for (const t of loadedTextures) {
      if (!usedTex.has(t)) disposeTexture(t)
    }
    return root
  } catch (err) {
    root?.traverse((o) => {
      const mesh = o as THREE.Mesh
      mesh.geometry?.dispose()
    })
    for (const m of materials) m.dispose()
    fallbackMat?.dispose()
    for (const t of loadedTextures) disposeTexture(t)
    throw err
  }
}

export { BB_CUBE_FACES }
