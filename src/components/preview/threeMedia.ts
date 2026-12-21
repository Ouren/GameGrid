/**
 * Shared client-side Three.js texture, HDR/EXR decode, disposal, and preview-shape geometry seam.
 * Guarantees abort-safe `ImageBitmap.close()` and uniform HDR/EXR pixel-cap enforcement across
 * MaterialViewer, SceneViewer, ShaderViewer, HdrExrViewer, viewModeOverride, and loadModel.
 */
import * as THREE from 'three'

import { HDR_HEADER_MAX_BYTES, readHdrExrInfo } from '@/engine/image/hdrExr'

import { HDR_VIEWER_MAX_PIXELS } from './hdrTonemap'

export type PreviewShape = 'sphere' | 'cube' | 'cylinder' | 'plane' | 'torus-knot'

export const PREVIEW_SHAPES: readonly { id: PreviewShape; label: string }[] = [
  { id: 'sphere', label: 'Sphere' },
  { id: 'cube', label: 'Cube' },
  { id: 'cylinder', label: 'Cylinder' },
  { id: 'plane', label: 'Plane' },
  { id: 'torus-knot', label: 'Torus Knot' },
]

/** Builds one of the 5 standard preview geometries with `uv1` copied for AO and tangents computed. */
export function makePreviewShapeGeometry(shape: PreviewShape, opts?: { highDetail?: boolean }): THREE.BufferGeometry {
  const highDetail = opts?.highDetail === true
  let g: THREE.BufferGeometry
  switch (shape) {
    case 'cube':
      g = highDetail
        ? new THREE.BoxGeometry(1.5, 1.5, 1.5, 48, 48, 48)
        : new THREE.BoxGeometry(1.5, 1.5, 1.5, 16, 16, 16)
      break
    case 'cylinder':
      g = highDetail
        ? new THREE.CylinderGeometry(0.85, 0.85, 1.65, 96, 48)
        : new THREE.CylinderGeometry(0.85, 0.85, 1.65, 64, 16)
      break
    case 'plane':
      g = highDetail
        ? new THREE.PlaneGeometry(2.0, 2.0, 96, 96)
        : new THREE.PlaneGeometry(2.0, 2.0, 32, 32)
      break
    case 'torus-knot':
      g = highDetail
        ? new THREE.TorusKnotGeometry(0.62, 0.22, 192, 48)
        : new THREE.TorusKnotGeometry(0.62, 0.22, 160, 32)
      break
    default:
      g = highDetail
        ? new THREE.SphereGeometry(0.95, 128, 96)
        : new THREE.SphereGeometry(0.95, 64, 48)
      break
  }
  // AO maps in Three.js sample uv1 (or uv in newer versions); duplicating uv ensures compatibility.
  const uv = g.getAttribute('uv')
  if (uv && !g.getAttribute('uv1')) g.setAttribute('uv1', uv)
  try {
    g.computeTangents()
  } catch {
    // Non-indexed or degenerate geometry: normal maps fall back to derivative tangents.
  }
  return g
}

/** Disposes a Three.js texture and closes its backing `ImageBitmap` if present. */
export function disposeTexture(tex: THREE.Texture): void {
  if (tex.image && typeof (tex.image as ImageBitmap).close === 'function') {
    ;(tex.image as ImageBitmap).close()
  }
  tex.dispose()
}

/** Allocates a 1×1 opaque white `DataTexture` fallback (no color-space transform). */
export function makeWhiteFallbackTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat)
  tex.colorSpace = THREE.NoColorSpace
  tex.needsUpdate = true
  return tex
}

export interface LoadBitmapTextureOptions {
  srgb: boolean
  signal: AbortSignal
  flipY?: boolean
  wrapS?: THREE.Wrapping
  wrapT?: THREE.Wrapping
  nearest?: boolean
  fetchFn?: typeof fetch
  createBitmapFn?: (blob: Blob) => Promise<ImageBitmap>
}

/**
 * Fetches and decodes an image into a `THREE.Texture` backed by `ImageBitmap`.
 * Guarantees `bmp.close()` when the `AbortSignal` fires at any stage.
 */
export async function loadBitmapTexture(url: string, opts: LoadBitmapTextureOptions): Promise<THREE.Texture | null> {
  if (opts.signal.aborted) return null
  const fetchImpl = opts.fetchFn ?? fetch
  const createBitmap = opts.createBitmapFn ?? ((b: Blob) => createImageBitmap(b))
  const res = await fetchImpl(url, { signal: opts.signal })
  if (!res.ok) return null
  const blob = await res.blob()
  if (opts.signal.aborted) return null
  let bmp: ImageBitmap
  try {
    bmp = await createBitmap(blob)
  } catch {
    return null
  }
  if (opts.signal.aborted) {
    bmp.close()
    return null
  }
  const tex = new THREE.Texture(bmp)
  tex.colorSpace = opts.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  tex.wrapS = opts.wrapS ?? THREE.RepeatWrapping
  tex.wrapT = opts.wrapT ?? THREE.RepeatWrapping
  if (opts.nearest) {
    tex.magFilter = THREE.NearestFilter
    tex.minFilter = THREE.NearestFilter
    tex.generateMipmaps = false
  }
  tex.flipY = opts.flipY ?? true
  tex.needsUpdate = true
  return tex
}

