/**
 * OBJ (+ MTL), STL and PLY loaders for the preview. All three formats carry no units or axis, so the
 * model is shown at raw scale. The MTL and its textures are loaded through the same sibling URL policy
 * as the other formats (the caller's LoadingManager has the URL modifier); a missing MTL is not an error.
 */
import * as THREE from 'three'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'

import { scanObj, scanPly, scanStl, scanVox } from '@/engine/mesh'
import { dropLinesAndPointsFromFacedObj } from '@/preview/objFaces'
import { mapFbxUri } from '@/preview/uri'

const DEFAULT_COLOR = '#b8bcc4'

/** Longest time a model waits for its textures before it is shown without them. */
const TEXTURE_WAIT_MS = 20_000

/** Registers a listener for loads that finish after the wait was given up. Returns unsubscribe. */
export type LateTextures = (listener: () => void) => () => void

/**
 * Watches a LoadingManager. Call before any load starts; the returned function resolves once everything
 * the manager started has finished (a failed load also ends its item), so the first frame, and the
 * cached poster, include the textures. It rejects when the signal aborts, and stops waiting after a limit.
 * `onLate` is called when loads finish after that limit: whoever shows the model has to draw it again.
 */
export function trackLoading(manager: THREE.LoadingManager, maxWaitMs: number = TEXTURE_WAIT_MS, onLate?: () => void): (signal: AbortSignal) => Promise<void> {
  let busy = false
  let gaveUp = false
  const waiters: (() => void)[] = []
  manager.onStart = () => {
    busy = true
  }
  manager.onLoad = () => {
    busy = false
    for (const done of waiters.splice(0)) done()
    if (gaveUp) onLate?.()
  }
  return (signal) =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new Error('aborted'))
      if (!busy) return resolve()
      const onAbort = () => {
        clearTimeout(timer)
        reject(new Error('aborted'))
      }
      const done = () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve()
      }
      const timer = setTimeout(() => {
        gaveUp = true
        done()
      }, maxWaitMs)
      signal.addEventListener('abort', onAbort, { once: true })
      waiters.push(done)
    })
}

/** The neutral material for models that bring none. */
function neutralMaterial(vertexColors = false): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: vertexColors ? '#ffffff' : DEFAULT_COLOR, roughness: 0.6, metalness: 0, vertexColors, side: THREE.DoubleSide })
}

/** A file that parses to nothing is an error, not a blank preview. */
function requireVertices(g: THREE.BufferGeometry): void {
  const pos = g.getAttribute('position')
  if (!pos || pos.count === 0) throw new Error('empty model')
}

/** Normals for geometry that has none, so it does not render flat black. */
function ensureNormals(g: THREE.BufferGeometry): void {
  if (!g.getAttribute('normal') && g.getAttribute('position')) g.computeVertexNormals()
}

export async function loadObj(data: ArrayBuffer, resolveBase: string, mainUrl: string, manager: THREE.LoadingManager, signal: AbortSignal, onLate?: () => void): Promise<THREE.Object3D> {
  // The analyzer's line scanner finds the MTL reference: linear, with a line-length cap (no backtracking).
  const mtlName = scanObj(new Uint8Array(data)).mtllibs[0]
  const text = new TextDecoder().decode(data)
  const loader = new OBJLoader(manager)
  const loadingDone = trackLoading(manager, TEXTURE_WAIT_MS, onLate)
  let hasMtl = false
  const mtlUrl = mtlName ? mapFbxUri(mtlName, resolveBase, mainUrl) : null
  if (mtlUrl) {
    try {
      const res = await fetch(mtlUrl, { signal })
      if (res.ok) {
        const materials = new MTLLoader(manager).parse(await res.text(), '')
        materials.preload()
        loader.setMaterials(materials)
        hasMtl = true
      }
    } catch {
      if (signal.aborted) throw new Error('aborted')
      // No usable MTL: the model gets the neutral material below.
    }
  }
  const group = loader.parse(dropLinesAndPointsFromFacedObj(text))
  if (new THREE.Box3().setFromObject(group).isEmpty()) throw new Error('empty model')
  group.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    ensureNormals(mesh.geometry)
    if (!hasMtl) {
      const old = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      old.forEach((m) => m.dispose())
      mesh.material = neutralMaterial()
    }
  })
  await loadingDone(signal) // MTL textures
  return group
}

export function loadStl(data: ArrayBuffer): THREE.Object3D {
  scanStl(new Uint8Array(data)) // the analyzer's checks first: a file it refuses is not drawn (throws MeshParseError)
  const geometry = new STLLoader().parse(data)
  requireVertices(geometry)
  ensureNormals(geometry)
  const colored = (geometry as THREE.BufferGeometry & { hasColors?: boolean }).hasColors === true
  return new THREE.Mesh(geometry, neutralMaterial(colored))
}

export function loadPly(data: ArrayBuffer): THREE.Object3D {
  scanPly(new Uint8Array(data)) // same checks as the analyzer (declared counts must fit the file)
  const geometry = new PLYLoader().parse(data)
  requireVertices(geometry)
  const colored = !!geometry.getAttribute('color')
  if (geometry.getIndex()) {
    ensureNormals(geometry)
    return new THREE.Mesh(geometry, neutralMaterial(colored))
  }
  // No faces: a point cloud.
  geometry.computeBoundingSphere()
  const size = Math.max((geometry.boundingSphere?.radius ?? 1) * 0.01, 1e-6)
  return new THREE.Points(geometry, new THREE.PointsMaterial({ size, color: colored ? '#ffffff' : DEFAULT_COLOR, vertexColors: colored, sizeAttenuation: true }))
}

/** Validates bounds/cycles via `scanVox` before handing a MagicaVoxel `.vox` buffer to `VOXLoader`. */
export async function loadVox(data: ArrayBuffer): Promise<THREE.Object3D> {
  scanVox(new Uint8Array(data))
  const { buildMesh, VOXLoader } = await import('three/examples/jsm/loaders/VOXLoader.js')
  const result = new VOXLoader().parse(data) as unknown as
    | {
        scene?: THREE.Object3D | null
        chunks?: Array<{ data?: Uint8Array; size?: { x: number; y: number; z: number }; palette?: number[] }>
      }
    | undefined
  let root: THREE.Object3D | null = result?.scene ?? null
  // Classic .vox files without nTRN/nGRP/nSHP scene nodes return `scene: null` and populate `chunks[]`.
  if (!root && result?.chunks && result.chunks.length > 0) {
    const group = new THREE.Group()
    for (const chunk of result.chunks) {
      if (chunk.data && chunk.size) group.add(buildMesh(chunk as never))
    }
    root = group
  }
  if (!root) throw new Error('not a MagicaVoxel file this viewer can read')
  if (new THREE.Box3().setFromObject(root).isEmpty()) {
    root.traverse((o) => {
      const mesh = o as THREE.Mesh
      mesh.geometry?.dispose()
      const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
      for (const m of mats) m.dispose()
    })
    throw new Error('empty model')
  }
  return root
}
