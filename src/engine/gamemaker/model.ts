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
      folder?: string
    }
  | { type: 'room'; name: string | null; width?: number; height?: number; layers: number; instances: number; layerKinds: Record<string, number>; objectsUsed: GmRoomObject[]; objectsTruncated: boolean; refs: GmRef[]; folder?: string }
  | {
      type: 'object'
      name: string | null
      sprite: string | null
      spritePath: string | null
      parent: string | null
      parentPath: string | null
      mask: string | null
      maskPath: string | null
      events: number
      eventList: GmEvent[]
      refs: GmRef[]
      folder?: string
    }
  | { type: 'project'; name: string | null; resources: Record<string, number>; ideVersion?: string }
  | { type: 'other'; resourceType: string; name: string | null; folder?: string }

/** A room's use of one object: how many instances it places. `path` is the project-relative `.yy` of the object. */
export interface GmRoomObject {
  name: string
  path: string | null
  count: number
}
/** One object event: the numbers GameMaker writes (the event code itself lives in GML code files, which are never read). */
export interface GmEvent {
  type: number
  num: number
  /** The object a collision event is about. */
  collision?: string
  /** That object's project-relative path. */
  collisionPath?: string
}

/** A reference to another resource: what it is used for, and its project-relative `.yy` path ("objects/o_a/o_a.yy"). */
export interface GmRef {
  kind: 'sprite' | 'mask' | 'parent-object' | 'collision' | 'instance' | 'background' | 'tileset'
  path: string
}

export const MAX_ROOM_OBJECTS = 500
export const MAX_EVENTS = 64
export const MAX_REFS = 1000