export interface DecodedHdrBuffer {
  width: number
  height: number
  channels: number
  hasAlpha: boolean
  flipY: boolean
  format: 'hdr' | 'exr'
  threeFormat?: THREE.PixelFormat
  colorSpace?: THREE.ColorSpace
  data: Float32Array | Uint16Array
}

export type HdrDecodeResult =
  | { ok: true; data: DecodedHdrBuffer }
  | { ok: false; reason: 'aborted' | 'http' | 'too-large' | 'decode'; message: string }

/**
 * Fetches and decodes an `.hdr` or `.exr` payload with header-first `HDR_VIEWER_MAX_PIXELS`
 * enforcement. Keeps `EXRLoader` and `HDRLoader` dynamically imported so non-HDR previews stay slim.
 */
export async function loadHdrExrBuffer(
  url: string,
  format: 'hdr' | 'exr',
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<HdrDecodeResult> {
  if (signal.aborted) return { ok: false, reason: 'aborted', message: 'Aborted.' }
  let buffer: ArrayBuffer
  try {
    const res = await fetchFn(url, { signal })
    if (!res.ok) return { ok: false, reason: 'http', message: `HTTP ${res.status}` }
    buffer = await res.arrayBuffer()
  } catch (err) {
    if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      return { ok: false, reason: 'aborted', message: 'Aborted.' }
    }
    return { ok: false, reason: 'http', message: err instanceof Error ? err.message : 'Network error.' }
  }
  if (signal.aborted) return { ok: false, reason: 'aborted', message: 'Aborted.' }

  let header: ReturnType<typeof readHdrExrInfo>
  try {
    const headerSlice = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, HDR_HEADER_MAX_BYTES))
    header = readHdrExrInfo(headerSlice, format)
  } catch (err) {
    return {
      ok: false,
      reason: 'decode',
      message: err instanceof Error && err.message ? err.message : 'This HDR image could not be previewed.',
    }
  }
  if (header.width * header.height > HDR_VIEWER_MAX_PIXELS) {
    return {
      ok: false,
      reason: 'too-large',
      message: `Image is too large to preview in the browser (${header.width}x${header.height}).`,
    }
  }

  try {
    let parsed: {
      width: number
      height: number
      data: Float32Array | Uint16Array
      format?: THREE.PixelFormat
      colorSpace?: THREE.ColorSpace
      flipY?: boolean
    }
    if (format === 'exr') {
      const { EXRLoader } = await import('three/examples/jsm/loaders/EXRLoader.js')
      const loader = new EXRLoader()
      loader.setDataType(THREE.FloatType)
      parsed = loader.parse(buffer) as unknown as typeof parsed
    } else {
      const { HDRLoader } = await import('three/examples/jsm/loaders/HDRLoader.js')
      const loader = new HDRLoader()
      loader.setDataType(THREE.FloatType)
      parsed = loader.parse(buffer) as unknown as typeof parsed
    }
    if (signal.aborted) return { ok: false, reason: 'aborted', message: 'Aborted.' }
    const channels = Math.max(1, Math.round(parsed.data.length / (parsed.width * parsed.height)))
    return {
      ok: true,
      data: {
        width: parsed.width,
        height: parsed.height,
        channels,
        hasAlpha: header.hasAlpha && channels >= 4,
        flipY: parsed.flipY ?? (format === 'hdr'),
        format,
        threeFormat: parsed.format,
        colorSpace: parsed.colorSpace,
        data: parsed.data,
      },
    }
  } catch (err) {
    return {
      ok: false,
      reason: 'decode',
      message: err instanceof Error && err.message ? err.message : 'This HDR image could not be previewed.',
    }
  }
}

/** Wraps a `DecodedHdrBuffer` as an equirectangular Three.js panorama `DataTexture`. */
export function hdrBufferToPanoramaTexture(data: DecodedHdrBuffer): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    data.data,
    data.width,
    data.height,
    data.threeFormat ?? THREE.RGBAFormat,
    THREE.FloatType,
  )
  tex.mapping = THREE.EquirectangularReflectionMapping
  tex.colorSpace = data.colorSpace ?? THREE.LinearSRGBColorSpace
  tex.flipY = data.flipY
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}
