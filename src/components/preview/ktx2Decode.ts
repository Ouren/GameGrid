/**
 * Bounded client-side KTX2 decoder (`ktx2Decode.ts`).
 * Pre-validates header dimensions against `KTX2_VIEWER_MAX_PIXELS`, decodes via the shared
 * `KTX2Loader` (local `/decoders/basis/` WASM), renders the chosen mip level / cubemap face
 * once into a PNG `blob:` URL, and immediately destroys the temporary WebGL context so idle
 * views hold zero GPU contexts.
 */
import * as THREE from 'three'

import { PRODUCTION_HEADER_MAX_BYTES, readProductionImageInfo } from '@/engine/image/productionHeaders'

import { getSharedKtx2Loader } from './meshoptGuard'

export const KTX2_VIEWER_MAX_PIXELS = 64_000_000

export interface DecodedKtx2Level {
  width: number
  height: number
  blobUrl: string
  mipCount: number
  faceCount: number
  pixelFormat?: string
  colorSpace: string
}

interface MipLike {
  data: ArrayBufferView
  width: number
  height: number
}

function getMipsForFace(tex: THREE.Texture, face: number): { mips: MipLike[]; faceCount: number } {
  const anyTex = tex as unknown as {
    isCompressedCubeTexture?: boolean
    image?: unknown
    mipmaps?: MipLike[]
  }
  if (anyTex.isCompressedCubeTexture && Array.isArray(anyTex.image) && anyTex.image.length > 0) {
    const faceCount = anyTex.image.length
    const clampedFace = Math.max(0, Math.min(faceCount - 1, face))
    const entry = anyTex.image[clampedFace] as { mipmaps?: MipLike[] } | undefined
    return { mips: Array.isArray(entry?.mipmaps) ? entry!.mipmaps! : [], faceCount }
  }
  const mips = Array.isArray(anyTex.mipmaps) ? anyTex.mipmaps : []
  return { mips, faceCount: 1 }
}

function linearToSrgbByte(v: number): number {
  const x = Math.max(0, Math.min(1, v))
  const s = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055
  return Math.round(Math.max(0, Math.min(1, s)) * 255)
}

function halfToFloat(h: number): number {
  const s = (h & 0x8000) >> 15
  const e = (h & 0x7c00) >> 10
  const f = h & 0x03ff
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024)
  if (e === 0x1f) return f ? 0 : s ? -Infinity : Infinity
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024)
}

function acesByte(v: number): number {
  const x = Math.max(0, Number.isFinite(v) ? v : 0)
  const mapped = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14)
  return linearToSrgbByte(mapped)
}

async function canvasToBlobUrl(canvas: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('Could not encode decoded KTX2 texture as PNG.')
  return URL.createObjectURL(blob)
}

/** Fast WebGL-free path for uncompressed DataTexture mipmaps. */
async function dataTextureMipToBlobUrl(tex: THREE.DataTexture, mip: MipLike): Promise<string | null> {
  const { width, height, data } = mip
  if (width <= 0 || height <= 0) return null
  const isU8 = data instanceof Uint8Array || data instanceof Uint8ClampedArray
  const isF32 = data instanceof Float32Array
  const isU16 = data instanceof Uint16Array && tex.type === THREE.HalfFloatType
  if (!isU8 && !isF32 && !isU16) return null

  const channels =
    tex.format === THREE.RedFormat ? 1 : tex.format === THREE.RGFormat ? 2 : tex.format === THREE.RGBAFormat ? 4 : 0
  if (channels === 0) return null

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  const img = ctx.createImageData(width, height)
  const out = img.data
  const pxCount = width * height
  const src = data as Uint8Array | Float32Array | Uint16Array
  if (src.length < pxCount * channels) return null

  for (let i = 0; i < pxCount; i++) {
    const s = i * channels
    const d = i * 4
    if (isU8) {
      const r = src[s]!
      const g = channels >= 2 ? src[s + 1]! : r
      const b = channels >= 3 ? src[s + 2]! : channels === 2 ? 0 : r
      const a = channels >= 4 ? src[s + 3]! : 255
      out[d] = r
      out[d + 1] = g
      out[d + 2] = b
      out[d + 3] = a
    } else {
      const rf = isF32 ? src[s]! : halfToFloat(src[s]!)
      const gf = channels >= 2 ? (isF32 ? src[s + 1]! : halfToFloat(src[s + 1]!)) : rf
      const bf = channels >= 3 ? (isF32 ? src[s + 2]! : halfToFloat(src[s + 2]!)) : channels === 2 ? 0 : rf
      const af = channels >= 4 ? (isF32 ? src[s + 3]! : halfToFloat(src[s + 3]!)) : 1
      out[d] = acesByte(rf)
      out[d + 1] = acesByte(gf)
      out[d + 2] = acesByte(bf)
      out[d + 3] = Math.round(Math.max(0, Math.min(1, af)) * 255)
    }
  }
  ctx.putImageData(img, 0, 0)
  return canvasToBlobUrl(canvas)
}

