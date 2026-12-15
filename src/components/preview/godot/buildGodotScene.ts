/**
 * Builds an assembled Three.js 3D scene from a resolved `GodotSceneSource`.
 * Handles Godot transforms (`Transform3D` and `YXZ` Euler / `Quaternion`), primitive meshes,
 * instanced `.glb`/`.gltf`/`.fbx`/`.obj`/`.stl`/`.ply`/`.dae` models, PBR materials, and
 * 3D lights, then stages the scene once at the origin. Disposes all owned GPU resources on cleanup.
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js'

import type { GodotNodeTransform, GodotPrimitiveMesh, GodotSceneLight } from '@/engine/godot/scene3d'
import { hasGeometry, wrapFbxForDisplay } from '@/preview/fbxDisplay'
import { captureObjectUrls, normalizeFbxPathStrings, revokeObjectUrls } from '@/preview/fbxPaths'
import type { GodotSceneModelAsset, GodotSceneSource } from '@/preview/types'
import { mapDaeUri, mapFbxUri, mapGltfUri } from '@/preview/uri'

import { fitBounds } from '../animationFit'
import { addLegacyTextureHandler } from '../legacyTextureLoader'
import { loadObj, loadPly, loadStl, trackLoading } from '../loadSimpleModels'
import { attachMeshoptIfNeeded } from '../meshoptGuard'
import { buildGodotPbrMaterial } from './buildGodotMaterial'

export interface BuiltGodotScene {
  scene: THREE.Group
  content: THREE.Group
  nodeObjects: THREE.Object3D[]
  radius: number
  empty: boolean
  sceneLights: THREE.Light[]
  setSceneLightsEnabled: (on: boolean) => void
  setNodeVisible: (index: number, visible: boolean) => void
  setWireframe: (on: boolean) => void
  dispose: () => void
}

/** Applies a Godot 3D node transform (`Transform3D` 3x4 row-major matrix, or TRS/Quaternion) to a Three.js object. */
export function applyGodotNodeTransform(obj: THREE.Object3D, transform?: GodotNodeTransform): void {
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

/** Builds a Three.js BufferGeometry for a Godot primitive mesh resource. */
export function makeGodotPrimitiveGeometry(prim: GodotPrimitiveMesh): THREE.BufferGeometry {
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

function makeThreeLight(def: GodotSceneLight): THREE.Light {
  const color = new THREE.Color().setRGB(def.color[0], def.color[1], def.color[2], THREE.SRGBColorSpace)
  let light: THREE.Light
  if (def.kind === 'directional') {
    const dir = new THREE.DirectionalLight(color, def.energy)
    dir.target.position.set(0, 0, -1)
    dir.add(dir.target)
    light = dir
  } else if (def.kind === 'spot') {
    const angleRad = Math.min(Math.PI / 2 - 0.01, Math.max(0.01, ((def.spotAngle ?? 45) * Math.PI) / 180))
    const spot = new THREE.SpotLight(color, def.energy, def.range ?? 5, angleRad, 0.25, 1)
    spot.target.position.set(0, 0, -1)
    spot.add(spot.target)
    light = spot
  } else {
    light = new THREE.PointLight(color, def.energy, def.range ?? 5, 1)
  }
  if (def.shadow) light.castShadow = true
  light.visible = false // Studio lighting is on by default; user toggle reveals scene lights.
  return light
}

async function loadAssetTemplate(asset: GodotSceneModelAsset, signal: AbortSignal): Promise<THREE.Object3D> {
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

export function findGodotSubMeshTargets(root: THREE.Object3D, subNodePath: string): THREE.Object3D[] {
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
export function applyGodotSubMeshOverrides(
  root: THREE.Object3D,
  subNodePath: string,
  overrideMat: THREE.Material | undefined,
  surfaceMats: Record<number, THREE.Material> | undefined,
): number {
  if (!overrideMat && (!surfaceMats || Object.keys(surfaceMats).length === 0)) return 0
  const targets = findGodotSubMeshTargets(root, subNodePath)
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

export async function buildGodotScene(source: GodotSceneSource, signal: AbortSignal): Promise<BuiltGodotScene> {
  const ownedGeometries: THREE.BufferGeometry[] = []
  const ownedMaterials: THREE.Material[] = []
  const ownedTextures: THREE.Texture[] = []
  const loadedTemplates: THREE.Object3D[] = []

  const disposePartial = () => {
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
    const collectKeys = (n: GodotSceneSource['nodes'][number], set: Set<string>) => {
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
          buildGodotPbrMaterial(resolved.material, resolved.textures, signal, { flipY: true }).then((res) => {
            matMap.set(key, res.material)
            ownedMaterials.push(res.material)
            ownedTextures.push(...res.ownedTextures)
          }),
        )
      }
      if (needGltf) {
        buildTasks.push(
          buildGodotPbrMaterial(resolved.material, resolved.textures, signal, { flipY: false }).then((res) => {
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
    ownedMaterials.push(defaultMat)

    // 2. Load each unique external 3D asset once and share templates across clones.
    const uniqueAssets = new Map<string, GodotSceneModelAsset>()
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

    for (let i = 0; i < source.nodes.length; i++) {
      const node = source.nodes[i]!
      const isSubOverrideOnly = Boolean(node.subNodePath && !node.primitive && !node.model && !node.light)
      const group = new THREE.Group()
      group.name = node.name
      if (isSubOverrideOnly) group.userData.ggSubNodeOverride = true
      if (node.visible === false) group.visible = false
      applyGodotNodeTransform(group, node.transform)

      const preferGltf = node.model?.kind === 'mesh'
      const overrideMat = node.materialKey ? resolveBuiltMat(node.materialKey, preferGltf) : undefined

      if (node.primitive) {
        const geo = makeGodotPrimitiveGeometry(node.primitive)
        ownedGeometries.push(geo)
        const mesh = new THREE.Mesh(geo, overrideMat ?? defaultMat)
        mesh.castShadow = true
        mesh.receiveShadow = true
        group.add(mesh)
      } else if (node.model) {
        const tpl = templates.get(`${node.model.kind}:${node.model.url}`)
        if (tpl) {
          const clone = SkeletonUtils.clone(tpl)
          nodeModels.set(i, clone)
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
      }

      if (node.light) {
        const l = makeThreeLight(node.light)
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
      const targets = findGodotSubMeshTargets(searchRoot, node.subNodePath)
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
      applyGodotSubMeshOverrides(searchRoot, node.subNodePath, overrideMat, surfaceMats)
    }

    // 4. Stage once: center X/Z and place bottom at y = 0.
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
      empty: !hasGeometry(content),
      sceneLights,
      setSceneLightsEnabled: (on: boolean) => {
        for (const l of sceneLights) l.visible = on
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
