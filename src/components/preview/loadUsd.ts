/**
 * Bounded client-side OpenUSD (`.usd`, `.usda`, `.usdc`, `.usdz`) loader wrapping `three`'s
 * `USDLoader`. Runs `validateUsdForPreview` before `unzipSync`, captures embedded texture
 * `ObjectURL`s on `userData.objectUrls` for cleanup, and enforces abort-safe GPU disposal.
 */
import * as THREE from 'three'

import { validateUsdForPreview } from '@/engine/usd/guard'
import { hasGeometry } from '@/preview/fbxDisplay'
import { captureObjectUrls, revokeObjectUrls } from '@/preview/fbxPaths'

import { disposeTexture } from './threeMedia'

function disposeUsdGroup(root: THREE.Object3D): void {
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

export async function loadUsd(
  data: ArrayBuffer,
  manager: THREE.LoadingManager,
  signal: AbortSignal,
): Promise<THREE.Object3D> {
  validateUsdForPreview(new Uint8Array(data))
  if (signal.aborted) throw new Error('aborted')
  const { USDLoader } = await import('three/examples/jsm/loaders/USDLoader.js')
  if (signal.aborted) throw new Error('aborted')

  let urls: string[] = []
  let resolveDone!: (g: THREE.Group) => void
  let rejectDone!: (e: unknown) => void
  const done = new Promise<THREE.Group>((resolve, reject) => {
    resolveDone = resolve
    rejectDone = reject
  })

  const captured = captureObjectUrls(() =>
    new USDLoader(manager).parse(
      data,
      '',
      (group) => resolveDone(group),
      (err) => rejectDone(err),
    ),
  )
  urls = captured.urls
  const root = captured.result
  root.userData.objectUrls = urls

  const onAbort = () => rejectDone(new Error('aborted'))
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    await done
  } catch (err) {
    disposeUsdGroup(root)
    throw err
  } finally {
    signal.removeEventListener('abort', onAbort)
  }

  if (!hasGeometry(root)) {
    disposeUsdGroup(root)
    throw new Error('empty model')
  }
  return root
}
