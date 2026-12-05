/**
 * Client-side procedural & channel-packed textures for Godot material and shader previews.
 * Pure browser Canvas2D + Three.js: never touches the network or disk. All textures have strict
 * dimension caps so untrusted inputs cannot exhaust GPU memory.
 */
import * as THREE from 'three'

import type { ProceduralTextureDef } from '@/engine/godot/material'

const MAX_PACK_SIDE = 4096

/** Deterministic 2D hash in [0, 1] for FastNoiseLite preview approximation. */
function hash2(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041)) | 0
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t)
}

function valueNoise2D(x: number, y: number, seed: number, period: number): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const xf = smoothstep(x - xi)
  const yf = smoothstep(y - yi)
  const wrap = (n: number) => (period > 0 ? ((n % period) + period) % period : n)
  const x0 = wrap(xi)
  const x1 = wrap(xi + 1)
  const y0 = wrap(yi)
  const y1 = wrap(yi + 1)
  const a = hash2(x0, y0, seed)
  const b = hash2(x1, y0, seed)
  const c = hash2(x0, y1, seed)
  const d = hash2(x1, y1, seed)
  return (a + (b - a) * xf) * (1 - yf) + (c + (d - c) * xf) * yf
}

function sampleRamp(t: number, offsets: number[], colors: number[]): [number, number, number, number] {
  const n = Math.min(offsets.length, Math.floor(colors.length / 4))
  if (n === 0) return [t, t, t, 1]
  if (t <= offsets[0]!) return [colors[0]!, colors[1]!, colors[2]!, colors[3]!]
  for (let i = 1; i < n; i++) {
    if (t <= offsets[i]!) {
      const span = offsets[i]! - offsets[i - 1]!
      const f = span > 1e-6 ? (t - offsets[i - 1]!) / span : 0
      const a = (i - 1) * 4
      const b = i * 4
      return [
        colors[a]! + (colors[b]! - colors[a]!) * f,
        colors[a + 1]! + (colors[b + 1]! - colors[a + 1]!) * f,
        colors[a + 2]! + (colors[b + 2]! - colors[a + 2]!) * f,
        colors[a + 3]! + (colors[b + 3]! - colors[a + 3]!) * f,
      ]
    }
  }
  const last = (n - 1) * 4
  return [colors[last]!, colors[last + 1]!, colors[last + 2]!, colors[last + 3]!]
}

