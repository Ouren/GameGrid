/**
 * Zod-validated view of GameMaker .yy/.yyp resources across both legacy ("resourceType", "name")
 * and modern 2023+ ("$GM*", "%Name") key styles. Unknown keys are ignored; code files are never read.
 * Contract: docs/contracts/step-6-engine.md §3.
 */
import { z } from 'zod'

import { EngineParseError } from '../errors'
import { LIMITS } from '../limits'
import {
  boolOf,
  finiteNum,
  ideFolderOf,
  isObj,
  MAX_CURVE_CHANNELS,
  MAX_CURVE_POINTS,
  MAX_EVENTS,
  MAX_GLYPHS,
  MAX_PARTICLE_EMITTERS,
  MAX_PATH_POINTS,
  MAX_PROJECT_GROUPS,
  MAX_PROPERTIES,
  MAX_REFS,
  MAX_ROOM_OBJECTS,
  MAX_ROOM_ORDER,
  MAX_ROOM_VIEWS,
  MAX_SEQUENCE_TRACKS,
  MAX_SPRITE_LAYERS,
  MAX_TILESET_ANIM_FRAMES,
  MAX_TILESET_ANIMS,
  MAX_TIMELINE_MOMENTS,
  nameOf,
  parseWith,
  resourceTypeOf,
  strOf,
} from './helpers'

export { ideFolderOf, MAX_EVENTS, MAX_REFS, MAX_ROOM_OBJECTS, resourceTypeOf }

export interface GmSpriteLayer {
  name: string
  displayName?: string
  visible: boolean
  opacity: number
  blendMode?: number
}

export interface GmBbox {
  left: number
  top: number
  right: number
  bottom: number
}

export interface GmNineSlice {
  enabled: boolean
  left: number
  top: number
  right: number
  bottom: number
}

export interface GmRoomView {
  visible: boolean
  xview: number
  yview: number
  wview: number
  hview: number
}

export interface GmObjectProperty {
  name: string
  varType: number
  value?: string
}

export interface GmTilesetAnimation {
  name: string
  frames: number[]
}

export interface GmSequenceTrackInfo {
  name: string
  trackType: string
  keyframes: number
}

export interface GmFontGlyph {
  ch: number
  x: number
  y: number
  w: number
  h: number
  shift: number
  offset: number
}

export interface GmPathPoint {
  x: number
  y: number
  speed: number
}

export interface GmCurvePoint {
  x: number
  y: number
}

export interface GmCurveChannel {
  name: string
  colour: number
  points: GmCurvePoint[]
}

