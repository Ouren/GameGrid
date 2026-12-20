/**
 * Shared pure Godot scene/resource value readers, duplicate-safe resource indexing,
 * and ancestor-preserving scene tree pruning. Zero `fs`, zero Payload, zero Three.js.
 */
import type { GodotExtResource, GodotSubResource, GodotValue } from './parse'

export const isGodotObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export const isFiniteNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v)

export const clampNum = (v: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, v))

export function ctorArgs(v: GodotValue | undefined, expected: string): number[] | null {
  if (!isGodotObj(v)) return null
  const r = v as Record<string, unknown>
  if (r.ctor !== expected || !Array.isArray(r.args)) return null
  return r.args.every(isFiniteNum) ? (r.args as number[]) : null
}

export function refOf(v: GodotValue | undefined): { ref: 'ext' | 'sub'; id: string } | null {
  if (!isGodotObj(v)) return null
  const r = v as Record<string, unknown>
  if ((r.ref !== 'ext' && r.ref !== 'sub') || typeof r.id !== 'string' || r.id.length === 0) return null
  return { ref: r.ref, id: r.id }
}

export function color3(v: GodotValue | undefined, opts?: { hdr?: boolean }): [number, number, number] | undefined
export function color3(v: GodotValue | undefined, fallback: [number, number, number], opts?: { hdr?: boolean }): [number, number, number]
export function color3(
  v: GodotValue | undefined,
  fallbackOrOpts?: [number, number, number] | { hdr?: boolean },
  maybeOpts?: { hdr?: boolean },
): [number, number, number] | undefined {
  const isFallback = Array.isArray(fallbackOrOpts)
  const fallback = isFallback ? fallbackOrOpts : undefined
  const opts = isFallback ? maybeOpts : fallbackOrOpts
  const max = opts?.hdr ? 100 : 1
  const c = ctorArgs(v, 'Color')
  if (!c || c.length < 3) return fallback
  return [clampNum(c[0]!, 0, max), clampNum(c[1]!, 0, max), clampNum(c[2]!, 0, max)]
}

export function color4(v: GodotValue | undefined, opts?: { hdr?: boolean }): [number, number, number, number] | undefined
export function color4(v: GodotValue | undefined, fallback: [number, number, number, number], opts?: { hdr?: boolean }): [number, number, number, number]
export function color4(
  v: GodotValue | undefined,
  fallbackOrOpts?: [number, number, number, number] | { hdr?: boolean },
  maybeOpts?: { hdr?: boolean },
): [number, number, number, number] | undefined {
  const isFallback = Array.isArray(fallbackOrOpts)
  const fallback = isFallback ? fallbackOrOpts : undefined
  const opts = isFallback ? maybeOpts : fallbackOrOpts
  const max = opts?.hdr ? 100 : 1
  const c = ctorArgs(v, 'Color')
  if (!c || c.length < 3) return fallback
  return [clampNum(c[0]!, 0, max), clampNum(c[1]!, 0, max), clampNum(c[2]!, 0, max), c.length >= 4 ? clampNum(c[3]!, 0, 1) : 1]
}

export function vec2Any(v: GodotValue | undefined, min = -1e6, max = 1e6): [number, number] | undefined {
  const a = ctorArgs(v, 'Vector2') ?? ctorArgs(v, 'Vector2i')
  if (!a || a.length < 2) return undefined
  return [clampNum(a[0]!, min, max), clampNum(a[1]!, min, max)]
}

export function vec2Pos(
  v: GodotValue | undefined,
  fallback: [number, number],
  min = 0.001,
  max = 10_000,
): [number, number] {
  return vec2Any(v, min, max) ?? fallback
}

export function vec3Any(v: GodotValue | undefined, min = -1e6, max = 1e6): [number, number, number] | undefined {
  const a = ctorArgs(v, 'Vector3') ?? ctorArgs(v, 'Vector3i')
  if (!a || a.length < 3) return undefined
  return [clampNum(a[0]!, min, max), clampNum(a[1]!, min, max), clampNum(a[2]!, min, max)]
}

export function vec3Pos(
  v: GodotValue | undefined,
  fallback: [number, number, number],
  min = 0.001,
  max = 10_000,
): [number, number, number] {
  return vec3Any(v, min, max) ?? fallback
}

export function rectRegion(v: GodotValue | undefined): { x: number; y: number; w: number; h: number } | undefined {
  const a = ctorArgs(v, 'Rect2') ?? ctorArgs(v, 'Rect2i')
  if (!a || a.length < 4) return undefined
  const [x, y, w, h] = a as [number, number, number, number]
  if (x < 0 || y < 0 || w <= 0 || h <= 0) return undefined
  return { x, y, w, h }
}

/**
 * Duplicate-safe index of `ext_resource` entries by id.
 * Any id appearing more than once is excluded so ambiguous references never resolve randomly.
 */
export function indexExtResources(list: readonly GodotExtResource[]): Map<string, GodotExtResource> {
  const out = new Map<string, GodotExtResource>()
  const dup = new Set<string>()
  for (const e of list) {
    if (dup.has(e.id)) continue
    if (out.has(e.id)) {
      out.delete(e.id)
      dup.add(e.id)
    } else {
      out.set(e.id, e)
    }
  }
  return out
}

/** First-wins index of `sub_resource` entries by id. */
export function indexSubResources(list: readonly GodotSubResource[]): Map<string, GodotSubResource> {
  const out = new Map<string, GodotSubResource>()
  for (const s of list) {
    if (!out.has(s.id)) out.set(s.id, s)
  }
  return out
}

/**
 * Keeps every node matching `isKeep` plus all of its ancestors in document order,
 * capped at `maxNodes`, and returns the compaction map from raw index -> output index.
 */
export function pruneSceneAncestors(
  count: number,
  isKeep: (idx: number) => boolean,
  rawParents: readonly number[],
  maxNodes: number,
): { keptRaw: number[]; compactIdx: Map<number, number>; truncated: boolean } {
  const keep = new Set<number>()
  for (let i = 0; i < count; i++) {
    if (!isKeep(i)) continue
    let cur = i
    const guard = new Set<number>()
    while (cur >= 0 && cur < count && !keep.has(cur) && !guard.has(cur)) {
      guard.add(cur)
      keep.add(cur)
      cur = rawParents[cur] ?? -1
    }
  }
  const sorted = [...keep].sort((a, b) => a - b)
  const truncated = sorted.length > maxNodes
  const keptRaw = truncated ? sorted.slice(0, maxNodes) : sorted
  const compactIdx = new Map<number, number>()
  keptRaw.forEach((rawIdx, compact) => compactIdx.set(rawIdx, compact))
  return { keptRaw, compactIdx, truncated }
}
