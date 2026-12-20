/**
 * Extracts real animation order, frame durations, playback speed, loop flags, and optional
 * AtlasTexture crop regions from a parsed Godot `SpriteFrames` `.tres` document.
 * Pure TypeScript, bounded by hard caps so untrusted files cannot exhaust memory.
 */
import type { GodotDoc, GodotValue } from './parse'
import { isGodotObj, rectRegion, refOf } from './values'

const asRecord = (v: unknown): Record<string, unknown> | null => (isGodotObj(v) ? v : null)

export const MAX_SF_ANIMATIONS = 64
export const MAX_SF_FRAMES = 1024

export interface GodotFrameRegion {
  x: number
  y: number
  w: number
  h: number
}

export interface GodotSpriteFrameEntry {
  /** ExtResource id of the underlying Texture2D. */
  extId: string
  /** Relative frame duration (Godot 4 `duration`, default 1.0). */
  duration: number
  /** Crop region when the frame uses an `AtlasTexture` sub_resource. */
  region?: GodotFrameRegion
}

export interface GodotSpriteAnimation {
  name: string
  speed: number
  loop: boolean
  frames: GodotSpriteFrameEntry[]
}

const isRef = (v: unknown): v is { ref: 'ext' | 'sub'; id: string } => refOf(v as GodotValue | undefined) !== null
const regionFromRect2 = (v: unknown): GodotFrameRegion | undefined => rectRegion(v as GodotValue | undefined)

/** Resolves a Godot frame texture reference (direct ExtResource or AtlasTexture SubResource). */
function resolveTextureRef(
  v: unknown,
  atlasSubs: Map<string, { extId: string; region?: GodotFrameRegion }>,
): { extId: string; region?: GodotFrameRegion } | null {
  if (!isRef(v)) return null
  if (v.ref === 'ext') return { extId: v.id }
  return atlasSubs.get(v.id) ?? null
}

/** Extracts ordered SpriteFrames animations from a parsed GodotDoc. */
export function extractGodotSpriteFrames(doc: GodotDoc): GodotSpriteAnimation[] {
  if (doc.resourceType !== 'SpriteFrames' || !Array.isArray(doc.spriteFramesAnimations)) return []

  // Map AtlasTexture sub_resources -> { extId, region }
  const atlasSubs = new Map<string, { extId: string; region?: GodotFrameRegion }>()
  for (const sub of doc.subResources) {
    if (sub.type !== 'AtlasTexture' || !sub.props) continue
    const atlasRef = sub.props.atlas
    if (!isRef(atlasRef) || atlasRef.ref !== 'ext') continue
    const region = regionFromRect2(sub.props.region)
    atlasSubs.set(sub.id, region ? { extId: atlasRef.id, region } : { extId: atlasRef.id })
  }

  const out: GodotSpriteAnimation[] = []
  for (const rawAnim of doc.spriteFramesAnimations.slice(0, MAX_SF_ANIMATIONS)) {
    const anim = asRecord(rawAnim)
    if (!anim) continue
    const name = typeof anim.name === 'string' && anim.name.length > 0 ? anim.name.slice(0, 128) : `anim_${out.length}`
    const rawSpeed = typeof anim.speed === 'number' && Number.isFinite(anim.speed) && anim.speed > 0 ? anim.speed : 5
    const loop = anim.loop !== false
    const rawFrames = Array.isArray(anim.frames) ? anim.frames : []
    const frames: GodotSpriteFrameEntry[] = []

    for (const rawFrame of rawFrames.slice(0, MAX_SF_FRAMES)) {
      if (isRef(rawFrame)) {
        // Godot 3 SpriteFrames format: frame entry is directly ExtResource/SubResource
        const resolved = resolveTextureRef(rawFrame, atlasSubs)
        if (resolved) frames.push({ ...resolved, duration: 1 })
      } else {
        const frameRec = asRecord(rawFrame)
        if (!frameRec) continue
        // Godot 4 SpriteFrames format: { "duration": 1.0, "texture": ExtResource("...") }
        const resolved = resolveTextureRef(frameRec.texture, atlasSubs)
        if (!resolved) continue
        const dur = typeof frameRec.duration === 'number' && Number.isFinite(frameRec.duration) && frameRec.duration > 0 ? frameRec.duration : 1
        frames.push({ ...resolved, duration: dur })
      }
    }

    if (frames.length > 0) {
      out.push({ name, speed: rawSpeed, loop, frames })
    }
  }
  return out
}
