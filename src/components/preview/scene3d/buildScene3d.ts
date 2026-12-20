/**
 * Builds an assembled Three.js 3D scene from a resolved `Scene3dSource`.
 * Handles Godot/Unity transforms (`Transform3D` and `YXZ` Euler / `Quaternion`), primitive meshes,
 * instanced `.glb`/`.gltf`/`.fbx`/`.obj`/`.stl`/`.ply`/`.dae` models, PBR materials, and
 * 3D lights, then stages the scene once at the origin. Disposes all owned GPU resources on cleanup.
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js'

import type { SceneLight, SceneNodeTransform, ScenePrimitiveMesh } from '@/engine/scene3d'
import { hasGeometry, wrapFbxForDisplay } from '@/preview/fbxDisplay'
import { captureObjectUrls, normalizeFbxPathStrings, revokeObjectUrls } from '@/preview/fbxPaths'
import type { Scene3dSource, SceneModelAsset } from '@/preview/types'
import { mapDaeUri, mapFbxUri, mapGltfUri } from '@/preview/uri'

import { fitBounds } from '../animationFit'
import { addLegacyTextureHandler } from '../legacyTextureLoader'
import { loadObj, loadPly, loadStl, trackLoading } from '../loadSimpleModels'
import { attachMeshoptIfNeeded } from '../meshoptGuard'
import { buildPbrMaterial } from './buildMaterial'

export interface BuiltScene3d {
  scene: THREE.Group
  content: THREE.Group
  nodeObjects: THREE.Object3D[]
  radius: number
  empty: boolean
  sceneLights: THREE.Light[]
  colliderCount: number
  setSceneLightsEnabled: (on: boolean) => void
  setCollidersVisible: (on: boolean) => void
  setNodeVisible: (index: number, visible: boolean) => void
  setWireframe: (on: boolean) => void
  dispose: () => void
}

/** Applies a 3D node transform (`Transform3D` 3x4 row-major matrix, or TRS/Quaternion) to a Three.js object. */
export function applySceneNodeTransform(obj: THREE.Object3D, transform?: SceneNodeTransform): void {
  if (!transform) return
  if (transform.matrix && transform.matrix.length >= 12) {
    const m = transform.matrix
    const mat4 = new THREE.Matrix4().set(
      m[0]!, m[1]!, m[2]!, m[9]!,
      m[3]!, m[4]!, m[5]!, m[10]!,
      m[6]!, m[7]!, m[8]!, m[11]!,
      0, 0, 0, 1,
    )
    mat4.decompose(obj.position, obj.quaternion, obj.scale)
    return
  }
  if (transform.position) obj.position.set(transform.position[0], transform.position[1], transform.position[2])
  if (transform.quaternion) {
    obj.quaternion.set(transform.quaternion[0], transform.quaternion[1], transform.quaternion[2], transform.quaternion[3])
  } else if (transform.rotation) {
    // Godot 3D Euler default order is YXZ.
    obj.rotation.set(transform.rotation[0], transform.rotation[1], transform.rotation[2], 'YXZ')
  }
  if (transform.scale) obj.scale.set(transform.scale[0], transform.scale[1], transform.scale[2])
}

