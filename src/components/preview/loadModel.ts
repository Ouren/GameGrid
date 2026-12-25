/** Loads a GLB/glTF/FBX/OBJ/STL/PLY/DAE through the app's own routes into a staged scene (shared by the viewer and the poster renderer). */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

import { hasGeometry, wrapFbxForDisplay } from '@/preview/fbxDisplay'
import { captureObjectUrls, normalizeFbxPathStrings, revokeObjectUrls } from '@/preview/fbxPaths'
import type { ModelSource } from '@/preview/types'
import { mapDaeUri, mapFbxUri, mapGltfUri } from '@/preview/uri'

import { fitBounds, isStaticClip } from './animationFit'
import { disposeTexture } from './threeMedia'
import { addLegacyTextureHandler } from './legacyTextureLoader'
import { loadBbmodel } from './loadBbmodel'
import { loadObj, loadPly, loadStl, loadVox, trackLoading, type LateTextures } from './loadSimpleModels'
import { loadUsd } from './loadUsd'
import { attachGltfDecodersIfNeeded } from './meshoptGuard'

export type MeshSource = ModelSource
export interface Loaded {
  /** The model centred on the origin with its lowest point at y = 0. */
  scene: THREE.Object3D
  /** The loaded content inside `scene`: the root animations are bound to. */
  content: THREE.Object3D
  clips: THREE.AnimationClip[]
  /** Per clip: nothing changes over its keys (one pose). Playing it can tip a model over, so it opens at rest. */
  staticClips: boolean[]
  /** Meshes left out of the camera and ground fit for being far out of scale with the rest. */
  skippedInFit: string[]
  radius: number
  /** Nothing to draw (for example a skeleton-only FBX). */
  empty: boolean
  /** For loaders that can stop waiting for textures: reports the ones that arrive afterwards. */
  onLateTextures?: LateTextures
}

export function disposeObject(root: THREE.Object3D): void {
  root.traverse((o) => {
    if (Array.isArray(o.userData.objectUrls)) revokeObjectUrls(o.userData.objectUrls as string[])
    const mesh = o as THREE.Mesh
    mesh.geometry?.dispose()
    const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
    for (const m of mats) {
      for (const v of Object.values(m)) {
        if (v instanceof THREE.Texture) disposeTexture(v)
      }
      m.dispose()
    }
  })
}

/** Puts the model on the ground at the origin so ground, grid, lights and shadows can be fixed in place. */
function stage(content: THREE.Object3D, clips: THREE.AnimationClip[]): Loaded {
  content.traverse((o) => {
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) o.frustumCulled = false
  })
  content.updateMatrixWorld(true)
  const { box, skipped } = fitBounds(content)
  const root = new THREE.Group()
  root.add(content)
  let radius = 1
  if (!box.isEmpty()) {
    const c = box.getCenter(new THREE.Vector3())
    root.position.set(-c.x, -box.min.y, -c.z)
    radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-3)
  }
  root.updateMatrixWorld(true)
  return { scene: root, content, clips, staticClips: clips.map(isStaticClip), skippedInFit: skipped, radius, empty: !hasGeometry(content) }
}

export interface ModelTemplateInput {
  kind: 'mesh' | 'dae' | 'fbx' | 'obj' | 'stl' | 'ply' | 'vox' | 'bbmodel' | 'usd'
  url: string
  resolveBase: string
  unitScaleCm?: number | null
  upAxis?: number | null
}

/**
 * Fetches and parses a 3D model template through the app's URI policy with abort-path GPU cleanup.
 * Shared by standalone model previews (`loadModel`) and instanced scene assembly (`buildScene3d`).
 */