export type GmResource =
  | {
      type: 'sprite'
      name: string | null
      width?: number
      height?: number
      spriteType?: number
      frameNames: string[]
      /** Number of frames in the file, which can exceed frameNames if some lack a name. */
      frameCount: number
      /** Frames that were not objects of the expected shape; they are skipped, not fatal. */
      framesSkipped: number
      frameDurations?: number[]
      layers?: GmSpriteLayer[]
      playback?: number
      playbackSpeedType?: number | string
      playbackSpeed?: number
      origin?: number
      xorigin?: number
      yorigin?: number
      bboxMode?: number
      collisionKind?: number
      bbox?: GmBbox
      nineSlice?: GmNineSlice
      textureGroup?: string
      folder?: string
    }
  | {
      type: 'room'
      name: string | null
      width?: number
      height?: number
      persistent?: boolean
      parentRoom?: string | null
      parentRoomPath?: string | null
      enableViews?: boolean
      views?: GmRoomView[]
      hasCreationCode?: boolean
      layers: number
      instances: number
      layerKinds: Record<string, number>
      objectsUsed: GmRoomObject[]
      objectsTruncated: boolean
      refs: GmRef[]
      folder?: string
    }
  | {
      type: 'object'
      name: string | null
      sprite: string | null
      spritePath: string | null
      parent: string | null
      parentPath: string | null
      mask: string | null
      maskPath: string | null
      visible?: boolean
      solid?: boolean
      persistent?: boolean
      physicsObject?: boolean
      managed?: boolean
      properties?: GmObjectProperty[]
      events: number
      eventList: GmEvent[]
      refs: GmRef[]
      folder?: string
    }
  | {
      type: 'project'
      name: string | null
      resources: Record<string, number>
      ideVersion?: string
      roomOrder?: { name: string; path: string | null }[]
      textureGroups?: string[]
      audioGroups?: string[]
      includedFiles?: number
      configs?: string[]
      refs: GmRef[]
    }
  | {
      type: 'tileset'
      name: string | null
      sprite: string | null
      spritePath: string | null
      tileWidth?: number
      tileHeight?: number
      tilexoff?: number
      tileyoff?: number
      tilehsep?: number
      tilevsep?: number
      tileCount?: number
      outColumns?: number
      animationSpeed?: number
      animations?: GmTilesetAnimation[]
      autoTileSets?: number
      refs: GmRef[]
      folder?: string
    }
  | {
      type: 'sound'
      name: string | null
      soundFile: string | null
      audioGroup?: string
      sampleRate?: number
      bitRate?: number
      bitDepth?: number
      channelType?: number
      compression?: number
      volume?: number
      preload?: boolean
      duration?: number
      folder?: string
    }
  | {
      type: 'font'
      name: string | null
      fontName: string | null
      size?: number
      bold?: boolean
      italic?: boolean
      antiAlias?: number
      usesSDF?: boolean
      sdfSpread?: number
      glyphCount: number
      glyphs: GmFontGlyph[]
      glyphsTruncated: boolean
      textureGroup?: string
      folder?: string
    }
  | {
      type: 'path'
      name: string | null
      closed: boolean
      kind: number
      precision: number
      pointCount: number
      points: GmPathPoint[]
      pointsTruncated: boolean
      folder?: string
    }
  | {
      type: 'animcurve'
      name: string | null
      curveFunction: number
      channels: GmCurveChannel[]
      channelsTruncated: boolean
      folder?: string
    }
  | {
      type: 'sequence'
      name: string | null
      length?: number
      playback?: number
      playbackSpeed?: number
      playbackSpeedType?: number | string
      xorigin?: number
      yorigin?: number
      trackCount: number
      trackKinds: Record<string, number>
      tracks?: GmSequenceTrackInfo[]
      refs: GmRef[]
      folder?: string
    }
  | {
      type: 'particles'
      name: string | null
      emitterCount: number
      emitters: string[]
      drawOrder?: number
      refs: GmRef[]
      folder?: string
    }
  | {
      type: 'shader'
      name: string | null
      shaderType?: number
      folder?: string
    }
  | {
      type: 'timeline'
      name: string | null
      momentCount: number
      moments: number[]
      folder?: string
    }
  | {
      type: 'script'
      name: string | null
      isCompatibility?: boolean
      isDnD?: boolean
      folder?: string
    }
  | {
      type: 'note'
      name: string | null
      folder?: string
    }
  | {
      type: 'extension'
      name: string | null
      extensionVersion?: string
      fileCount: number
      folder?: string
    }
  | { type: 'other'; resourceType: string; name: string | null; folder?: string }

/** A room's use of one object: how many instances it places. `path` is the project-relative `.yy` of the object. */
export interface GmRoomObject {
  name: string
  path: string | null
  count: number
}
/** One object event: the numbers GameMaker writes (the event code itself lives in script files, which are never read). */
export interface GmEvent {
  type: number
  num: number
  /** The object a collision event is about. */
  collision?: string
  /** That object's project-relative path. */
  collisionPath?: string
}

export type GmRefKind =
  | 'sprite'
  | 'mask'
  | 'parent-object'
  | 'collision'
  | 'instance'
  | 'background'
  | 'tileset'
  | 'tileset-sprite'
  | 'asset-sprite'
  | 'parent-room'
  | 'path'
  | 'sequence'
  | 'sound'
  | 'particle-sprite'
  | 'room-order'

/** A reference to another resource: what it is used for, and its project-relative `.yy` path ("objects/o_a/o_a.yy"). */
export interface GmRef {
  kind: GmRefKind
  path: string
}

const num = z.number().optional()
const bool = z.boolean().optional()
const nameRef = z.object({ name: z.string().optional(), path: z.string().optional() }).nullable().optional()