/** Renders one compressed 2D mip level/face once through a short-lived WebGL2 canvas. */
async function compressedMipToBlobUrl(
  tex: THREE.Texture,
  mip: MipLike,
  signal?: AbortSignal,
): Promise<string> {
  const { width, height } = mip
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, preserveDrawingBuffer: true })
  let singleTex: THREE.CompressedTexture | null = null
  let geo: THREE.PlaneGeometry | null = null
  let mat: THREE.ShaderMaterial | null = null
  try {
    if (signal?.aborted) throw new Error('aborted')
    renderer.setPixelRatio(1)
    renderer.setSize(width, height, false)
    renderer.setClearColor(0x000000, 0)
    renderer.outputColorSpace = THREE.SRGBColorSpace

    singleTex = new THREE.CompressedTexture(
      [{ data: mip.data as Uint8Array, width, height } as unknown as ImageData],
      width,
      height,
      tex.format as THREE.CompressedPixelFormat,
      tex.type,
    )
    singleTex.colorSpace = tex.colorSpace
    singleTex.minFilter = THREE.LinearFilter
    singleTex.magFilter = THREE.LinearFilter
    singleTex.wrapS = THREE.ClampToEdgeWrapping
    singleTex.wrapT = THREE.ClampToEdgeWrapping
    singleTex.generateMipmaps = false
    singleTex.needsUpdate = true

    const isSrgb = tex.colorSpace === THREE.SRGBColorSpace || (tex.colorSpace as string) === 'srgb-display-p3' || (tex.colorSpace as string) === 'display-p3'
    geo = new THREE.PlaneGeometry(2, 2)
    mat = new THREE.ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uMap: { value: singleTex },
        uEncodeSrgb: { value: isSrgb ? 1.0 : 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = vec2(uv.x, 1.0 - uv.y);
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uEncodeSrgb;
        varying vec2 vUv;
        vec3 linearToSrgb(vec3 c) {
          c = clamp(c, 0.0, 1.0);
          return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
        }
        void main() {
          vec4 col = texture2D(uMap, vUv);
          if (uEncodeSrgb > 0.5) col.rgb = linearToSrgb(col.rgb);
          gl_FragColor = col;
        }
      `,
    })
    const scene = new THREE.Scene()
    scene.add(new THREE.Mesh(geo, mat))
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
    renderer.render(scene, camera)
    return await canvasToBlobUrl(canvas)
  } finally {
    singleTex?.dispose()
    mat?.dispose()
    geo?.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
  }
}

/**
 * Validates, parses, and rasterizes one mip level / cubemap face of a `.ktx2` file into a PNG
 * `blob:` URL ready for `TextureInspector`. Caller owns revoking `result.blobUrl`.
 */
export async function decodeKtx2ToBlobUrl(
  buffer: ArrayBuffer,
  opts: { mip?: number; face?: number; signal?: AbortSignal } = {},
): Promise<DecodedKtx2Level> {
  const headerSlice = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, PRODUCTION_HEADER_MAX_BYTES))
  const header = readProductionImageInfo(headerSlice, 'ktx2')
  const totalPixels =
    header.width *
    header.height *
    Math.max(1, header.depth ?? 1) *
    Math.max(1, header.arraySize ?? 1) *
    (header.cubemap ? 6 : 1)
  if (totalPixels > KTX2_VIEWER_MAX_PIXELS) {
    throw new Error(`KTX2 texture is too large to preview in the browser (${header.width}x${header.height}).`)
  }
  if (buffer.byteLength >= 80) {
    const dv = new DataView(buffer)
    const levelCount = Math.max(1, dv.getUint32(40, true))
    if (80 + levelCount * 24 <= buffer.byteLength) {
      let totalUncompressed = BigInt(0)
      const cap = BigInt(256 * 1024 * 1024)
      for (let i = 0; i < levelCount; i++) {
        totalUncompressed += dv.getBigUint64(80 + i * 24 + 16, true)
        if (totalUncompressed > cap) {
          throw new Error('KTX2 uncompressed level data exceeds the 256 MiB preview cap.')
        }
      }
    }
  }
  if (opts.signal?.aborted) throw new Error('aborted')

  const ktx2 = await getSharedKtx2Loader()
  // Always copy so KTX2Loader's worker transfer never detaches the caller's cached buffer.
  const copy = buffer.slice(0)
  const tex = await new Promise<THREE.Texture>((resolve, reject) => {
    ktx2.parse(copy, resolve, (err) => reject(err instanceof Error ? err : new Error(String(err ?? 'KTX2 decode failed'))))
  })
  try {
    if (opts.signal?.aborted) throw new Error('aborted')
    const { mips, faceCount } = getMipsForFace(tex, opts.face ?? 0)
    if (mips.length === 0) throw new Error('KTX2 texture contains no readable mip levels.')
    const clampedMip = Math.max(0, Math.min(mips.length - 1, opts.mip ?? 0))
    const mip = mips[clampedMip]!

    let blobUrl: string | null = null
    if ((tex as THREE.DataTexture).isDataTexture) {
      blobUrl = await dataTextureMipToBlobUrl(tex as THREE.DataTexture, mip)
    }
    if (!blobUrl) {
      const isCompressed =
        (tex as THREE.CompressedTexture).isCompressedTexture ||
        (tex as { isCompressedCubeTexture?: boolean }).isCompressedCubeTexture === true
      if (!isCompressed) {
        throw new Error(`Unsupported uncompressed KTX2 pixel format (${header.pixelFormat || 'unknown'}).`)
      }
      blobUrl = await compressedMipToBlobUrl(tex, mip, opts.signal)
    }
    return {
      width: mip.width,
      height: mip.height,
      blobUrl,
      mipCount: mips.length,
      faceCount,
      pixelFormat: header.pixelFormat,
      colorSpace: tex.colorSpace === THREE.SRGBColorSpace ? 'sRGB' : 'Linear',
    }
  } finally {
    tex.dispose()
  }
}