/** Builds a Three.js BufferGeometry for a primitive mesh resource. */
export function makePrimitiveGeometry(prim: ScenePrimitiveMesh): THREE.BufferGeometry {
  let g: THREE.BufferGeometry
  switch (prim.kind) {
    case 'box':
      g = new THREE.BoxGeometry(prim.size[0], prim.size[1], prim.size[2])
      break
    case 'sphere':
      g = new THREE.SphereGeometry(prim.radius, 32, 24)
      if (Math.abs(prim.height - prim.radius * 2) > 1e-3 && prim.radius > 0) {
        g.scale(1, prim.height / (prim.radius * 2), 1)
      }
      break
    case 'plane':
      g = new THREE.PlaneGeometry(prim.size[0], prim.size[1])
      g.rotateX(-Math.PI / 2)
      break
    case 'quad':
      g = new THREE.PlaneGeometry(prim.size[0], prim.size[1])
      break
    case 'cylinder':
      g = new THREE.CylinderGeometry(prim.topRadius, prim.bottomRadius, prim.height, 32, 1)
      break
    case 'capsule': {
      const bodyLen = Math.max(0.001, prim.height - 2 * prim.radius)
      g = new THREE.CapsuleGeometry(prim.radius, bodyLen, 8, 24)
      break
    }
    case 'torus': {
      const outer = Math.max(prim.innerRadius + 0.001, prim.outerRadius)
      const major = (outer + prim.innerRadius) / 2
      const tube = Math.max(0.001, (outer - prim.innerRadius) / 2)
      g = new THREE.TorusGeometry(major, tube, 20, 40)
      g.rotateX(Math.PI / 2)
      break
    }
    case 'prism': {
      const [sx, sy, sz] = prim.size
      const shape = new THREE.Shape()
      shape.moveTo(-sx / 2, -sy / 2)
      shape.lineTo(sx / 2, -sy / 2)
      shape.lineTo(0, sy / 2)
      shape.closePath()
      g = new THREE.ExtrudeGeometry(shape, { depth: sz, bevelEnabled: false })
      g.translate(0, 0, -sz / 2)
      g.computeVertexNormals()
      break
    }
    case 'polygon': {
      const shape = new THREE.Shape()
      prim.points.forEach(([x, y], idx) => {
        if (idx === 0) shape.moveTo(x, y)
        else shape.lineTo(x, y)
      })
      shape.closePath()
      g = new THREE.ExtrudeGeometry(shape, { depth: prim.depth, bevelEnabled: false })
      g.translate(0, 0, -prim.depth / 2)
      g.computeVertexNormals()
      break
    }
  }
  const uv = g.getAttribute('uv')
  if (uv && !g.getAttribute('uv1')) g.setAttribute('uv1', uv)
  try {
    g.computeTangents()
  } catch {
    // Geometry without tangent basis falls back cleanly.
  }
  return g
}

function makeThreeLight(def: SceneLight, forwardZ: 1 | -1 = -1): THREE.Light {
  const color = new THREE.Color().setRGB(def.color[0], def.color[1], def.color[2], THREE.SRGBColorSpace)
  let light: THREE.Light
  if (def.kind === 'directional') {
    const dir = new THREE.DirectionalLight(color, def.energy)
    dir.target.position.set(0, 0, forwardZ)
    dir.add(dir.target)
    light = dir
  } else if (def.kind === 'spot') {
    const angleRad = Math.min(Math.PI / 2 - 0.01, Math.max(0.01, ((def.spotAngle ?? 45) * Math.PI) / 180))
    const spot = new THREE.SpotLight(color, def.energy, def.range ?? 5, angleRad, 0.25, 1)
    spot.target.position.set(0, 0, forwardZ)
    spot.add(spot.target)
    light = spot
  } else {
    light = new THREE.PointLight(color, def.energy, def.range ?? 5, 1)
  }
  if (def.shadow) light.castShadow = true
  light.visible = false // Studio lighting is on by default; user toggle reveals scene lights.
  return light
}

async function loadAssetTemplate(asset: SceneModelAsset, signal: AbortSignal): Promise<THREE.Object3D> {
  const res = await fetch(asset.url, { signal })
  if (!res.ok) throw new Error(`model failed to load: ${res.status}`)
  const data = await res.arrayBuffer()
  const manager = new THREE.LoadingManager()
  const mapUri = asset.kind === 'mesh' ? mapGltfUri : asset.kind === 'dae' ? mapDaeUri : mapFbxUri
  manager.setURLModifier((url) => mapUri(url, asset.resolveBase, asset.url) ?? 'data:,')
  addLegacyTextureHandler(manager)

  if (asset.kind === 'dae') {
    const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js')
    const loadingDone = trackLoading(manager)
    const collada = new ColladaLoader(manager).parse(new TextDecoder().decode(data), '')
    if (!collada) throw new Error('not a readable COLLADA file')
    await loadingDone(signal)
    return collada.scene
  }
  if (asset.kind === 'fbx') {
    const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js')
    const loadingDone = trackLoading(manager)
    normalizeFbxPathStrings(data)
    const { result: model, urls } = captureObjectUrls(() => new FBXLoader(manager).parse(data, ''))
    model.userData.objectUrls = urls
    await loadingDone(signal)
    return wrapFbxForDisplay(model, asset.unitScaleCm, asset.upAxis)
  }
  if (asset.kind === 'obj') return loadObj(data, asset.resolveBase, asset.url, manager, signal)
  if (asset.kind === 'stl') return loadStl(data)
  if (asset.kind === 'ply') return loadPly(data)

  const loader = new GLTFLoader(manager)
  await attachMeshoptIfNeeded(loader, data)
  const gltf = await new Promise<{ scene: THREE.Object3D }>((resolve, reject) => loader.parse(data, '', resolve, reject))
  return gltf.scene
}