/** Synthesizes a Three.js texture for Godot GradientTexture1D/2D or NoiseTexture2D sub-resources. */
export function buildProceduralTexture(def: ProceduralTextureDef, srgb: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  if (def.kind === 'gradient1d') {
    const w = Math.min(512, Math.max(4, def.width))
    canvas.width = w
    canvas.height = 4
    const ctx = canvas.getContext('2d')!
    const img = ctx.createImageData(w, 4)
    for (let x = 0; x < w; x++) {
      const [r, g, b, a] = sampleRamp(x / (w - 1), def.offsets, def.colors)
      const R = Math.round(Math.min(1, Math.max(0, r)) * 255)
      const G = Math.round(Math.min(1, Math.max(0, g)) * 255)
      const B = Math.round(Math.min(1, Math.max(0, b)) * 255)
      const A = Math.round(Math.min(1, Math.max(0, a)) * 255)
      for (let y = 0; y < 4; y++) {
        const idx = (y * w + x) * 4
        img.data[idx] = R
        img.data[idx + 1] = G
        img.data[idx + 2] = B
        img.data[idx + 3] = A
      }
    }
    ctx.putImageData(img, 0, 0)
  } else if (def.kind === 'gradient2d') {
    const w = Math.min(256, Math.max(4, def.width))
    const h = Math.min(256, Math.max(4, def.height))
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')!
    const img = ctx.createImageData(w, h)
    const [fx, fy] = def.fillFrom
    const [tx, ty] = def.fillTo
    const dx = tx - fx
    const dy = ty - fy
    const lenSq = dx * dx + dy * dy
    const len = Math.sqrt(lenSq) || 1
    for (let y = 0; y < h; y++) {
      const v = y / (h - 1)
      for (let x = 0; x < w; x++) {
        const u = x / (w - 1)
        let t = 0
        if (def.fill === 'radial') {
          t = Math.hypot(u - fx, v - fy) / len
        } else if (def.fill === 'square') {
          t = Math.max(Math.abs(u - fx), Math.abs(v - fy)) / len
        } else {
          t = lenSq > 1e-6 ? ((u - fx) * dx + (v - fy) * dy) / lenSq : 0
        }
        const [r, g, b, a] = sampleRamp(Math.min(1, Math.max(0, t)), def.offsets, def.colors)
        const idx = (y * w + x) * 4
        img.data[idx] = Math.round(Math.min(1, Math.max(0, r)) * 255)
        img.data[idx + 1] = Math.round(Math.min(1, Math.max(0, g)) * 255)
        img.data[idx + 2] = Math.round(Math.min(1, Math.max(0, b)) * 255)
        img.data[idx + 3] = Math.round(Math.min(1, Math.max(0, a)) * 255)
      }
    }
    ctx.putImageData(img, 0, 0)
  } else {
    const w = Math.min(256, Math.max(8, def.width))
    const h = Math.min(256, Math.max(8, def.height))
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')!
    const img = ctx.createImageData(w, h)
    const heights = new Float32Array(w * h)
    const baseFreq = Math.max(1, Math.round(def.frequency * Math.min(w, h)))
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let sum = 0
        let amp = 1
        let norm = 0
        let f = baseFreq
        for (let o = 0; o < def.fractalOctaves; o++) {
          const period = def.seamless ? Math.max(1, Math.round(f)) : 0
          sum += valueNoise2D((x / w) * f, (y / h) * f, def.seed + o * 1013, period) * amp
          norm += amp
          amp *= 0.5
          f *= 2
        }
        heights[y * w + x] = norm > 0 ? sum / norm : 0.5
      }
    }
    if (def.asNormalMap) {
      const strength = def.bumpStrength * 0.5
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const l = heights[y * w + ((x - 1 + w) % w)]!
          const r = heights[y * w + ((x + 1) % w)]!
          const u = heights[((y - 1 + h) % h) * w + x]!
          const d = heights[((y + 1) % h) * w + x]!
          let nx = (l - r) * strength
          let ny = (u - d) * strength
          let nz = 1
          const inv = 1 / Math.hypot(nx, ny, nz)
          nx *= inv
          ny *= inv
          nz *= inv
          const idx = (y * w + x) * 4
          img.data[idx] = Math.round((nx * 0.5 + 0.5) * 255)
          img.data[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255)
          img.data[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255)
          img.data[idx + 3] = 255
        }
      }
    } else {
      for (let i = 0; i < w * h; i++) {
        const v = heights[i]!
        const [r, g, b, a] = def.offsets && def.colors ? sampleRamp(v, def.offsets, def.colors) : [v, v, v, 1]
        const idx = i * 4
        img.data[idx] = Math.round(Math.min(1, Math.max(0, r)) * 255)
        img.data[idx + 1] = Math.round(Math.min(1, Math.max(0, g)) * 255)
        img.data[idx + 2] = Math.round(Math.min(1, Math.max(0, b)) * 255)
        img.data[idx + 3] = Math.round(Math.min(1, Math.max(0, a)) * 255)
      }
    }
    ctx.putImageData(img, 0, 0)
  }

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = srgb && !(def.kind === 'noise2d' && def.asNormalMap) ? THREE.SRGBColorSpace : THREE.NoColorSpace
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.needsUpdate = true
  return tex
}

/**
 * Extracts a single Godot texture channel (0=R, 1=G, 2=B, 3=A, 4=Gray) from a loaded image and
 * replicates it across RGB so Three.js reads the exact intended channel regardless of whether the
 * target slot reads R (aoMap), G (roughnessMap), or B (metalnessMap).
 */