const num = z.number().optional()
const nameRef = z.object({ name: z.string().optional(), path: z.string().optional() }).nullable().optional()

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
  spriteMaskId: nameRef,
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
function countLayers(root: unknown[]): { layers: number; instances: number; layerKinds: Record<string, number>; objectsUsed: GmRoomObject[]; objectsTruncated: boolean; refs: GmRef[] } {
  let layers = 0
  let instances = 0
  const kinds: Record<string, number> = Object.create(null) as Record<string, number>
  const used = new Map<string, GmRoomObject>()
  let objectsTruncated = false
  const refs = new Map<string, GmRef>()
  const addRef = (kind: GmRef['kind'], ref: unknown) => {
    const path = isObj(ref) && typeof ref.path === 'string' ? ref.path : null
    if (path !== null && refs.size < MAX_REFS) refs.set(`${kind}|${path}`, { kind, path })
  }
  const stack: unknown[][] = [root]
  while (stack.length) {
    for (const l of stack.pop()!) {
      if (!isObj(l)) continue
      layers++
      const kind = typeof l.resourceType === 'string' ? l.resourceType.replace(/^GMR/, '').replace(/Layer$/, '') : 'Unknown'
      const key = /^[A-Za-z0-9_]{1,40}$/.test(kind) ? kind : 'Other'
      kinds[key] = (kinds[key] ?? 0) + 1
      if (l.resourceType === 'GMRBackgroundLayer') addRef('background', l.spriteId)
      if (l.resourceType === 'GMRTileLayer') addRef('tileset', l.tilesetId)
      if (Array.isArray(l.instances)) {
        instances += l.instances.length
        for (const inst of l.instances) {
          const ref = isObj(inst) && isObj(inst.objectId) ? inst.objectId : null
          const name = ref && typeof ref.name === 'string' ? ref.name : null
          if (name === null) continue
          addRef('instance', ref)
          const e = used.get(name)
          if (e) e.count++
          else if (used.size < MAX_ROOM_OBJECTS) used.set(name, { name, path: ref && typeof ref.path === 'string' ? ref.path : null, count: 1 })
          else objectsTruncated = true
        }
      }
      if (Array.isArray(l.layers)) stack.push(l.layers)
    }
  }
  const objectsUsed = [...used.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
  return { layers, instances, layerKinds: { ...kinds }, objectsUsed, objectsTruncated, refs: [...refs.values()] }
}

/** The IDE folder a resource sits in ("Sprites/tilesets/backgrounds"), from its `parent.path` ("folders/Sprites/tilesets/backgrounds.yy"); '' at the IDE root. */
export function ideFolderOf(root: Record<string, unknown>): string | undefined {
  const parent = root.parent
  const path = isObj(parent) && typeof parent.path === 'string' ? parent.path.replace(/\\/g, '/') : null
  // A resource at the IDE root names the project file as its parent ("Game.yyp"): the root, shown as ''.
  if (path !== null && /^[A-Za-z0-9 _()-][A-Za-z0-9 ._()-]{0,120}\.yyp$/.test(path)) return ''
  if (path === null || !path.startsWith('folders/') || !path.endsWith('.yy')) return undefined
  const folder = path.slice('folders/'.length, -'.yy'.length)
  return folder && folder.length <= 400 && !folder.split('/').some((seg) => seg === '' || seg === '..' || seg === '.') ? folder : undefined
}

function eventsOf(list: unknown[] | undefined): GmEvent[] {
  const out: GmEvent[] = []
  for (const e of (list ?? []).slice(0, MAX_EVENTS)) {
    if (!isObj(e) || typeof e.eventType !== 'number' || !Number.isFinite(e.eventType)) continue
    const ev: GmEvent = { type: e.eventType, num: typeof e.eventNum === 'number' && Number.isFinite(e.eventNum) ? e.eventNum : 0 }
    if (isObj(e.collisionObjectId) && typeof e.collisionObjectId.name === 'string') ev.collision = e.collisionObjectId.name.slice(0, 200)
    if (isObj(e.collisionObjectId) && typeof e.collisionObjectId.path === 'string') ev.collisionPath = e.collisionObjectId.path
    out.push(ev)
  }
  return out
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
      const folder = ideFolderOf(root)
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMRoom': {
      const r = parseWith(RoomS, root, 'room')
      const out: GmResource = { type: 'room', name, layers: 0, instances: 0, layerKinds: {}, objectsUsed: [], objectsTruncated: false, refs: [] }
      const roomFolder = ideFolderOf(root)
      if (roomFolder !== undefined) out.folder = roomFolder
      if (r.roomSettings?.Width !== undefined) out.width = r.roomSettings.Width
      if (r.roomSettings?.Height !== undefined) out.height = r.roomSettings.Height
      if (r.layers) Object.assign(out, countLayers(r.layers))
      return out
    }
    case 'GMObject': {
      const o = parseWith(ObjectS, root, 'object')
      const out: GmResource = {
        type: 'object',
        name,
        sprite: o.spriteId?.name ?? null,
        spritePath: o.spriteId?.path ?? null,
        parent: o.parentObjectId?.name ?? null,
        parentPath: o.parentObjectId?.path ?? null,
        mask: o.spriteMaskId?.name ?? null,
        maskPath: o.spriteMaskId?.path ?? null,
        events: o.eventList?.length ?? 0,
        eventList: eventsOf(o.eventList),
        refs: [],
      }
      const add = (kind: GmRef['kind'], path: string | null | undefined) => {
        if (path && !out.refs.some((r) => r.kind === kind && r.path === path)) out.refs.push({ kind, path })
      }
      add('sprite', o.spriteId?.path)
      add('mask', o.spriteMaskId?.path)
      add('parent-object', o.parentObjectId?.path)
      for (const ev of out.eventList) if (ev.collisionPath) add('collision', ev.collisionPath)
      const objFolder = ideFolderOf(root)
      if (objFolder !== undefined) out.folder = objFolder
      return out
    }
    case 'GMProject': {
      const p = parseWith(ProjectS, root, 'project')
      const resources: Record<string, number> = Object.create(null) as Record<string, number>
      for (const r of p.resources ?? []) {
        const first = r.id?.path?.replace(/\\/g, '/').split('/')[0]
        const key = first && /^[A-Za-z0-9_-]{1,40}$/.test(first) ? first : 'other'
        resources[key] = (resources[key] ?? 0) + 1
      }
      const out: GmResource = { type: 'project', name, resources: { ...resources } }
      const meta = isObj(root.MetaData) ? root.MetaData : null
      if (meta && typeof meta.IDEVersion === 'string' && /^[0-9A-Za-z._-]{1,40}$/.test(meta.IDEVersion)) out.ideVersion = meta.IDEVersion
      return out
    }
    default:
      const other: GmResource = { type: 'other', resourceType: rt.slice(0, 80), name }
      const otherFolder = ideFolderOf(root)
      if (otherFolder !== undefined) other.folder = otherFolder
      return other
  }
}
