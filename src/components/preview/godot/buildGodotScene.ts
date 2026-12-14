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
    // 1. Build unique resolved PBR materials upfront.
    const matMap = new Map<string, THREE.Material>()
    const matEntries = Object.entries(source.materials)
    const builtMats = await Promise.all(
      matEntries.map(async ([key, resolved]) => {
        const res = await buildGodotPbrMaterial(resolved.material, resolved.textures, signal)
        return [key, res] as const
      }),
    )
    for (const [key, res] of builtMats) {
      matMap.set(key, res.material)
      ownedMaterials.push(res.material)
      ownedTextures.push(...res.ownedTextures)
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
    const sceneLights: THREE.Light[] = []

    for (let i = 0; i < source.nodes.length; i++) {
      const node = source.nodes[i]!
      const group = new THREE.Group()
      group.name = node.name
      if (node.visible === false) group.visible = false
      applyGodotNodeTransform(group, node.transform)

      const overrideMat = node.materialKey ? matMap.get(node.materialKey) : undefined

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
          clone.traverse((o) => {
            const m = o as THREE.Mesh
            if (m.isMesh) {
              m.castShadow = true
              m.receiveShadow = true
              if (overrideMat) m.material = overrideMat
            }
          })
          group.add(clone)
        }
      }

      if (node.light) {
        const l = makeThreeLight(node.light)
        sceneLights.push(l)
        group.add(l)
      }

      objects.push(group)
      const parentObj = node.parent >= 0 && node.parent < i ? objects[node.parent] : undefined
      if (parentObj) parentObj.add(group)
      else content.add(group)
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