export function extractChannelTexture(source: THREE.Texture, channel: number): THREE.CanvasTexture | null {
  const img = source.image as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number } | null
  if (!img) return null
  const rawW = img.naturalWidth ?? img.width ?? 0
  const rawH = img.naturalHeight ?? img.height ?? 0
  if (rawW <= 0 || rawH <= 0) return null
  const scale = Math.min(1, MAX_PACK_SIDE / Math.max(rawW, rawH))
  const w = Math.max(1, Math.round(rawW * scale))
  const h = Math.max(1, Math.round(rawH * scale))
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(img as CanvasImageSource, 0, 0, w, h)
  const data = ctx.getImageData(0, 0, w, h)
  const px = data.data
  for (let i = 0; i < px.length; i += 4) {
    const val =
      channel === 0
        ? px[i]!
        : channel === 1
          ? px[i + 1]!
          : channel === 2
            ? px[i + 2]!
            : channel === 3
              ? px[i + 3]!
              : Math.round(px[i]! * 0.299 + px[i + 1]! * 0.587 + px[i + 2]! * 0.114)
    px[i] = val
    px[i + 1] = val
    px[i + 2] = val
    px[i + 3] = 255
  }
  ctx.putImageData(data, 0, 0)
  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.NoColorSpace
  tex.wrapS = source.wrapS
  tex.wrapT = source.wrapT
  tex.repeat.copy(source.repeat)
  tex.offset.copy(source.offset)
  tex.magFilter = source.magFilter
  tex.minFilter = source.minFilter
  tex.generateMipmaps = source.generateMipmaps
  tex.needsUpdate = true
  return tex
}

/** Built-in test texture choices for 2D/shader previews. */
export type BuiltinTestTexture = 'uv-grid' | 'checker' | 'soft-circle' | 'noise' | 'white' | 'black' | 'flat-normal'

export function makeTestTexture(kind: BuiltinTestTexture): THREE.CanvasTexture {
  if (kind === 'noise') {
    return buildProceduralTexture(
      { kind: 'noise2d', width: 256, height: 256, seed: 42, frequency: 0.03, fractalOctaves: 4, seamless: true, asNormalMap: false, bumpStrength: 4 },
      false,
    )
  }
  const c = document.createElement('canvas')
  c.width = c.height = 256
  const ctx = c.getContext('2d')!
  if (kind === 'white') {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, 256, 256)
  } else if (kind === 'black') {
    ctx.fillStyle = '#000000'
    ctx.fillRect(0, 0, 256, 256)
  } else if (kind === 'flat-normal') {
    ctx.fillStyle = '#8080ff'
    ctx.fillRect(0, 0, 256, 256)
  } else if (kind === 'checker') {
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#e6e6e6' : '#4a5568'
        ctx.fillRect(x * 32, y * 32, 32, 32)
      }
    }
  } else if (kind === 'soft-circle') {
    const g = ctx.createRadialGradient(128, 128, 12, 128, 128, 120)
    g.addColorStop(0, 'rgba(255,255,255,1)')
    g.addColorStop(0.55, 'rgba(130,195,255,0.9)')
    g.addColorStop(0.85, 'rgba(72,118,220,0.4)')
    g.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 256, 256)
  } else {
    // 'uv-grid': color gradient + crisp 8x8 tile grid + center crosshair
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const u = Math.round(((x + 0.5) / 8) * 210 + 30)
        const v = Math.round(((y + 0.5) / 8) * 210 + 30)
        const even = (x + y) % 2 === 0
        ctx.fillStyle = even ? `rgb(${u},${v},120)` : `rgb(${Math.round(u * 0.7)},${Math.round(v * 0.7)},90)`
        ctx.fillRect(x * 32, y * 32, 32, 32)
      }
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.45)'
    ctx.lineWidth = 1
    for (let i = 0; i <= 8; i++) {
      ctx.beginPath()
      ctx.moveTo(i * 32, 0)
      ctx.lineTo(i * 32, 256)
      ctx.moveTo(0, i * 32)
      ctx.lineTo(256, i * 32)
      ctx.stroke()
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.85)'
    ctx.lineWidth = 2
    ctx.strokeRect(1, 1, 254, 254)
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = kind === 'flat-normal' ? THREE.NoColorSpace : THREE.SRGBColorSpace
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.needsUpdate = true
  return tex
}

/** Diagnostic magenta/dark-gray checker for missing material textures. */
export function makeMissingTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const ctx = c.getContext('2d')!
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? '#d946ef' : '#27272a'
      ctx.fillRect(x * 32, y * 32, 32, 32)
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.needsUpdate = true
  return tex
}