const FrameS = z.object({
  name: z.string().optional(),
  '%Name': z.string().optional(),
  compositeImage: z.object({ FrameId: z.object({ name: z.string().optional() }).nullable().optional() }).nullable().optional(),
})
const SpriteS = z.object({
  width: num,
  height: num,
  type: num,
  origin: num,
  xorigin: num,
  yorigin: num,
  bboxMode: num,
  collisionKind: num,
  bbox_left: num,
  bbox_right: num,
  bbox_top: num,
  bbox_bottom: num,
  nineSlice: z
    .object({
      enabled: bool,
      left: num,
      top: num,
      right: num,
      bottom: num,
    })
    .nullable()
    .optional(),
  textureGroupId: nameRef,
  layers: z.array(z.unknown()).optional(),
  frames: z.array(z.unknown()).max(LIMITS.sections).optional(),
  sequence: z
    .object({
      playback: num,
      playbackSpeed: num,
      playbackSpeedType: z.unknown().optional(),
      xorigin: num,
      yorigin: num,
      tracks: z.array(z.unknown()).optional(),
    })
    .nullable()
    .optional(),
})
const RoomS = z.object({
  roomSettings: z.object({ Width: num, Height: num, persistent: bool }).nullable().optional(),
  viewSettings: z.object({ enableViews: bool }).nullable().optional(),
  views: z.array(z.unknown()).optional(),
  parentRoom: nameRef,
  creationCodeFile: z.string().nullable().optional(),
  layers: z.array(z.unknown()).optional(),
})
const ObjectS = z.object({
  spriteId: nameRef,
  parentObjectId: nameRef,
  spriteMaskId: nameRef,
  visible: bool,
  solid: bool,
  persistent: bool,
  physicsObject: bool,
  managed: bool,
  properties: z.array(z.unknown()).optional(),
  eventList: z.array(z.unknown()).optional(),
})
const ProjectS = z.object({
  resources: z.array(z.object({ id: z.object({ path: z.string().optional() }).nullable().optional() })).max(LIMITS.sections).optional(),
  RoomOrderNodes: z.array(z.unknown()).optional(),
  TextureGroups: z.array(z.unknown()).optional(),
  AudioGroups: z.array(z.unknown()).optional(),
  IncludedFiles: z.array(z.unknown()).optional(),
  configs: z.unknown().optional(),
})
const TilesetS = z.object({
  spriteId: nameRef,
  tileWidth: num,
  tileHeight: num,
  tilexoff: num,
  tileyoff: num,
  tilehsep: num,
  tilevsep: num,
  tile_count: num,
  out_columns: num,
  tileAnimationSpeed: num,
  tileAnimationFrames: z.array(z.unknown()).optional(),
  autoTileSets: z.array(z.unknown()).optional(),
})
const SoundS = z.object({
  soundFile: z.string().nullable().optional(),
  audioGroupId: nameRef,
  sampleRate: num,
  bitRate: num,
  bitDepth: num,
  type: num,
  compression: num,
  volume: num,
  preload: bool,
  duration: num,
})
const FontS = z.object({
  fontName: z.string().nullable().optional(),
  size: num,
  bold: bool,
  italic: bool,
  antiAlias: num,
  usesSDF: bool,
  sdfSpread: num,
  glyphs: z.unknown().optional(),
  textureGroupId: nameRef,
})
const PathS = z.object({
  closed: bool,
  kind: num,
  precision: num,
  points: z.array(z.unknown()).optional(),
})
const AnimCurveS = z.object({
  function: num,
  channels: z.array(z.unknown()).optional(),
})
const SequenceS = z.object({
  length: num,
  playback: num,
  playbackSpeed: num,
  playbackSpeedType: z.unknown().optional(),
  xorigin: num,
  yorigin: num,
  tracks: z.array(z.unknown()).optional(),
})
const ParticleSystemS = z.object({
  drawOrder: num,
  emitters: z.array(z.unknown()).optional(),
})

function addUniqueRef(map: Map<string, GmRef>, kind: GmRefKind, ref: unknown): void {
  const path = isObj(ref) && typeof ref.path === 'string' && ref.path.length > 0 ? ref.path : null
  if (path !== null && map.size < MAX_REFS) map.set(`${kind}|${path}`, { kind, path })
}

/** Extracts sprite layers (visible/opacity/blendMode) from a sprite's top-level `layers[]`. */
function parseSpriteLayers(raw: unknown[] | undefined): GmSpriteLayer[] | undefined {
  if (!raw?.length) return undefined
  const out: GmSpriteLayer[] = []
  for (const item of raw.slice(0, MAX_SPRITE_LAYERS)) {
    if (!isObj(item)) continue
    const name = nameOf(item)
    if (!name) continue
    const layer: GmSpriteLayer = {
      name,
      visible: item.visible !== false,
      opacity: typeof item.opacity === 'number' && Number.isFinite(item.opacity) ? Math.min(100, Math.max(0, item.opacity)) : 100,
    }
    const disp = strOf(item.displayName)
    if (disp) layer.displayName = disp
    const bm = finiteNum(item.blendMode)
    if (bm !== undefined) layer.blendMode = bm
    out.push(layer)
  }
  return out.length ? out : undefined
}

/** Extracts per-frame relative durations (`Length`) from the sprite's sequence frames track when non-uniform. */
function parseSpriteFrameDurations(tracks: unknown[] | undefined, frameNames: string[]): number[] | undefined {
  if (!tracks?.length || !frameNames.length) return undefined
  for (const t of tracks) {
    if (!isObj(t)) continue
    const rt = resourceTypeOf(t)
    if (rt && rt !== 'GMSpriteFramesTrack') continue
    const kfs = isObj(t.keyframes) && Array.isArray(t.keyframes.Keyframes) ? t.keyframes.Keyframes : null
    if (!kfs?.length) continue
    const byName = new Map<string, number>()
    const byOrder: number[] = []
    for (const kf of kfs.slice(0, frameNames.length * 2)) {
      if (!isObj(kf)) continue
      const len = finiteNum(kf.Length)
      const dur = len !== undefined && len > 0 ? len : 1
      byOrder.push(dur)
      const ch0 = isObj(kf.Channels) && isObj(kf.Channels['0']) ? kf.Channels['0'] : null
      const idObj = ch0 && isObj(ch0.Id) ? ch0.Id : null
      const fn = idObj && typeof idObj.name === 'string' ? idObj.name : null
      if (fn && !byName.has(fn)) byName.set(fn, dur)
    }
    const durations = frameNames.map((fn, i) => byName.get(fn) ?? byOrder[i] ?? 1)
    if (durations.some((d) => Math.abs(d - 1) > 1e-4)) return durations
    return undefined
  }
  return undefined
}