function disposeObjectTree(root: THREE.Object3D): void {
  root.traverse((o) => {
    if (Array.isArray(o.userData.objectUrls)) revokeObjectUrls(o.userData.objectUrls as string[])
    const mesh = o as THREE.Mesh
    mesh.geometry?.dispose()
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
    for (const m of mats) {
      for (const v of Object.values(m)) {
        if (v instanceof THREE.Texture) {
          if (v.image && typeof (v.image as ImageBitmap).close === 'function') (v.image as ImageBitmap).close()
          v.dispose()
        }
      }
      m.dispose()
    }
  })
}

function normalizeSubNodeName(name: string): string {
  return name.trim().toLowerCase().replace(/[:.\s]+/g, '_')
}

const isOverridePlaceholder = (o: THREE.Object3D): boolean => o.userData?.ggSubNodeOverride === true

export function findSubMeshTargets(root: THREE.Object3D, subNodePath: string): THREE.Object3D[] {
  const segs = subNodePath.split('/').filter(Boolean)
  if (segs.length === 0) return [root]

  // Try exact/normalized segment walk from root first.
  let current: THREE.Object3D[] = [root]
  for (const seg of segs) {
    const segNorm = normalizeSubNodeName(seg)
    const next: THREE.Object3D[] = []
    for (const parent of current) {
      const candidates = parent.children.filter((c) => !isOverridePlaceholder(c))
      const exact = candidates.filter((c) => c.name === seg)
      if (exact.length > 0) next.push(...exact)
      else next.push(...candidates.filter((c) => c.name && normalizeSubNodeName(c.name) === segNorm))
    }
    if (next.length === 0) {
      current = []
      break
    }
    current = next
  }
  if (current.length > 0) return current

  // Fallback by leaf name across subtree (GLTFLoader omits wrapper nodes such as Skeleton3D).
  const leaf = segs[segs.length - 1]!
  const leafNorm = normalizeSubNodeName(leaf)
  const exactMatches: THREE.Object3D[] = []
  const normMatches: THREE.Object3D[] = []
  root.traverse((o) => {
    if (o === root || !o.name || isOverridePlaceholder(o)) return
    if (o.name === leaf) exactMatches.push(o)
    else if (normalizeSubNodeName(o.name) === leafNorm) normMatches.push(o)
  })
  return exactMatches.length > 0 ? exactMatches : normMatches
}

/**
 * Applies `material_override` or `surface_material_override/<N>` from a Godot inherited-scene
 * child node onto matching meshes inside a cloned Three.js model subtree.
 */
