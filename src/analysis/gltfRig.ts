// What a glTF file says about its skeleton and its clips, read from the JSON chunk only (no buffer is
// touched). It is stored with the file's analysis so a model can be matched with clips that live in
// other files (docs/architecture: animation libraries). Every list is bounded: a file over a limit keeps
// what fits and says `truncated`.

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const isIndex = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

export const RIG_LIMITS = { names: 512, nameLength: 64, clips: 64 } as const

export interface RigClip {
  name: string
  /** Seconds: the latest key time of any of its tracks. */
  length: number
  tracks: number
}

export interface RigIndex {
  /** Names of the skin's joints (every skin, once each). */
  joints: string[]
  /** Names of the nodes the clips animate, once each. */
  animated: string[]
  clips: RigClip[]
  /** The file draws something itself. */
  hasMesh: boolean
  /** Names a Godot project gave the clips (clip name to name), from the .import file beside the model. */
  godotNames?: Record<string, string>
  /** A list reached its limit. */
  truncated?: true
}

const nameOf = (node: unknown): string | null => {
  if (!isObj(node) || typeof node.name !== 'string') return null
  const name = node.name.trim().slice(0, RIG_LIMITS.nameLength)
  return name === '' ? null : name
}

/** The index, or null when the file has neither a skin nor a clip. */
export function rigIndex(json: Json): RigIndex | null {
  const nodes = arr(json.nodes)
  const skins = arr(json.skins)
  const animations = arr(json.animations)
  if (skins.length === 0 && animations.length === 0) return null
  let truncated = false

  const joints = new Set<string>()
  for (const skin of skins) {
    if (!isObj(skin)) continue
    for (const j of arr(skin.joints)) {
      const name = isIndex(j) ? nameOf(nodes[j]) : null
      if (name === null) continue
      if (joints.size >= RIG_LIMITS.names) truncated = true
      else joints.add(name)
    }
  }

  const accessors = arr(json.accessors)
  const animated = new Set<string>()
  const clips: RigClip[] = []
  for (const [i, anim] of animations.entries()) {
    if (!isObj(anim)) continue
    if (clips.length >= RIG_LIMITS.clips) {
      truncated = true
      break
    }
    const samplers = arr(anim.samplers)
    let length = 0
    for (const s of samplers) {
      const acc = isObj(s) && isIndex(s.input) ? accessors[s.input] : null
      const max = isObj(acc) && Array.isArray(acc.max) ? acc.max[0] : null
      if (typeof max === 'number' && Number.isFinite(max) && max > length) length = max
    }
    const channels = arr(anim.channels)
    for (const c of channels) {
      const target = isObj(c) && isObj(c.target) ? c.target : null
      const name = target && isIndex(target.node) ? nameOf(nodes[target.node]) : null
      if (name === null) continue
      if (animated.size >= RIG_LIMITS.names) truncated = true
      else animated.add(name)
    }
    const raw = typeof anim.name === 'string' ? anim.name.trim().slice(0, RIG_LIMITS.nameLength) : ''
    clips.push({ name: raw || `Clip ${i + 1}`, length, tracks: channels.length })
  }

  return { joints: [...joints], animated: [...animated], clips, hasMesh: arr(json.meshes).length > 0, ...(truncated ? { truncated: true as const } : {}) }
}