/** Layers can nest (folders); counted iteratively. Handles both `resourceType` and `$GMR*` markers. */
function countLayers(root: unknown[]): {
  layers: number
  instances: number
  layerKinds: Record<string, number>
  objectsUsed: GmRoomObject[]
  objectsTruncated: boolean
  refs: GmRef[]
} {
  let layers = 0
  let instances = 0
  const kinds: Record<string, number> = Object.create(null) as Record<string, number>
  const used = new Map<string, GmRoomObject>()
  let objectsTruncated = false
  const refs = new Map<string, GmRef>()
  const stack: unknown[][] = [root]
  while (stack.length) {
    for (const l of stack.pop()!) {
      if (!isObj(l)) continue
      layers++
      const rt = resourceTypeOf(l)
      const kind = rt ? rt.replace(/^GMR/, '').replace(/Layer$/, '') : 'Unknown'
      const key = /^[A-Za-z0-9_]{1,40}$/.test(kind) ? kind : 'Other'
      kinds[key] = (kinds[key] ?? 0) + 1
      if (rt === 'GMRBackgroundLayer') addUniqueRef(refs, 'background', l.spriteId)
      if (rt === 'GMRTileLayer') addUniqueRef(refs, 'tileset', l.tilesetId)
      if (rt === 'GMRPathLayer') addUniqueRef(refs, 'path', l.pathId)
      if (rt === 'GMRAssetLayer' && Array.isArray(l.assets)) {
        for (const asset of l.assets) {
          if (!isObj(asset)) continue
          const art = resourceTypeOf(asset)
          if (art === 'GMRSpriteGraphic' || asset.spriteId) addUniqueRef(refs, 'asset-sprite', asset.spriteId)
          if (art === 'GMRSequenceInstance' || asset.sequenceId) addUniqueRef(refs, 'sequence', asset.sequenceId)
        }
      }
      if (Array.isArray(l.instances)) {
        instances += l.instances.length
        for (const inst of l.instances) {
          const ref = isObj(inst) && isObj(inst.objectId) ? inst.objectId : null
          const name = ref && typeof ref.name === 'string' ? ref.name : null
          if (name === null) continue
          addUniqueRef(refs, 'instance', ref)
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

function parseRoomViews(raw: unknown[] | undefined): GmRoomView[] | undefined {
  if (!raw?.length) return undefined
  const out: GmRoomView[] = []
  for (const v of raw.slice(0, MAX_ROOM_VIEWS)) {
    if (!isObj(v)) continue
    const wview = finiteNum(v.wview)
    const hview = finiteNum(v.hview)
    if (wview === undefined || hview === undefined || wview <= 0 || hview <= 0) continue
    out.push({
      visible: v.visible === true,
      xview: finiteNum(v.xview) ?? 0,
      yview: finiteNum(v.yview) ?? 0,
      wview,
      hview,
    })
  }
  return out.length ? out : undefined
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

function propertiesOf(list: unknown[] | undefined): GmObjectProperty[] | undefined {
  if (!list?.length) return undefined
  const out: GmObjectProperty[] = []
  for (const p of list.slice(0, MAX_PROPERTIES)) {
    if (!isObj(p)) continue
    const name = nameOf(p)
    if (!name) continue
    const prop: GmObjectProperty = { name, varType: finiteNum(p.varType) ?? -1 }
    if (typeof p.value === 'string') prop.value = p.value
    else if (typeof p.value === 'number' || typeof p.value === 'boolean') prop.value = String(p.value)
    out.push(prop)
  }
  return out.length ? out : undefined
}

function refKindFromPath(path: string): GmRefKind | null {
  const first = path.replace(/\\/g, '/').split('/')[0]?.toLowerCase()
  if (first === 'sprites') return 'sprite'
  if (first === 'objects') return 'instance'
  if (first === 'sounds') return 'sound'
  if (first === 'sequences') return 'sequence'
  return null
}

/** Walks sequence tracks iteratively, counting track kinds and extracting asset references. */
function inspectSequenceTracks(root: unknown[]): {
  trackCount: number
  trackKinds: Record<string, number>
  tracks: GmSequenceTrackInfo[]
  refs: GmRef[]
} {
  let trackCount = 0
  const kinds: Record<string, number> = Object.create(null) as Record<string, number>
  const tracks: GmSequenceTrackInfo[] = []
  const refs = new Map<string, GmRef>()
  const stack: unknown[][] = [root]
  while (stack.length && trackCount < MAX_SEQUENCE_TRACKS) {
    for (const t of stack.pop()!) {
      if (!isObj(t) || trackCount >= MAX_SEQUENCE_TRACKS) continue
      trackCount++
      const rt = resourceTypeOf(t)
      const kind = rt ? rt.replace(/^GM/, '').replace(/Track$/, '') : 'Unknown'
      const key = /^[A-Za-z0-9_]{1,40}$/.test(kind) ? kind : 'Other'
      kinds[key] = (kinds[key] ?? 0) + 1
      const kfs = isObj(t.keyframes) && Array.isArray(t.keyframes.Keyframes) ? t.keyframes.Keyframes : null
      tracks.push({
        name: nameOf(t) ?? `track_${trackCount}`,
        trackType: key,
        keyframes: kfs ? kfs.length : 0,
      })
      if (kfs) {
        for (const kf of kfs.slice(0, 512)) {
          if (!isObj(kf) || !isObj(kf.Channels)) continue
          for (const ch of Object.values(kf.Channels)) {
            if (!isObj(ch)) continue
            const idObj = isObj(ch.Id) ? ch.Id : isObj(ch.resourceId) ? ch.resourceId : null
            if (!idObj || typeof idObj.path !== 'string') continue
            const rk = refKindFromPath(idObj.path)
            if (rk) addUniqueRef(refs, rk, idObj)
          }
        }
      }
      if (Array.isArray(t.tracks)) stack.push(t.tracks)
    }
  }
  return { trackCount, trackKinds: { ...kinds }, tracks, refs: [...refs.values()] }
}

/** Recursively collects config names from `.yyp` `configs` tree. */
function collectConfigNames(node: unknown, out: string[] = [], depth = 0): string[] {
  if (!isObj(node) || depth > 8 || out.length >= MAX_PROJECT_GROUPS) return out
  const n = strOf(node.name)
  if (n && n !== 'Default') out.push(n)
  if (Array.isArray(node.children)) {
    for (const c of node.children) collectConfigNames(c, out, depth + 1)
  }
  return out
}

export function describeYy(root: unknown, ext: string): GmResource {
  if (!isObj(root)) throw new EngineParseError('gamemaker', 'not a GameMaker resource')
  let rt = resourceTypeOf(root)
  if (rt === null && ext === 'yyp') rt = 'GMProject'
  if (rt === null) throw new EngineParseError('gamemaker', 'not a GameMaker resource')
  const name = nameOf(root)
  const folder = ideFolderOf(root)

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
      const out: Extract<GmResource, { type: 'sprite' }> = { type: 'sprite', name, frameNames, frameCount, framesSkipped }
      if (s.width !== undefined) out.width = s.width
      if (s.height !== undefined) out.height = s.height
      if (s.type !== undefined) out.spriteType = s.type
      const layers = parseSpriteLayers(s.layers)
      if (layers) out.layers = layers
      const durations = parseSpriteFrameDurations(s.sequence?.tracks, frameNames)
      if (durations) out.frameDurations = durations
      if (s.sequence?.playback !== undefined) out.playback = s.sequence.playback
      const speed = s.sequence?.playbackSpeed
      if (speed !== undefined) out.playbackSpeed = speed
      const speedType = s.sequence?.playbackSpeedType
      if (typeof speedType === 'number' || typeof speedType === 'string') out.playbackSpeedType = speedType
      if (s.origin !== undefined) out.origin = s.origin
      const xo = s.sequence?.xorigin ?? s.xorigin
      const yo = s.sequence?.yorigin ?? s.yorigin
      if (xo !== undefined) out.xorigin = xo
      if (yo !== undefined) out.yorigin = yo
      if (s.bboxMode !== undefined) out.bboxMode = s.bboxMode
      if (s.collisionKind !== undefined) out.collisionKind = s.collisionKind
      if (s.bbox_left !== undefined && s.bbox_right !== undefined && s.bbox_top !== undefined && s.bbox_bottom !== undefined) {
        out.bbox = { left: s.bbox_left, top: s.bbox_top, right: s.bbox_right, bottom: s.bbox_bottom }
      }
      if (s.nineSlice?.enabled) {
        out.nineSlice = {
          enabled: true,
          left: s.nineSlice.left ?? 0,
          top: s.nineSlice.top ?? 0,
          right: s.nineSlice.right ?? 0,
          bottom: s.nineSlice.bottom ?? 0,
        }
      }
      if (s.textureGroupId?.name) out.textureGroup = s.textureGroupId.name
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMRoom': {
      const r = parseWith(RoomS, root, 'room')
      const out: Extract<GmResource, { type: 'room' }> = {
        type: 'room',
        name,
        layers: 0,
        instances: 0,
        layerKinds: {},
        objectsUsed: [],
        objectsTruncated: false,
        refs: [],
      }
      if (folder !== undefined) out.folder = folder
      if (r.roomSettings?.Width !== undefined) out.width = r.roomSettings.Width
      if (r.roomSettings?.Height !== undefined) out.height = r.roomSettings.Height
      if (r.roomSettings?.persistent !== undefined) out.persistent = r.roomSettings.persistent
      if (r.parentRoom?.name) out.parentRoom = r.parentRoom.name
      if (r.parentRoom?.path) out.parentRoomPath = r.parentRoom.path
      if (r.viewSettings?.enableViews !== undefined) out.enableViews = r.viewSettings.enableViews
      const views = parseRoomViews(r.views)
      if (views) out.views = views
      if (typeof r.creationCodeFile === 'string' && r.creationCodeFile.trim().length > 0) out.hasCreationCode = true
      if (r.layers) Object.assign(out, countLayers(r.layers))
      if (r.parentRoom?.path && !out.refs.some((x) => x.kind === 'parent-room' && x.path === r.parentRoom!.path)) {
        out.refs.push({ kind: 'parent-room', path: r.parentRoom.path })
      }
      return out
    }
    case 'GMObject': {
      const o = parseWith(ObjectS, root, 'object')
      const out: Extract<GmResource, { type: 'object' }> = {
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
      if (o.visible !== undefined) out.visible = o.visible
      if (o.solid !== undefined) out.solid = o.solid
      if (o.persistent !== undefined) out.persistent = o.persistent
      if (o.physicsObject !== undefined) out.physicsObject = o.physicsObject
      if (o.managed !== undefined) out.managed = o.managed
      const props = propertiesOf(o.properties)
      if (props) out.properties = props
      const add = (kind: GmRefKind, path: string | null | undefined) => {
        if (path && !out.refs.some((r) => r.kind === kind && r.path === path)) out.refs.push({ kind, path })
      }
      add('sprite', o.spriteId?.path)
      add('mask', o.spriteMaskId?.path)
      add('parent-object', o.parentObjectId?.path)
      for (const ev of out.eventList) if (ev.collisionPath) add('collision', ev.collisionPath)
      if (folder !== undefined) out.folder = folder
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
      const out: Extract<GmResource, { type: 'project' }> = { type: 'project', name, resources: { ...resources }, refs: [] }
      const meta = isObj(root.MetaData) ? root.MetaData : null
      if (meta && typeof meta.IDEVersion === 'string' && /^[0-9A-Za-z._-]{1,40}$/.test(meta.IDEVersion)) out.ideVersion = meta.IDEVersion
      if (p.RoomOrderNodes?.length) {
        const roomOrder: { name: string; path: string | null }[] = []
        const seen = new Set<string>()
        for (const node of p.RoomOrderNodes.slice(0, MAX_ROOM_ORDER)) {
          const rid = isObj(node) && isObj(node.roomId) ? node.roomId : null
          const rName = rid && typeof rid.name === 'string' ? rid.name : null
          const rPath = rid && typeof rid.path === 'string' ? rid.path : null
          if (!rName) continue
          roomOrder.push({ name: rName, path: rPath })
          if (rPath && !seen.has(rPath) && out.refs.length < MAX_REFS) {
            seen.add(rPath)
            out.refs.push({ kind: 'room-order', path: rPath })
          }
        }
        if (roomOrder.length) out.roomOrder = roomOrder
      }
      if (p.TextureGroups?.length) {
        const tgs = p.TextureGroups.slice(0, MAX_PROJECT_GROUPS)
          .map((g) => (isObj(g) ? nameOf(g) : null))
          .filter((x): x is string => Boolean(x))
        if (tgs.length) out.textureGroups = tgs
      }
      if (p.AudioGroups?.length) {
        const ags = p.AudioGroups.slice(0, MAX_PROJECT_GROUPS)
          .map((g) => (isObj(g) ? nameOf(g) : null))
          .filter((x): x is string => Boolean(x))
        if (ags.length) out.audioGroups = ags
      }
      if (p.IncludedFiles?.length) out.includedFiles = p.IncludedFiles.length
      const configs = collectConfigNames(p.configs)
      if (configs.length) out.configs = configs
      return out
    }
    case 'GMTileSet': {
      const t = parseWith(TilesetS, root, 'tileset')
      const out: Extract<GmResource, { type: 'tileset' }> = {
        type: 'tileset',
        name,
        sprite: t.spriteId?.name ?? null,
        spritePath: t.spriteId?.path ?? null,
        refs: [],
      }
      if (t.spriteId?.path) out.refs.push({ kind: 'tileset-sprite', path: t.spriteId.path })
      if (t.tileWidth !== undefined) out.tileWidth = t.tileWidth
      if (t.tileHeight !== undefined) out.tileHeight = t.tileHeight
      if (t.tilexoff !== undefined) out.tilexoff = t.tilexoff
      if (t.tileyoff !== undefined) out.tileyoff = t.tileyoff
      if (t.tilehsep !== undefined) out.tilehsep = t.tilehsep
      if (t.tilevsep !== undefined) out.tilevsep = t.tilevsep
      if (t.tile_count !== undefined) out.tileCount = t.tile_count
      if (t.out_columns !== undefined) out.outColumns = t.out_columns
      if (t.tileAnimationSpeed !== undefined) out.animationSpeed = t.tileAnimationSpeed
      if (t.tileAnimationFrames?.length) {
        const anims: GmTilesetAnimation[] = []
        for (const a of t.tileAnimationFrames.slice(0, MAX_TILESET_ANIMS)) {
          if (!isObj(a) || !Array.isArray(a.frames)) continue
          const frames = a.frames.slice(0, MAX_TILESET_ANIM_FRAMES).filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0)
          if (frames.length) anims.push({ name: nameOf(a) ?? `anim_${anims.length}`, frames })
        }
        if (anims.length) out.animations = anims
      }
      if (t.autoTileSets?.length) out.autoTileSets = t.autoTileSets.length
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMSound': {
      const s = parseWith(SoundS, root, 'sound')
      const out: Extract<GmResource, { type: 'sound' }> = {
        type: 'sound',
        name,
        soundFile: strOf(s.soundFile) ?? null,
      }
      if (s.audioGroupId?.name) out.audioGroup = s.audioGroupId.name
      if (s.sampleRate !== undefined) out.sampleRate = s.sampleRate
      if (s.bitRate !== undefined) out.bitRate = s.bitRate
      if (s.bitDepth !== undefined) out.bitDepth = s.bitDepth
      if (s.type !== undefined) out.channelType = s.type
      if (s.compression !== undefined) out.compression = s.compression
      if (s.volume !== undefined) out.volume = s.volume
      if (s.preload !== undefined) out.preload = s.preload
      if (s.duration !== undefined) out.duration = s.duration
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMFont': {
      const f = parseWith(FontS, root, 'font')
      const glyphs: GmFontGlyph[] = []
      let glyphCount = 0
      let glyphsTruncated = false
      if (isObj(f.glyphs)) {
        for (const [key, val] of Object.entries(f.glyphs)) {
          if (!isObj(val)) continue
          const ch = finiteNum(val.character) ?? (/^\d+$/.test(key) ? Number(key) : undefined)
          const x = finiteNum(val.x)
          const y = finiteNum(val.y)
          const w = finiteNum(val.w)
          const h = finiteNum(val.h)
          if (ch === undefined || x === undefined || y === undefined || w === undefined || h === undefined) continue
          glyphCount++
          if (glyphs.length < MAX_GLYPHS) {
            glyphs.push({
              ch,
              x,
              y,
              w,
              h,
              shift: finiteNum(val.shift) ?? w,
              offset: finiteNum(val.offset) ?? 0,
            })
          } else {
            glyphsTruncated = true
          }
        }
      }
      const out: Extract<GmResource, { type: 'font' }> = {
        type: 'font',
        name,
        fontName: strOf(f.fontName) ?? null,
        glyphCount,
        glyphs,
        glyphsTruncated,
      }
      if (f.size !== undefined) out.size = f.size
      if (f.bold !== undefined) out.bold = f.bold
      if (f.italic !== undefined) out.italic = f.italic
      if (f.antiAlias !== undefined) out.antiAlias = f.antiAlias
      if (f.usesSDF !== undefined) out.usesSDF = f.usesSDF
      if (f.sdfSpread !== undefined) out.sdfSpread = f.sdfSpread
      if (f.textureGroupId?.name) out.textureGroup = f.textureGroupId.name
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMPath': {
      const p = parseWith(PathS, root, 'path')
      const rawPoints = p.points ?? []
      const points: GmPathPoint[] = []
      let pointCount = 0
      let pointsTruncated = false
      for (const pt of rawPoints) {
        if (!isObj(pt)) continue
        const x = finiteNum(pt.x)
        const y = finiteNum(pt.y)
        if (x === undefined || y === undefined) continue
        pointCount++
        if (points.length < MAX_PATH_POINTS) {
          points.push({ x, y, speed: finiteNum(pt.speed) ?? 100 })
        } else {
          pointsTruncated = true
        }
      }
      const out: Extract<GmResource, { type: 'path' }> = {
        type: 'path',
        name,
        closed: p.closed === true,
        kind: p.kind ?? 0,
        precision: p.precision ?? 4,
        pointCount,
        points,
        pointsTruncated,
      }
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMAnimCurve': {
      const c = parseWith(AnimCurveS, root, 'animcurve')
      const rawChannels = c.channels ?? []
      const channels: GmCurveChannel[] = []
      const channelsTruncated = rawChannels.length > MAX_CURVE_CHANNELS
      for (const ch of rawChannels.slice(0, MAX_CURVE_CHANNELS)) {
        if (!isObj(ch)) continue
        const chName = nameOf(ch) ?? `channel_${channels.length}`
        const colour = finiteNum(ch.colour) ?? 0xff0000ff
        const pts: GmCurvePoint[] = []
        if (Array.isArray(ch.points)) {
          for (const pt of ch.points.slice(0, MAX_CURVE_POINTS)) {
            if (!isObj(pt)) continue
            const x = finiteNum(pt.x)
            const y = finiteNum(pt.y)
            if (x !== undefined && y !== undefined) pts.push({ x, y })
          }
        }
        channels.push({ name: chName, colour, points: pts })
      }
      const out: Extract<GmResource, { type: 'animcurve' }> = {
        type: 'animcurve',
        name,
        curveFunction: c.function ?? 0,
        channels,
        channelsTruncated,
      }
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMSequence': {
      const s = parseWith(SequenceS, root, 'sequence')
      const { trackCount, trackKinds, tracks, refs } = inspectSequenceTracks(s.tracks ?? [])
      const out: Extract<GmResource, { type: 'sequence' }> = {
        type: 'sequence',
        name,
        trackCount,
        trackKinds,
        ...(tracks.length ? { tracks } : {}),
        refs,
      }
      if (s.length !== undefined) out.length = s.length
      if (s.playback !== undefined) out.playback = s.playback
      if (s.playbackSpeed !== undefined) out.playbackSpeed = s.playbackSpeed
      if (typeof s.playbackSpeedType === 'number' || typeof s.playbackSpeedType === 'string') out.playbackSpeedType = s.playbackSpeedType
      if (s.xorigin !== undefined) out.xorigin = s.xorigin
      if (s.yorigin !== undefined) out.yorigin = s.yorigin
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMParticleSystem': {
      const ps = parseWith(ParticleSystemS, root, 'particle system')
      const rawEmitters = ps.emitters ?? []
      const emitters: string[] = []
      const refs = new Map<string, GmRef>()
      for (const em of rawEmitters.slice(0, MAX_PARTICLE_EMITTERS)) {
        if (!isObj(em)) continue
        const n = nameOf(em)
        if (n) emitters.push(n)
        addUniqueRef(refs, 'particle-sprite', em.spriteId)
      }
      const out: Extract<GmResource, { type: 'particles' }> = {
        type: 'particles',
        name,
        emitterCount: rawEmitters.length,
        emitters,
        refs: [...refs.values()],
      }
      if (ps.drawOrder !== undefined) out.drawOrder = ps.drawOrder
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMShader': {
      const out: Extract<GmResource, { type: 'shader' }> = { type: 'shader', name }
      const st = finiteNum(root.type)
      if (st !== undefined) out.shaderType = st
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMTimeline': {
      const rawMoments = Array.isArray(root.momentList) ? root.momentList : []
      const moments: number[] = []
      for (const m of rawMoments.slice(0, MAX_TIMELINE_MOMENTS)) {
        if (!isObj(m)) continue
        const step = finiteNum(m.moment)
        if (step !== undefined) moments.push(step)
      }
      const out: Extract<GmResource, { type: 'timeline' }> = {
        type: 'timeline',
        name,
        momentCount: rawMoments.length,
        moments,
      }
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMScript': {
      const out: Extract<GmResource, { type: 'script' }> = { type: 'script', name }
      const compat = boolOf(root.isCompatibility)
      const dnd = boolOf(root.isDnD)
      if (compat !== undefined) out.isCompatibility = compat
      if (dnd !== undefined) out.isDnD = dnd
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMNote': {
      const out: Extract<GmResource, { type: 'note' }> = { type: 'note', name }
      if (folder !== undefined) out.folder = folder
      return out
    }
    case 'GMExtension': {
      const files = Array.isArray(root.files) ? root.files : []
      const out: Extract<GmResource, { type: 'extension' }> = { type: 'extension', name, fileCount: files.length }
      const ver = strOf(root.extensionVersion)
      if (ver) out.extensionVersion = ver
      if (folder !== undefined) out.folder = folder
      return out
    }
    default: {
      const other: Extract<GmResource, { type: 'other' }> = { type: 'other', resourceType: rt.slice(0, 80), name }
      if (folder !== undefined) other.folder = folder
      return other
    }
  }
}