export function applySubMeshOverrides(
  root: THREE.Object3D,
  subNodePath: string,
  overrideMat: THREE.Material | undefined,
  surfaceMats: Record<number, THREE.Material> | undefined,
): number {
  if (!overrideMat && (!surfaceMats || Object.keys(surfaceMats).length === 0)) return 0
  const targets = findSubMeshTargets(root, subNodePath)
  let updated = 0

  for (const target of targets) {
    if (overrideMat) {
      target.traverse((o) => {
        const m = o as THREE.Mesh
        if (m.isMesh) {
          m.material = overrideMat
          updated++
        }
      })
      continue
    }
    if (!surfaceMats) continue
    const targetMesh = target as THREE.Mesh
    if (targetMesh.isMesh) {
      if (Array.isArray(targetMesh.material)) {
        const nextMats = [...targetMesh.material]
        let touched = false
        for (const [idxStr, mat] of Object.entries(surfaceMats)) {
          const idx = Number(idxStr)
          if (idx >= 0 && idx < nextMats.length) {
            nextMats[idx] = mat
            touched = true
          }
        }
        if (touched) {
          targetMesh.material = nextMats
          updated++
        }
      } else if (surfaceMats[0]) {
        targetMesh.material = surfaceMats[0]
        updated++
      }
    } else {
      // GLTFLoader represents multi-primitive Godot meshes as a Group with one child Mesh per surface.
      let meshes = target.children.filter((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh)
      if (meshes.length === 0) {
        const all: THREE.Mesh[] = []
        target.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) all.push(o as THREE.Mesh)
        })
        meshes = all
      }
      for (const [idxStr, mat] of Object.entries(surfaceMats)) {
        const idx = Number(idxStr)
        if (idx >= 0 && idx < meshes.length) {
          meshes[idx]!.material = mat
          updated++
        }
      }
    }
  }
  return updated
}

async function loadSpriteTexture(url: string, signal: AbortSignal): Promise<THREE.Texture | null> {
  try {
    const res = await fetch(url, { signal })
    if (!res.ok) return null
    const blob = await res.blob()
    const bmp = await createImageBitmap(blob)
    if (signal.aborted) {
      bmp.close()
      return null
    }
    const tex = new THREE.Texture(bmp)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.needsUpdate = true
    return tex
  } catch {
    return null
  }
}

