/**
 * A map's textures and scene (docs/engines/quake.md §2.5): textures from its WADs first, read and
 * decoded in the worker; then loose images for the names no WAD gave; every other name is drawn with
 * the checker. Both share one budget of decoded bytes. The textures come before the geometry, because
 * the worker divides the texture coordinates by their sizes.
 */
import { QUAKE_LIMITS } from '@/engine/quake/limits'
import { storedName } from '@/engine/quake/storedText'
import type { ViewerScene, ViewerTextureSize } from '@/engine/quake/viewerScene'
import type { MapWadTextures, WadRequest } from '@/engine/quake/wadTextures'
import type { PreviewSource } from '@/preview/types'

import { closeAll, loadTextures, type DecodedImage, type LoadTextureOptions } from './loadTextures'
import { QUAKE_WORKER_DEADLINE_MS, runQuakeWorker, type WorkerLike } from './runQuakeWorker'
import { PixelImage } from './wadImages'

type MapSource = Extract<PreviewSource, { kind: 'quake-map' }>

export interface LoadedScene {
  scene: ViewerScene
  /** The pictures by the name the scene's textures ask for. The caller closes them (closeAll). */
  images: Map<string, DecodedImage>
  /** What was read of the WADs; null for a map without any. */
  wad: MapWadTextures | null
  /** For the pictures that came from a WAD: its name. */
  origins: Map<string, string>
}

export interface LoadSceneOptions {
  signal: AbortSignal
  /** The page's address: the WAD and palette routes are resolved against it for the worker. */
  baseUrl: string
  /** Replaced in tests. */
  textures?: Pick<LoadTextureOptions, 'fetchImpl' | 'decode'>
  createWorker?: () => WorkerLike
}

const sizesOf = (images: ReadonlyMap<string, DecodedImage>): ViewerTextureSize[] => [...images].map(([name, image]) => ({ name, width: image.width, height: image.height }))

function wadRequest(source: MapSource, baseUrl: string): WadRequest {
  const absolute = (url: string) => new URL(url, baseUrl).href
  // What the map's FuncGodot settings folder holds is what Godot will show: no WAD stands in for it.
  const configured = source.textures.filter((t) => t.configured).map((t) => t.name)
  return {
    ...(configured.length ? { skip: configured } : {}),
    wads: source.wads.map(({ name, url }) => ({ name, url: absolute(url) })),
    ...(source.paletteUrl === undefined ? {} : { paletteUrl: absolute(source.paletteUrl) }),
  }
}

/** `bytes` is moved into the worker. Rejects with every picture closed. */
export async function loadMapScene(source: MapSource, bytes: Uint8Array, options: LoadSceneOptions): Promise<LoadedScene> {
  const { signal, createWorker: create } = options
  const images = new Map<string, DecodedImage>()
  const origins = new Map<string, string>()
  let wad: MapWadTextures | null = null
  // Ends the loading of loose images when the worker has already failed.
  const given = new AbortController()
  const loading = AbortSignal.any([signal, given.signal])
  const request = { bytes, textureSizes: [] as ViewerTextureSize[], deadlineMs: QUAKE_WORKER_DEADLINE_MS }

  const loadLoose = async (list: MapSource['textures'], totalBytes: number): Promise<void> => {
    const loose = await loadTextures(list, { ...options.textures, signal: loading, totalBytes })
    if (loading.aborted) {
      closeAll(loose)
      loading.throwIfAborted()
    }
    for (const [name, image] of loose) images.set(name, image)
  }

  try {
    if (source.wads.length === 0) {
      await loadLoose(source.textures, QUAKE_LIMITS.textureDecodedBytes)
      const scene = await runQuakeWorker({ ...request, textureSizes: sizesOf(images) }, { signal, create })
      return { scene, images, wad, origins }
    }
    const scene = await runQuakeWorker(
      { ...request, wads: wadRequest(source, options.baseUrl) },
      {
        signal,
        create,
        onWadTextures: async (found) => {
          wad = found
          /** The names a WAD gave, as the map writes them and as the loose images are listed. */
          const covered = new Set<string>()
          for (const { names, wad: at, width, height, rgba } of found.textures) {
            const image = new PixelImage(width, height, rgba)
            for (const name of names) {
              images.set(name, image)
              origins.set(name, source.wads[at]?.name ?? '')
              covered.add(name)
              covered.add(storedName(name).text)
            }
          }
          await loadLoose(
            source.textures.filter((t) => !covered.has(t.name)),
            Math.max(0, QUAKE_LIMITS.textureDecodedBytes - found.decodedBytes),
          )
          return sizesOf(images)
        },
      },
    )
    return { scene, images, wad, origins }
  } catch (e) {
    given.abort()
    closeAll(images)
    throw e
  }
}