export async function loadModelTemplate(
  asset: ModelTemplateInput,
  signal: AbortSignal,
  late?: () => void,
  renderer?: THREE.WebGLRenderer,
): Promise<{ content: THREE.Object3D; clips: THREE.AnimationClip[] }> {
  const mainUrl = asset.url
  const res = await fetch(mainUrl, { signal })
  if (!res.ok) throw new Error('model failed to load')
  const data = await res.arrayBuffer()
  const manager = new THREE.LoadingManager()
  const mapUri = asset.kind === 'mesh' ? mapGltfUri : asset.kind === 'dae' ? mapDaeUri : mapFbxUri
  manager.setURLModifier((url) => mapUri(url, asset.resolveBase, mainUrl) ?? 'data:,') // blocked refs load nothing
  // TGA, DDS and PCX textures (common beside FBX and OBJ files) through our own decoders.
  addLegacyTextureHandler(manager)
  if (asset.kind === 'dae') {
    const { ColladaLoader } = await import('three/examples/jsm/loaders/ColladaLoader.js')
    const loadingDone = trackLoading(manager, undefined, late)
    // ColladaLoader applies the file's unit and turns a Z-up file Y-up itself.
    const collada = new ColladaLoader(manager).parse(new TextDecoder().decode(data), '')
    if (!collada) throw new Error('not a COLLADA file this viewer can read')
    try {
      await loadingDone(signal) // image library textures
    } catch (e) {
      disposeObject(collada.scene)
      throw e
    }
    return { content: collada.scene, clips: collada.scene.animations ?? [] }
  }
  if (asset.kind === 'fbx') {
    const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js')
    const loadingDone = trackLoading(manager, undefined, late)
    normalizeFbxPathStrings(data) // keep texture subfolders written with backslashes
    const { result: model, urls } = captureObjectUrls(() => new FBXLoader(manager).parse(data, ''))
    model.userData.objectUrls = urls // revoked by disposeObject (unmount, replaced load, poster done)
    try {
      await loadingDone(signal) // textures, embedded or sibling
    } catch (e) {
      disposeObject(model)
      throw e
    }
    // Display only. FBXLoader already rotates Z-up scenes, so the wrapper must not rotate them again.
    return { content: wrapFbxForDisplay(model, asset.unitScaleCm ?? undefined, asset.upAxis ?? undefined), clips: [] }
  }
  if (asset.kind === 'obj') return { content: await loadObj(data, asset.resolveBase, mainUrl, manager, signal, late), clips: [] }
  if (asset.kind === 'stl') return { content: loadStl(data), clips: [] }
  if (asset.kind === 'ply') return { content: loadPly(data), clips: [] }
  if (asset.kind === 'vox') return { content: await loadVox(data), clips: [] }
  if (asset.kind === 'bbmodel') return { content: await loadBbmodel(data, asset.resolveBase, mainUrl, signal), clips: [] }
  if (asset.kind === 'usd') {
    const content = await loadUsd(data, manager, signal)
    return { content, clips: content.animations ?? [] }
  }
  const loader = new GLTFLoader(manager)
  await attachGltfDecodersIfNeeded(loader, data, renderer)
  if (signal.aborted) throw new Error('aborted')
  const gltf = await new Promise<{ scene: THREE.Object3D; animations: THREE.AnimationClip[] }>((resolve, reject) => loader.parse(data, '', resolve, reject))
  return { content: gltf.scene, clips: gltf.animations }
}

/** Fetches the model through the app's own routes and stages it on the origin. */
export async function loadModel(source: MeshSource, signal: AbortSignal, renderer?: THREE.WebGLRenderer): Promise<Loaded> {
  const lateListeners = new Set<() => void>()
  const late = () => lateListeners.forEach((listener) => listener())
  const onLateTextures: LateTextures = (listener) => {
    lateListeners.add(listener)
    return () => void lateListeners.delete(listener)
  }
  const tpl = await loadModelTemplate(
    {
      kind: source.kind,
      url: source.kind === 'mesh' ? source.glbUrl : source.url,
      resolveBase: source.resolveBase,
      unitScaleCm: source.kind === 'fbx' ? source.unitScaleCm : undefined,
      upAxis: source.kind === 'fbx' ? source.upAxis : undefined,
    },
    signal,
    late,
    renderer,
  )
  const hasLate = source.kind === 'dae' || source.kind === 'fbx' || source.kind === 'obj'
  return hasLate ? { ...stage(tpl.content, tpl.clips), onLateTextures } : stage(tpl.content, tpl.clips)
}


/** Auto-fits the camera to the model bounds (a plain function: it mutates the three.js camera). */
export function fitCamera(cam: THREE.PerspectiveCamera, scene: THREE.Object3D, controls: { target: THREE.Vector3; update(): void } | null): void {
  const { box } = fitBounds(scene) // as drawn now, without a mesh far out of scale
  if (box.isEmpty()) return
  const size = box.getSize(new THREE.Vector3())
  const center = box.getCenter(new THREE.Vector3())
  const radius = Math.max(size.length() / 2, 1e-3)
  const dist = radius / Math.sin((cam.fov * Math.PI) / 360)
  cam.position.copy(center).add(new THREE.Vector3(1, 0.7, 1).normalize().multiplyScalar(dist * 1.1))
  cam.near = dist / 100
  cam.far = dist * 100
  cam.updateProjectionMatrix()
  if (controls) {
    controls.target.copy(center)
    controls.update()
  }
  cam.lookAt(center)
}
