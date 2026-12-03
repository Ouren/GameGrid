/**
 * Loads the clips of other files for a model (docs: animation libraries). The file comes through the app's
 * own raw route, is parsed in memory with no outside reference followed (a `.glb` has everything inside it),
 * its own mesh is never added to the scene, and each clip is re-expressed for the model's root
 * (clipRetarget.ts). A file that is too large or does not parse is reported, never thrown.
 */
import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

import { retargetClip } from './clipRetarget'

/** Largest clip file read: animation files are small; a model with textures is not one. */
export const MAX_CLIP_FILE_BYTES = 64 * 1024 * 1024

export interface ClipFileClips {
  fileId: string
  clips: THREE.AnimationClip[]
}

export async function loadClipFile(fileId: string, url: string, model: THREE.Object3D, signal: AbortSignal): Promise<ClipFileClips | null> {
  try {
    const res = await fetch(url, { signal })
    if (!res.ok) return null
    const length = Number(res.headers.get('content-length') ?? 0)
    if (length > MAX_CLIP_FILE_BYTES) return null
    const data = await res.arrayBuffer()
    if (data.byteLength > MAX_CLIP_FILE_BYTES) return null
    const manager = new THREE.LoadingManager()
    manager.setURLModifier((u) => (/^(data|blob):/i.test(u) ? u : 'data:,')) // nothing outside the file loads
    const gltf = await new GLTFLoader(manager).parseAsync(data, '')
    const clips = gltf.animations.map((c) => retargetClip(c, gltf.scene, model))
    gltf.scene.traverse((o) => {
      const mesh = o as THREE.Mesh
      mesh.geometry?.dispose()
    })
    return { fileId, clips: clips.filter((c) => c.tracks.length > 0) }
  } catch {
    return null
  }
}
