/**
 * Zod-validated view of the .yy/.yyp parts we use, for both the older ("resourceType": "GMSprite",
 * "name") and the newer ("$GMSprite": "", "%Name") key styles. Unknown keys are ignored.
 * Contract: docs/contracts/step-6-engine.md §3.
 */
import { z } from 'zod'

import { EngineParseError } from '../errors'
import { LIMITS } from '../limits'

export type GmResource =
  | {
      type: 'sprite'
      name: string | null
      width?: number
      height?: number
      frameNames: string[]
      /** Number of frames in the file, which can exceed frameNames if some lack a name. */
      frameCount: number
      /** Frames that were not objects of the expected shape; they are skipped, not fatal. */
      framesSkipped: number
      playbackSpeedType?: number | string
      playbackSpeed?: number
      origin?: number
      xorigin?: number
      yorigin?: number
    }
  | { type: 'room'; name: string | null; width?: number; height?: number; layers: number; instances: number }
  | { type: 'object'; name: string | null; sprite: string | null; parent: string | null; events: number }
  | { type: 'project'; name: string | null; resources: Record<string, number> }
  | { type: 'other'; resourceType: string; name: string | null }

const num = z.number().optional()
const nameRef = z.object({ name: z.string().optional() }).nullable().optional()

const FrameS = z.object({
  name: z.string().optional(),
  '%Name': z.string().optional(),
  compositeImage: z.object({ FrameId: z.object({ name: z.string().optional() }).nullable().optional() }).nullable().optional(),
})
const SpriteS = z.object({
  width: num,
  height: num,
  origin: num,
  xorigin: num,
  yorigin: num,
  frames: z.array(z.unknown()).max(LIMITS.sections).optional(),
  sequence: z.object({ playbackSpeed: num, playbackSpeedType: z.unknown().optional(), xorigin: num, yorigin: num }).nullable().optional(),
})
const RoomS = z.object({
  roomSettings: z.object({ Width: num, Height: num }).nullable().optional(),
  layers: z.array(z.unknown()).optional(),
})
const ObjectS = z.object({
  spriteId: nameRef,
  parentObjectId: nameRef,
  eventList: z.array(z.unknown()).optional(),
})
const ProjectS = z.object({
  resources: z.array(z.object({ id: z.object({ path: z.string().optional() }).nullable().optional() })).max(LIMITS.sections).optional(),
})

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function parseWith<T extends z.ZodType>(schema: T, v: unknown, what: string): z.infer<T> {
  const r = schema.safeParse(v)
  if (!r.success) throw new EngineParseError('gamemaker', `invalid ${what}`)
  return r.data
}

/** Layers can nest (folders); counted iteratively. Item count is bounded by the parser already. */
function countLayers(root: unknown[]): { layers: number; instances: number } {
  let layers = 0
  let instances = 0
  const stack: unknown[][] = [root]
  while (stack.length) {
    for (const l of stack.pop()!) {
      if (!isObj(l)) continue
      layers++
      if (Array.isArray(l.instances)) instances += l.instances.length
      if (Array.isArray(l.layers)) stack.push(l.layers)
    }
  }
  return { layers, instances }
}

function resourceTypeOf(root: Record<string, unknown>): string | null {
  if (typeof root.resourceType === 'string') return root.resourceType
  for (const k of Object.keys(root)) if (k.startsWith('$GM')) return k.slice(1)
  return null
}

export function describeYy(root: unknown, ext: string): GmResource {
  if (!isObj(root)) throw new EngineParseError('gamemaker', 'not a GameMaker resource')
  let rt = resourceTypeOf(root)
  if (rt === null && ext === 'yyp') rt = 'GMProject'
  if (rt === null) throw new EngineParseError('gamemaker', 'not a GameMaker resource')
  const rawName = typeof root.name === 'string' ? root.name : typeof root['%Name'] === 'string' ? root['%Name'] : null
  const name = rawName

  switch (rt) {
    case 'GMSprite': {
      const s = parseWith(SpriteS, root, 'sprite')
      const frameNames: string[] = []
      let frameCount = 0
      let framesSkipped = 0
      for (const raw of s.frames ?? []) {
        const f = FrameS.safeParse(raw)
        if (!f.success) {
          framesSkipped++
          continue
        }
        frameCount++
        const n = f.data.compositeImage?.FrameId?.name ?? f.data.name ?? f.data['%Name']
        if (n) frameNames.push(n)
      }
      const out: GmResource = { type: 'sprite', name, frameNames, frameCount, framesSkipped }
      if (s.width !== undefined) out.width = s.width
      if (s.height !== undefined) out.height = s.height
      const speed = s.sequence?.playbackSpeed
      if (speed !== undefined) out.playbackSpeed = speed
      const speedType = s.sequence?.playbackSpeedType
      if (typeof speedType === 'number' || typeof speedType === 'string') out.playbackSpeedType = speedType
      if (s.origin !== undefined) out.origin = s.origin
      const xo = s.sequence?.xorigin ?? s.xorigin
      const yo = s.sequence?.yorigin ?? s.yorigin
      if (xo !== undefined) out.xorigin = xo
      if (yo !== undefined) out.yorigin = yo
      return out
    }
    case 'GMRoom': {
      const r = parseWith(RoomS, root, 'room')
      const out: GmResource = { type: 'room', name, layers: 0, instances: 0 }
      if (r.roomSettings?.Width !== undefined) out.width = r.roomSettings.Width
      if (r.roomSettings?.Height !== undefined) out.height = r.roomSettings.Height
      if (r.layers) Object.assign(out, countLayers(r.layers))
      return out
    }
    case 'GMObject': {
      const o = parseWith(ObjectS, root, 'object')
      return { type: 'object', name, sprite: o.spriteId?.name ?? null, parent: o.parentObjectId?.name ?? null, events: o.eventList?.length ?? 0 }
    }
    case 'GMProject': {
      const p = parseWith(ProjectS, root, 'project')
      const resources: Record<string, number> = Object.create(null) as Record<string, number>
      for (const r of p.resources ?? []) {
        const first = r.id?.path?.replace(/\\/g, '/').split('/')[0]
        const key = first && /^[A-Za-z0-9_-]{1,40}$/.test(first) ? first : 'other'
        resources[key] = (resources[key] ?? 0) + 1
      }
      return { type: 'project', name, resources: { ...resources } }
    }
    default:
      return { type: 'other', resourceType: rt.slice(0, 80), name }
  }
}