function makeLabel3dTexture(text: string, fontSize: number, modulate?: [number, number, number, number]): { tex: THREE.Texture | null; aspect: number } {
  const safeText = text || 'Label3D'
  const approxAspect = Math.max(1, safeText.length * 0.62)
  if (typeof document === 'undefined') return { tex: null, aspect: approxAspect }
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return { tex: null, aspect: approxAspect }
  const pxSize = Math.min(96, Math.max(16, fontSize))
  ctx.font = `600 ${pxSize}px sans-serif`
  const measured = ctx.measureText(safeText)
  const w = Math.min(2048, Math.max(32, Math.ceil(measured.width + pxSize * 0.6)))
  const h = Math.min(512, Math.max(24, Math.ceil(pxSize * 1.45)))
  canvas.width = w
  canvas.height = h
  ctx.font = `600 ${pxSize}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  const [r, g, b, a] = modulate ?? [1, 1, 1, 1]
  ctx.fillStyle = `rgba(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)}, ${a})`
  ctx.fillText(safeText, w / 2, h / 2)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.needsUpdate = true
  return { tex, aspect: w / h }
}

export async function buildScene3d(source: Scene3dSource, signal: AbortSignal): Promise<BuiltScene3d> {
  const ownedGeometries: THREE.BufferGeometry[] = []
  const ownedMaterials: THREE.Material[] = []
  const ownedTextures: THREE.Texture[] = []
  const ownedInstancedMeshes: THREE.InstancedMesh[] = []
  const ownedSkeletons: THREE.Skeleton[] = []
  const loadedTemplates: THREE.Object3D[] = []

  const disposePartial = () => {
    for (const im of ownedInstancedMeshes) im.dispose()
    for (const sk of ownedSkeletons) {
      try {
        sk.dispose()
      } catch {
        // Skeleton may already be disposed.
      }
    }
    for (const g of ownedGeometries) g.dispose()
    for (const m of ownedMaterials) m.dispose()
    for (const t of ownedTextures) {
      if (t.image && typeof (t.image as ImageBitmap).close === 'function') (t.image as ImageBitmap).close()
      t.dispose()
    }
    for (const tpl of loadedTemplates) disposeObjectTree(tpl)
  }

  try {
    // Track which material keys target glTF (.glb/.gltf, flipY=false) vs Three.js primitives / non-glTF (flipY=true).
    const primKeys = new Set<string>()
    const gltfKeys = new Set<string>()
    const collectKeys = (n: Scene3dSource['nodes'][number], set: Set<string>) => {
      if (n.materialKey) set.add(n.materialKey)
      if (n.surfaceMaterialKeys) {
        for (const k of Object.values(n.surfaceMaterialKeys)) set.add(k)
      }
    }
    for (let i = 0; i < source.nodes.length; i++) {
      const n = source.nodes[i]!
      if (!n.materialKey && !n.surfaceMaterialKeys) continue
      if (n.subNodePath) {
        // Walk ancestors to see if this overrides a glTF (.glb/.gltf) model subtree.
        let isGltf = false
        let cur = n.parent
        const seen = new Set<number>()
        while (cur >= 0 && cur < source.nodes.length && !seen.has(cur)) {
          seen.add(cur)
          const anc = source.nodes[cur]!
          if (anc.model) {
            isGltf = anc.model.kind === 'mesh'
            break
          }
          cur = anc.parent
        }
        collectKeys(n, isGltf ? gltfKeys : primKeys)
      } else if (n.model?.kind === 'mesh') {
        collectKeys(n, gltfKeys)
      } else {
        collectKeys(n, primKeys)
      }
    }

    // 1. Build unique resolved PBR materials upfront (separate flipY=false variant for glTF UVs).
    const matMap = new Map<string, THREE.Material>()
    const gltfMatMap = new Map<string, THREE.Material>()
    const matEntries = Object.entries(source.materials)
    const buildTasks: Promise<void>[] = []
    for (const [key, resolved] of matEntries) {
      const needFlip = primKeys.has(key) || !gltfKeys.has(key)
      const needGltf = gltfKeys.has(key)
      if (needFlip) {
        buildTasks.push(
          buildPbrMaterial(resolved.material, resolved.textures, signal, { flipY: true }).then((res) => {
            matMap.set(key, res.material)
            ownedMaterials.push(res.material)
            ownedTextures.push(...res.ownedTextures)
          }),
        )
      }
      if (needGltf) {
        buildTasks.push(
          buildPbrMaterial(resolved.material, resolved.textures, signal, { flipY: false }).then((res) => {
            gltfMatMap.set(key, res.material)
            ownedMaterials.push(res.material)
            ownedTextures.push(...res.ownedTextures)
          }),
        )
      }
    }
    await Promise.all(buildTasks)

    const resolveBuiltMat = (key: string, preferGltf: boolean): THREE.Material | undefined =>
      (preferGltf ? gltfMatMap.get(key) : undefined) ?? matMap.get(key) ?? gltfMatMap.get(key)

    const resolveSurfaceBuiltMats = (keys: Record<number, string> | undefined, preferGltf: boolean): Record<number, THREE.Material> | undefined => {
      if (!keys) return undefined
      const out: Record<number, THREE.Material> = {}
      for (const [idxStr, k] of Object.entries(keys)) {
        const mat = resolveBuiltMat(k, preferGltf)
        if (mat) out[Number(idxStr)] = mat
      }
      return Object.keys(out).length > 0 ? out : undefined
    }

    const defaultMat = new THREE.MeshStandardMaterial({ color: '#b8bcc4', roughness: 0.65, metalness: 0.05 })
    const colliderMat = new THREE.MeshBasicMaterial({ color: '#38bdf8', wireframe: true, transparent: true, opacity: 0.65 })
    ownedMaterials.push(defaultMat, colliderMat)

    // Preload unique Sprite3D texture URLs once.
    const uniqueSpriteUrls = new Set<string>()
    for (const n of source.nodes) {
      if (n.sprite3d?.textureUrl) uniqueSpriteUrls.add(n.sprite3d.textureUrl)
    }
    const spriteTexMap = new Map<string, THREE.Texture>()
    await Promise.all(
      [...uniqueSpriteUrls].map(async (url) => {
        if (signal.aborted) return
        const tex = await loadSpriteTexture(url, signal)
        if (tex) {
          ownedTextures.push(tex)
          spriteTexMap.set(url, tex)
        }
      }),
    )

    // 2. Load each unique external 3D asset once and share templates across clones.
    const uniqueAssets = new Map<string, SceneModelAsset>()
    for (const n of source.nodes) {
      if (n.model) {
        const key = `${n.model.kind}:${n.model.url}`
        if (!uniqueAssets.has(key)) uniqueAssets.set(key, n.model)
      }
    }
    const templates = new Map<string, THREE.Object3D | null>()
    await Promise.all(
      [...uniqueAssets.entries()].map(async ([key, asset]) => {
        if (signal.aborted) return
        try {
          const tpl = await loadAssetTemplate(asset, signal)
          loadedTemplates.push(tpl)
          templates.set(key, tpl)
        } catch {
          templates.set(key, null)
        }
      }),
    )

    if (signal.aborted) throw new Error('aborted')

    // 3. Assemble hierarchy.
    const content = new THREE.Group()
    const objects: THREE.Object3D[] = []
    const nodeModels = new Map<number, THREE.Object3D>()
    const sceneLights: THREE.Light[] = []
    const colliderObjects: THREE.Object3D[] = []
    const hasNonColliderContent = source.nodes.some((n) => !n.collider && Boolean(n.primitive || n.model || n.sprite3d || n.label3d))

    for (let i = 0; i < source.nodes.length; i++) {
      const node = source.nodes[i]!
      const isSubOverrideOnly = Boolean(node.subNodePath && !node.primitive && !node.model && !node.light && !node.sprite3d && !node.label3d)
      const group = new THREE.Group()
      group.name = node.name
      if (isSubOverrideOnly) group.userData.ggSubNodeOverride = true
      if (node.visible === false) group.visible = false
      applySceneNodeTransform(group, node.transform)

      const preferGltf = node.model?.kind === 'mesh'
      const overrideMat = node.materialKey ? resolveBuiltMat(node.materialKey, preferGltf) : undefined

      if (node.sprite3d) {
        const sp = node.sprite3d
        const baseTex = sp.textureUrl ? spriteTexMap.get(sp.textureUrl) : undefined
        let wPx = 64
        let hPx = 64
        let mat: THREE.MeshBasicMaterial
        if (baseTex) {
          const img = baseTex.image as { width?: number; height?: number }
          const imgW = img?.width || 64
          const imgH = img?.height || 64
          const tex = baseTex.clone()
          tex.needsUpdate = true
          ownedTextures.push(tex)
          if (sp.region && sp.region.w > 0 && sp.region.h > 0) {
            wPx = sp.region.w
            hPx = sp.region.h
            tex.repeat.set(sp.region.w / imgW, sp.region.h / imgH)
            tex.offset.set(sp.region.x / imgW, 1 - (sp.region.y + sp.region.h) / imgH)
          } else {
            const hf = sp.hframes && sp.hframes > 1 ? sp.hframes : 1
            const vf = sp.vframes && sp.vframes > 1 ? sp.vframes : 1
            wPx = imgW / hf
            hPx = imgH / vf
            if (hf > 1 || vf > 1) {
              const fr = Math.max(0, Math.min(hf * vf - 1, sp.frame ?? 0))
              const col = fr % hf
              const row = Math.floor(fr / hf)
              tex.repeat.set(1 / hf, 1 / vf)
              tex.offset.set(col / hf, 1 - (row + 1) / vf)
            }
          }
          const [r, g, b, a] = sp.modulate ?? [1, 1, 1, 1]
          mat = new THREE.MeshBasicMaterial({
            map: tex,
            color: new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace),
            transparent: true,
            opacity: a,
            alphaTest: 0.02,
            side: THREE.DoubleSide,
          })
        } else {
          const [r, g, b, a] = sp.modulate ?? [0.6, 0.72, 0.88, 0.85]
          mat = new THREE.MeshBasicMaterial({
            color: new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace),
            transparent: true,
            opacity: a,
            side: THREE.DoubleSide,
          })
        }
        ownedMaterials.push(mat)
        const geo = new THREE.PlaneGeometry(Math.max(0.01, wPx * sp.pixelSize), Math.max(0.01, hPx * sp.pixelSize))
        ownedGeometries.push(geo)
        const mesh = new THREE.Mesh(geo, mat)
        if (sp.flipH) mesh.scale.x = -1
        if (sp.flipV) mesh.scale.y = -1
        const ox = (sp.offset?.[0] ?? 0) * sp.pixelSize
        const oy = (sp.offset?.[1] ?? 0) * sp.pixelSize
        mesh.position.set(ox + (sp.centered ? 0 : (wPx * sp.pixelSize) / 2), oy + (sp.centered ? 0 : (hPx * sp.pixelSize) / 2), 0)
        group.add(mesh)
      } else if (node.label3d) {
        const lbl = node.label3d
        const { tex, aspect } = makeLabel3dTexture(lbl.text, lbl.fontSize, lbl.modulate)
        if (tex) ownedTextures.push(tex)
        const h = Math.max(0.05, lbl.fontSize * 1.45 * lbl.pixelSize)
        const w = Math.max(0.05, h * aspect)
        const geo = new THREE.PlaneGeometry(w, h)
        ownedGeometries.push(geo)
        const mat = tex
          ? new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide, depthWrite: false })
          : new THREE.MeshBasicMaterial({ color: '#e2e8f0', transparent: true, opacity: 0.75, side: THREE.DoubleSide })
        ownedMaterials.push(mat)
        group.add(new THREE.Mesh(geo, mat))
      } else if (node.primitive) {
        const geo = makePrimitiveGeometry(node.primitive)
        ownedGeometries.push(geo)
        const mat = node.collider ? colliderMat : (overrideMat ?? defaultMat)
        if (node.instances && node.instances.length > 0) {
          // GPU instancing: collapse N identical primitive meshes (MultiMesh / GridMap) into 1 draw call.
          const instMesh = new THREE.InstancedMesh(geo, mat, node.instances.length)
          instMesh.castShadow = !node.collider
          instMesh.receiveShadow = !node.collider
          const dummy = new THREE.Object3D()
          for (let k = 0; k < node.instances.length; k++) {
            dummy.position.set(0, 0, 0)
            dummy.quaternion.identity()
            dummy.scale.set(1, 1, 1)
            applySceneNodeTransform(dummy, node.instances[k])
            dummy.updateMatrix()
            instMesh.setMatrixAt(k, dummy.matrix)
          }
          instMesh.instanceMatrix.needsUpdate = true
          instMesh.computeBoundingBox()
          instMesh.computeBoundingSphere()
          ownedInstancedMeshes.push(instMesh)
          if (node.collider) colliderObjects.push(instMesh)
          group.add(instMesh)
        } else {
          const mesh = new THREE.Mesh(geo, mat)
          mesh.castShadow = !node.collider
          mesh.receiveShadow = !node.collider
          if (node.collider) colliderObjects.push(mesh)
          group.add(mesh)
        }
      } else if (node.model) {
        const tpl = templates.get(`${node.model.kind}:${node.model.url}`)
        if (tpl) {
          const attachClone = (tr?: SceneNodeTransform) => {
            const tplSkeletons = new Set<THREE.Skeleton>()
            tpl.traverse((o) => {
              if ((o as THREE.SkinnedMesh).isSkinnedMesh && (o as THREE.SkinnedMesh).skeleton) {
                tplSkeletons.add((o as THREE.SkinnedMesh).skeleton)
              }
            })
            const clone = SkeletonUtils.clone(tpl)
            clone.traverse((o) => {
              const sk = (o as THREE.SkinnedMesh).isSkinnedMesh ? (o as THREE.SkinnedMesh).skeleton : undefined
              if (sk && !tplSkeletons.has(sk) && !ownedSkeletons.includes(sk)) ownedSkeletons.push(sk)
            })
            if (!tr) nodeModels.set(i, clone)
            else applySceneNodeTransform(clone, tr)
            const surfaceMats = resolveSurfaceBuiltMats(node.surfaceMaterialKeys, preferGltf)
            clone.traverse((o) => {
              const m = o as THREE.Mesh
              if ((o as THREE.SkinnedMesh).isSkinnedMesh) o.frustumCulled = false
              if (m.isMesh) {
                m.castShadow = true
                m.receiveShadow = true
                if (overrideMat) m.material = overrideMat
              }
            })
            if (!overrideMat && surfaceMats) {
              let meshes = clone.children.filter((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh)
              if (meshes.length === 0) {
                const all: THREE.Mesh[] = []
                clone.traverse((o) => {
                  if ((o as THREE.Mesh).isMesh) all.push(o as THREE.Mesh)
                })
                meshes = all
              }
              for (const [idxStr, mat] of Object.entries(surfaceMats)) {
                const idx = Number(idxStr)
                if (idx >= 0 && idx < meshes.length) meshes[idx]!.material = mat
              }
            }
            group.add(clone)
          }
          if (node.instances && node.instances.length > 0) {
            for (const tr of node.instances.slice(0, 64)) attachClone(tr)
          } else {
            attachClone()
          }
        }
      }

      if (node.light) {
        const l = makeThreeLight(node.light, source.engine === 'unity' ? 1 : -1)
        sceneLights.push(l)
        group.add(l)
      }

      objects.push(group)
      const hasAttachedChild = isSubOverrideOnly && source.nodes.some((c, idx) => idx > i && c.parent === i)
      if (!isSubOverrideOnly || hasAttachedChild) {
        const parentObj = node.parent >= 0 && node.parent < i ? objects[node.parent] : undefined
        if (parentObj) parentObj.add(group)
        else content.add(group)
      }
    }

    // Apply inherited-scene child material & visibility overrides after full hierarchy assembly.
    const overrideTargets = new Map<number, THREE.Object3D[]>()
    for (let i = 0; i < source.nodes.length; i++) {
      const node = source.nodes[i]!
      if (!node.subNodePath || node.parent < 0 || node.parent >= i) continue
      const parentObj = objects[node.parent]
      if (!parentObj) continue
      const searchRoot = nodeModels.get(node.parent) ?? parentObj
      const targets = findSubMeshTargets(searchRoot, node.subNodePath)
      if (targets.length > 0) {
        overrideTargets.set(i, targets)
        if (node.visible === false) {
          for (const t of targets) t.visible = false
        }
      }
      const parentModelKind = source.nodes[node.parent]?.model?.kind
      const preferGltf = parentModelKind === 'mesh' || (parentModelKind === undefined && gltfKeys.size > 0 && primKeys.size === 0)
      const overrideMat = node.materialKey ? resolveBuiltMat(node.materialKey, preferGltf) : undefined
      const surfaceMats = resolveSurfaceBuiltMats(node.surfaceMaterialKeys, preferGltf)
      applySubMeshOverrides(searchRoot, node.subNodePath, overrideMat, surfaceMats)
    }

    // 4. Stage once: center X/Z and place bottom at y = 0.
    // Hide colliders before framing when real meshes exist so bounds focus on visual geometry.
    if (hasNonColliderContent && colliderObjects.length > 0) {
      for (const c of colliderObjects) c.visible = false
    }
    content.updateMatrixWorld(true)
    const { box } = fitBounds(content)
    const scene = new THREE.Group()
    scene.add(content)
    let radius = 1
    if (!box.isEmpty()) {
      const center = box.getCenter(new THREE.Vector3())
      scene.position.set(-center.x, -box.min.y, -center.z)
      radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-3)
    }
    scene.updateMatrixWorld(true)

    return {
      scene,
      content,
      nodeObjects: objects,
      radius,
      empty: !hasGeometry(content) && colliderObjects.length === 0,
      sceneLights,
      colliderCount: colliderObjects.length,
      setSceneLightsEnabled: (on: boolean) => {
        for (const l of sceneLights) l.visible = on
      },
      setCollidersVisible: (on: boolean) => {
        for (const c of colliderObjects) c.visible = on
      },
      setNodeVisible: (index: number, visible: boolean) => {
        const obj = objects[index]
        if (obj) obj.visible = visible
        const targets = overrideTargets.get(index)
        if (targets) {
          for (const t of targets) t.visible = visible
        }
      },
      setWireframe: (on: boolean) => {
        content.traverse((o) => {
          const mats = (o as THREE.Mesh).material
          for (const m of Array.isArray(mats) ? mats : mats ? [mats] : []) {
            if ('wireframe' in m) (m as THREE.MeshBasicMaterial).wireframe = on
          }
        })
      },
      dispose: disposePartial,
    }
  } catch (e) {
    disposePartial()
    throw e
  }
}
