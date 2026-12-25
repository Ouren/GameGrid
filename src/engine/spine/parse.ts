/**
 * Clean-room bounded Spine 2D skeleton parser (JSON and `.skel` binary header).
 * Authored strictly from public Spine export structure (no Esoteric Software proprietary runtime
 * code read or referenced). Zero external dependencies; browser-safe and Node-safe.
 */

export const MAX_SPINE_BYTES = 16 * 1024 * 1024
export const MAX_SPINE_BONES = 1024
export const MAX_SPINE_SLOTS = 1024
export const MAX_SPINE_SKINS = 128
export const MAX_SPINE_ANIMS = 512

export interface SpineBone {
  name: string
  parent: string | null
  length: number
  x: number
  y: number
  rotation: number
  scaleX: number
  scaleY: number
  color?: string
}

export interface SpineKeyframe {
  time: number
  value: number
  y?: number
}

export interface SpineBoneAnim {
  rotate: SpineKeyframe[]
  translate: SpineKeyframe[]
  scale: SpineKeyframe[]
}

export interface SpineAnimation {
  name: string
  duration: number
  bones: Record<string, SpineBoneAnim>
}

export interface SpineParsed {
  binary: boolean
  version: string
  x: number
  y: number
  width: number
  height: number
  fps?: number
  bones: SpineBone[]
  boneCount: number
  slotCount: number
  skinNames: string[]
  animations: SpineAnimation[]
  animationNames: string[]
  ikConstraints: number
  transformConstraints: number
  pathConstraints: number
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v.slice(0, 128) : undefined)

/** Quick signature check so non-Spine JSON files are skipped without full parsing. */
export function sniffSpineJsonHeader(bytes: Uint8Array): boolean {
  const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.byteLength, 4096)))
  return /"skeleton"\s*:/.test(head) && /"spine"\s*:/.test(head)
}

export function isSpineJsonObject(v: unknown): v is Json {
  if (!isObj(v)) return false
  if (!isObj(v.skeleton) || typeof v.skeleton.spine !== 'string') return false
  return Array.isArray(v.bones)
}

function parseBoneKeyframes(raw: Json): { anim: SpineBoneAnim; maxTime: number } {
  const rotate: SpineKeyframe[] = []
  const translate: SpineKeyframe[] = []
  const scale: SpineKeyframe[] = []
  let maxTime = 0

  const trackTime = (t: number) => {
    if (Number.isFinite(t) && t > maxTime) maxTime = t
  }

  if (Array.isArray(raw.rotate)) {
    for (const kf of raw.rotate.slice(0, 256)) {
      if (!isObj(kf)) continue
      const time = num(kf.time)
      trackTime(time)
      rotate.push({ time, value: num(kf.value ?? kf.angle) })
    }
  }
  if (Array.isArray(raw.translate)) {
    for (const kf of raw.translate.slice(0, 256)) {
      if (!isObj(kf)) continue
      const time = num(kf.time)
      trackTime(time)
      translate.push({ time, value: num(kf.x), y: num(kf.y) })
    }
  }
  if (Array.isArray(raw.scale)) {
    for (const kf of raw.scale.slice(0, 256)) {
      if (!isObj(kf)) continue
      const time = num(kf.time)
      trackTime(time)
      scale.push({ time, value: num(kf.x, 1), y: num(kf.y, 1) })
    }
  }
  return { anim: { rotate, translate, scale }, maxTime }
}

/** Parses a Spine JSON export buffer. Returns `null` when the JSON is not a Spine skeleton. */
export function parseSpineJson(bytes: Uint8Array): SpineParsed | null {
  if (bytes.byteLength === 0) throw new Error('Spine JSON file is empty')
  if (bytes.byteLength > MAX_SPINE_BYTES) {
    throw new Error('Spine JSON file exceeds the 16 MiB cap')
  }
  let root: unknown
  try {
    root = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return null
  }
  if (!isSpineJsonObject(root)) return null

  const skel = root.skeleton as Json
  const version = str(skel.spine) ?? 'unknown'
  const rawBones = Array.isArray(root.bones) ? root.bones : []
  const bones: SpineBone[] = []
  for (let i = 0; i < rawBones.length && bones.length < MAX_SPINE_BONES; i++) {
    const b = rawBones[i]
    if (!isObj(b)) continue
    const name = str(b.name)
    if (!name) continue
    bones.push({
      name,
      parent: str(b.parent) ?? null,
      length: Math.max(0, num(b.length)),
      x: num(b.x),
      y: num(b.y),
      rotation: num(b.rotation),
      scaleX: num(b.scaleX, 1),
      scaleY: num(b.scaleY, 1),
      color: str(b.color),
    })
  }

  const slotCount = Array.isArray(root.slots) ? Math.min(root.slots.length, MAX_SPINE_SLOTS) : 0
  const skinNames: string[] = []
  if (Array.isArray(root.skins)) {
    for (const s of root.skins.slice(0, MAX_SPINE_SKINS)) {
      if (isObj(s) && typeof s.name === 'string') skinNames.push(s.name.slice(0, 80))
    }
  } else if (isObj(root.skins)) {
    for (const name of Object.keys(root.skins).slice(0, MAX_SPINE_SKINS)) {
      skinNames.push(name.slice(0, 80))
    }
  }

  const animations: SpineAnimation[] = []
  if (isObj(root.animations)) {
    for (const [animName, animVal] of Object.entries(root.animations)) {
      if (animations.length >= MAX_SPINE_ANIMS || !isObj(animVal)) continue
      let duration = 0
      const boneAnims: Record<string, SpineBoneAnim> = Object.create(null)
      if (isObj(animVal.bones)) {
        let count = 0
        for (const [bName, bTrack] of Object.entries(animVal.bones)) {
          if (count >= MAX_SPINE_BONES) break
          if (!isObj(bTrack)) continue
          const { anim, maxTime } = parseBoneKeyframes(bTrack)
          boneAnims[bName.slice(0, 128)] = anim
          count++
          if (maxTime > duration) duration = maxTime
        }
      }
      animations.push({ name: animName.slice(0, 80), duration, bones: boneAnims })
    }
  }

  return {
    binary: false,
    version,
    x: num(skel.x),
    y: num(skel.y),
    width: Math.max(0, num(skel.width)),
    height: Math.max(0, num(skel.height)),
    fps: typeof skel.fps === 'number' && Number.isFinite(skel.fps) && skel.fps > 0 ? skel.fps : undefined,
    bones,
    boneCount: rawBones.length,
    slotCount,
    skinNames,
    animations,
    animationNames: animations.map((a) => a.name),
    ikConstraints: Array.isArray(root.ik) ? root.ik.length : 0,
    transformConstraints: Array.isArray(root.transform) ? root.transform.length : 0,
    pathConstraints: Array.isArray(root.path) ? root.path.length : 0,
  }
}

function readVarint(bytes: Uint8Array, pos: number): { value: number; next: number } | null {
  let result = 0
  let shift = 0
  let p = pos
  for (let i = 0; i < 5; i++) {
    if (p >= bytes.length) return null
    const b = bytes[p++]!
    result |= (b & 0x7f) << shift
    if ((b & 0x80) === 0) return { value: result >>> 0, next: p }
    shift += 7
  }
  return null
}

function readSpineString(bytes: Uint8Array, pos: number): { value: string; next: number } | null {
  const len = readVarint(bytes, pos)
  if (!len) return null
  if (len.value === 0) return { value: '', next: len.next }
  const count = len.value - 1
  if (count > 256 || len.next + count > bytes.length) return null
  const value = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(len.next, len.next + count))
  return { value, next: len.next + count }
}

/** Parses the header of a binary Spine `.skel` file (supports 3.x string hash and 4.x 8-byte hash). */
export function parseSpineBinaryHeader(bytes: Uint8Array): SpineParsed | null {
  if (bytes.byteLength < 16) return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  const tryAt = (verOffset: number): SpineParsed | null => {
    const verStr = readSpineString(bytes, verOffset)
    if (!verStr || !/^[2-5]\.\d+(?:\.\d+)?/.test(verStr.value)) return null
    const p = verStr.next
    // Spine 3.8+ stores x, y, width, height as big-endian float32; older 3.x omits x/y.
    let x = 0
    let y = 0
    let width = 0
    let height = 0
    if (p + 16 <= bytes.length) {
      const f0 = dv.getFloat32(p, false)
      const f1 = dv.getFloat32(p + 4, false)
      const f2 = dv.getFloat32(p + 8, false)
      const f3 = dv.getFloat32(p + 12, false)
      if ([f0, f1, f2, f3].every((n) => Number.isFinite(n) && Math.abs(n) < 1_000_000) && f2 >= 0 && f3 >= 0) {
        x = f0
        y = f1
        width = f2
        height = f3
      }
    }
    return {
      binary: true,
      version: verStr.value.slice(0, 32),
      x,
      y,
      width,
      height,
      bones: [],
      boneCount: 0,
      slotCount: 0,
      skinNames: [],
      animations: [],
      animationNames: [],
      ikConstraints: 0,
      transformConstraints: 0,
      pathConstraints: 0,
    }
  }

  // Spine 4.x: 8-byte binary hash followed by varint UTF-8 version string.
  const v4 = tryAt(8)
  if (v4) return v4
  // Spine 3.x: varint UTF-8 base64 hash string followed by version string.
  const hashStr = readSpineString(bytes, 0)
  if (hashStr) {
    const v3 = tryAt(hashStr.next)
    if (v3) return v3
  }
  return null
}
