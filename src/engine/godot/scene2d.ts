/**
 * Clean-room Godot 2D / UI / TileMap `.tscn` scene tree extractor.
 * Consumes a parsed `GodotDoc` and emits a compact, bounded, JSON-safe 2D hierarchy covering
 * `Node2D`, `Sprite2D`/`Sprite`, `AnimatedSprite2D`/`AnimatedSprite`, `TileMapLayer`/`TileMap`
 * (plus inline/external `TileSet`), `Polygon2D`, `Line2D`, `CollisionShape2D`, `CollisionPolygon2D`,
 * `Camera2D`, `CanvasLayer`, and `Control` UI trees. Never touches `fs` or parses scripts.
 */
import { capText } from '../limits'
import type { GodotDoc, GodotExtResource, GodotSubResource, GodotValue } from './parse'
import {
  clampNum as clamp,
  color4,
  ctorArgs,
  indexExtResources,
  indexSubResources,
  isFiniteNum as finite,
  isGodotObj as isObj,
  pruneSceneAncestors,
  rectRegion,
  refOf,
  vec2Any,
  vec2Pos as readVec2Pos,
} from './values'

export const MAX_SCENE2D_NODES = 256
export const MAX_SCENE2D_TOTAL_NODES = 512
export const MAX_SCENE2D_NESTING_DEPTH = 4
export const MAX_SCENE2D_SUBSCENES = 32
export const MAX_SCENE2D_TILES = 2048
const MAX_POINTS = 64
const MAX_TILE_SOURCES = 32

export interface GodotScene2dTransform {
  position?: [number, number]
  rotation?: number
  scale?: [number, number]
  /** 2D affine matrix `[xx, xy, yx, yy, ox, oy]` (Godot `Transform2D`). */
  matrix?: [number, number, number, number, number, number]
}

export interface GodotScene2dRect {
  anchorLeft?: number
  anchorTop?: number
  anchorRight?: number
  anchorBottom?: number
  offsetLeft?: number
  offsetTop?: number
  offsetRight?: number
  offsetBottom?: number
  minSize?: [number, number]
}

export type GodotScene2dTexRef =
  | { kind: 'ext'; id: string; path: string; uid?: string; region?: { x: number; y: number; w: number; h: number } }
  | { kind: 'spriteframes'; id: string; path: string; uid?: string; animation?: string; frame?: number }

export type GodotScene2dShape =
  | { kind: 'rect'; size: [number, number] }
  | { kind: 'circle'; radius: number }
  | { kind: 'capsule'; radius: number; height: number }
  | { kind: 'segment'; a: [number, number]; b: [number, number] }
  | { kind: 'polygon'; points: [number, number][] }

export type GodotControlKind =
  | 'panel'
  | 'color-rect'
  | 'texture-rect'
  | 'nine-patch'
  | 'button'
  | 'label'
  | 'input'
  | 'progress'
  | 'container'
  | 'generic'

export interface GodotTileSetSourceData {
  tex?: GodotScene2dTexRef
  regionSize: [number, number]
}

export interface GodotTileSetData {
  tileSize: [number, number]
  sources: Record<number, GodotTileSetSourceData>
}

export interface GodotScene2dTileMap {
  tileSize: [number, number]
  sources?: Record<number, GodotTileSetSourceData>
  tileSetExt?: { id: string; path: string; uid?: string }
  /** `[x, y, sourceId, atlasX, atlasY]` tuples. */
  cells: [number, number, number, number, number][]
}

export interface GodotScene2dNode {
  name: string
  type?: string
  parent: number
  visible?: false
  zIndex?: number
  layer?: number
  modulate?: [number, number, number, number]
  transform?: GodotScene2dTransform
  rect?: GodotScene2dRect
  instance?: { extId: string; path: string; uid?: string }
  sprite?: {
    tex?: GodotScene2dTexRef
    hframes?: number
    vframes?: number
    frame?: number
    centered: boolean
    offset?: [number, number]
    flipH?: boolean
    flipV?: boolean
  }
  control?: {
    kind: GodotControlKind
    color?: [number, number, number, number]
    text?: string
    tex?: GodotScene2dTexRef
  }
  polygon?: {
    points: [number, number][]
    color?: [number, number, number, number]
    tex?: GodotScene2dTexRef
  }
  line?: {
    points: [number, number][]
    width: number
    color?: [number, number, number, number]
    closed?: boolean
  }
  collider?: GodotScene2dShape
  camera?: { zoom: [number, number]; offset?: [number, number] }
  tileMap?: GodotScene2dTileMap
}

export interface GodotScene2dData {
  sceneKind: '2d' | 'ui' | 'tilemap'
  nodes: GodotScene2dNode[]
  truncated?: true
}

const NODE_2D_TYPES: ReadonlySet<string> = new Set([
  'Node2D',
  'CanvasLayer',
  'CanvasGroup',
  'CharacterBody2D',
  'KinematicBody2D',
  'StaticBody2D',
  'RigidBody2D',
  'Area2D',
  'Marker2D',
  'Position2D',
  'Parallax2D',
  'ParallaxBackground',
  'ParallaxLayer',
  'Path2D',
  'PathFollow2D',
  'YSort',
  'RemoteTransform2D',
  'NavigationRegion2D',
  'LightOccluder2D',
  'PointLight2D',
  'DirectionalLight2D',
])

const SPRITE_2D_TYPES: ReadonlySet<string> = new Set(['Sprite2D', 'Sprite', 'AnimatedSprite2D', 'AnimatedSprite'])
const TILEMAP_TYPES: ReadonlySet<string> = new Set(['TileMapLayer', 'TileMap'])
const SHAPE_2D_TYPES: ReadonlySet<string> = new Set(['Polygon2D', 'Line2D', 'CollisionShape2D', 'CollisionPolygon2D'])

const CONTROL_MAP = new Map<string, GodotControlKind>([
  ['Control', 'generic'],
  ['ColorRect', 'color-rect'],
  ['TextureRect', 'texture-rect'],
  ['NinePatchRect', 'nine-patch'],
  ['Panel', 'panel'],
  ['PanelContainer', 'panel'],
  ['MarginContainer', 'container'],
  ['VBoxContainer', 'container'],
  ['HBoxContainer', 'container'],
  ['CenterContainer', 'container'],
  ['GridContainer', 'container'],
  ['ScrollContainer', 'container'],
  ['TabContainer', 'container'],
  ['SplitContainer', 'container'],
  ['HSplitContainer', 'container'],
  ['VSplitContainer', 'container'],
  ['BoxContainer', 'container'],
  ['FlowContainer', 'container'],
  ['HFlowContainer', 'container'],
  ['VFlowContainer', 'container'],
  ['AspectRatioContainer', 'container'],
  ['SubViewportContainer', 'container'],
  ['Button', 'button'],
  ['TextureButton', 'button'],
  ['CheckBox', 'button'],
  ['CheckButton', 'button'],
  ['OptionButton', 'button'],
  ['LinkButton', 'button'],
  ['MenuButton', 'button'],
  ['Label', 'label'],
  ['RichTextLabel', 'label'],
  ['LineEdit', 'input'],
  ['TextEdit', 'input'],
  ['CodeEdit', 'input'],
  ['SpinBox', 'input'],
  ['ProgressBar', 'progress'],
  ['TextureProgressBar', 'progress'],
  ['HSlider', 'progress'],
  ['VSlider', 'progress'],
  ['ColorPickerButton', 'button'],
  ['ReferenceRect', 'generic'],
])

const NODE_3D_ROOT_RE = /(?:3D|^Spatial$|^MeshInstance$|^DirectionalLight$|^OmniLight$|^SpotLight$|^Camera$|^CSG|^GridMap$|^CollisionShape$)/
const SUBSCENE_EXT = /\.(tscn|escn)$/i
const TEXTURE_EXT = /\.(png|jpe?g|webp|gif|tga|bmp|tiff?|dds|svg)$/i
const TRES_EXT = /\.tres$/i
const TILE_SOURCE_KEY = /^sources\/([0-9]{1,5})$/

const vec2Pos = (v: GodotValue | undefined, fallback: [number, number]): [number, number] =>
  readVec2Pos(v, fallback, 1, 4096)

function pointList(v: GodotValue | undefined): [number, number][] {
  if (!isObj(v)) return []
  const r = v as { ctor?: unknown; args?: unknown }
  if ((r.ctor !== 'PackedVector2Array' && r.ctor !== 'PoolVector2Array') || !Array.isArray(r.args)) return []
  const nums = r.args
  if (!nums.every(finite) || nums.length < 4) return []
  const out: [number, number][] = []
  for (let i = 0; i + 1 < nums.length && out.length < MAX_POINTS; i += 2) {
    out.push([clamp(nums[i]!, -1e5, 1e5), clamp(nums[i + 1]!, -1e5, 1e5)])
  }
  return out
}

function extractTransform2d(props: Record<string, GodotValue> | undefined): GodotScene2dTransform | undefined {
  if (!props) return undefined
  const out: GodotScene2dTransform = {}
  const mat = ctorArgs(props.transform, 'Transform2D')
  if (mat && mat.length >= 6) {
    out.matrix = mat.slice(0, 6).map((n) => clamp(n, -1e6, 1e6)) as [number, number, number, number, number, number]
    return out
  }
  const pos = vec2Any(props.position)
  if (pos) out.position = pos
  if (finite(props.rotation)) out.rotation = clamp(props.rotation, -1e4, 1e4)
  const scl = vec2Any(props.scale)
  if (scl) out.scale = scl
  return Object.keys(out).length > 0 ? out : undefined
}

function extractControlRect(props: Record<string, GodotValue> | undefined): GodotScene2dRect | undefined {
  if (!props) return undefined
  const out: GodotScene2dRect = {}
  const numOpt = (k: string): number | undefined => (finite(props[k]) ? clamp(props[k] as number, -1e5, 1e5) : undefined)
  const al = numOpt('anchor_left')
  const at = numOpt('anchor_top')
  const ar = numOpt('anchor_right')
  const ab = numOpt('anchor_bottom')
  const ol = numOpt('offset_left') ?? numOpt('margin_left')
  const ot = numOpt('offset_top') ?? numOpt('margin_top')
  const or = numOpt('offset_right') ?? numOpt('margin_right')
  const ob = numOpt('offset_bottom') ?? numOpt('margin_bottom')
  if (al !== undefined) out.anchorLeft = al
  if (at !== undefined) out.anchorTop = at
  if (ar !== undefined) out.anchorRight = ar
  if (ab !== undefined) out.anchorBottom = ab
  if (ol !== undefined) out.offsetLeft = ol
  if (ot !== undefined) out.offsetTop = ot
  if (or !== undefined) out.offsetRight = or
  if (ob !== undefined) out.offsetBottom = ob
  const minSz = vec2Any(props.custom_minimum_size)
  if (minSz && (minSz[0] > 0 || minSz[1] > 0)) out.minSize = [Math.max(0, minSz[0]), Math.max(0, minSz[1])]
  return Object.keys(out).length > 0 ? out : undefined
}

function resolveTexRef(
  v: GodotValue | undefined,
  extById: Map<string, GodotExtResource>,
  subById: Map<string, GodotSubResource>,
  regionOverride?: { x: number; y: number; w: number; h: number },
): GodotScene2dTexRef | undefined {
  const ref = refOf(v)
  if (!ref) return undefined
  if (ref.ref === 'ext') {
    const ext = extById.get(ref.id)
    if (ext && TEXTURE_EXT.test(ext.path)) {
      return {
        kind: 'ext',
        id: capText(ext.id),
        path: capText(ext.path),
        ...(ext.uid ? { uid: capText(ext.uid) } : {}),
        ...(regionOverride ? { region: regionOverride } : {}),
      }
    }
    return undefined
  }
  const sub = subById.get(ref.id)
  if (sub?.type === 'AtlasTexture') {
    const atlasRef = refOf(sub.props?.atlas)
    if (atlasRef?.ref === 'ext') {
      const ext = extById.get(atlasRef.id)
      if (ext && TEXTURE_EXT.test(ext.path)) {
        const reg = rectRegion(sub.props?.region) ?? regionOverride
        return {
          kind: 'ext',
          id: capText(ext.id),
          path: capText(ext.path),
          ...(ext.uid ? { uid: capText(ext.uid) } : {}),
          ...(reg ? { region: reg } : {}),
        }
      }
    }
  }
  return undefined
}

function extractCollider2d(type: string | undefined, props: Record<string, GodotValue> | undefined, subById: Map<string, GodotSubResource>): GodotScene2dShape | undefined {
  if (!props) return undefined
  if (type === 'CollisionPolygon2D') {
    const pts = pointList(props.polygon)
    return pts.length >= 3 ? { kind: 'polygon', points: pts } : undefined
  }
  if (type !== 'CollisionShape2D') return undefined
  const ref = refOf(props.shape)
  if (!ref || ref.ref !== 'sub') return undefined
  const sub = subById.get(ref.id)
  if (!sub) return undefined
  const p = sub.props ?? {}
  switch (sub.type) {
    case 'RectangleShape2D': {
      const sz = ctorArgs(p.size, 'Vector2')
      if (sz && sz.length >= 2) return { kind: 'rect', size: [clamp(sz[0]!, 1, 100_000), clamp(sz[1]!, 1, 100_000)] }
      const ext = ctorArgs(p.extents, 'Vector2')
      if (ext && ext.length >= 2) return { kind: 'rect', size: [clamp(ext[0]! * 2, 1, 100_000), clamp(ext[1]! * 2, 1, 100_000)] }
      return { kind: 'rect', size: [20, 20] }
    }
    case 'CircleShape2D':
      return { kind: 'circle', radius: finite(p.radius) ? clamp(p.radius, 0.5, 50_000) : 10 }
    case 'CapsuleShape2D':
      return {
        kind: 'capsule',
        radius: finite(p.radius) ? clamp(p.radius, 0.5, 50_000) : 10,
        height: finite(p.height) ? clamp(p.height, 1, 100_000) : 30,
      }
    case 'SegmentShape2D': {
      const a = vec2Any(p.a) ?? [0, 0]
      const b = vec2Any(p.b) ?? [0, 10]
      return { kind: 'segment', a, b }
    }
    default:
      return undefined
  }
}

/** Decodes Godot 4.3+ `TileMapLayer` `tile_map_data` (`PackedByteArray`: 2-byte LE version + 12-byte cells). */
export function decodeTileMapDataBytes(bytes: number[]): [number, number, number, number, number][] {
  if (bytes.length < 14) return []
  const version = (bytes[0]! & 0xff) | ((bytes[1]! & 0xff) << 8)
  if (version !== 0) return []
  const readI16 = (off: number) => {
    const u = (bytes[off]! & 0xff) | ((bytes[off + 1]! & 0xff) << 8)
    return u >= 0x8000 ? u - 0x10000 : u
  }
  const readU16 = (off: number) => (bytes[off]! & 0xff) | ((bytes[off + 1]! & 0xff) << 8)
  const cells: [number, number, number, number, number][] = []
  for (let off = 2; off + 12 <= bytes.length && cells.length < MAX_SCENE2D_TILES; off += 12) {
    const x = readI16(off)
    const y = readI16(off + 2)
    const sourceId = readU16(off + 4)
    const atlasX = readU16(off + 6)
    const atlasY = readU16(off + 8)
    cells.push([x, y, sourceId, atlasX, atlasY])
  }
  return cells
}

function extractTileSetFromProps(
  props: Record<string, GodotValue>,
  extById: Map<string, GodotExtResource>,
  subById: Map<string, GodotSubResource>,
): GodotTileSetData {
  const tileSize = vec2Pos(props.tile_size, [16, 16])
  const sources: Record<number, GodotTileSetSourceData> = {}
  let count = 0
  for (const [k, v] of Object.entries(props)) {
    if (count >= MAX_TILE_SOURCES) break
    const m = TILE_SOURCE_KEY.exec(k)
    if (!m) continue
    const srcId = Number(m[1])
    const ref = refOf(v)
    if (!ref || ref.ref !== 'sub') continue
    const sub = subById.get(ref.id)
    if (!sub || sub.type !== 'TileSetAtlasSource') continue
    const sp = sub.props ?? {}
    const tex = resolveTexRef(sp.texture, extById, subById)
    const regionSize = vec2Pos(sp.texture_region_size, tileSize)
    sources[srcId] = { ...(tex ? { tex } : {}), regionSize }
    count++
  }
  return { tileSize, sources }
}

/** Extracts tile size and atlas sources from a standalone `TileSet` `.tres` resource document. */
export function extractGodotTileSet(doc: GodotDoc): GodotTileSetData | null {
  if (doc.kind !== 'resource' || doc.resourceType !== 'TileSet') return null
  const extById = indexExtResources(doc.extResources)
  const subById = new Map<string, GodotSubResource>()
  for (const s of doc.subResources) if (!subById.has(s.id)) subById.set(s.id, s)
  return extractTileSetFromProps(doc.resourceProps ?? {}, extById, subById)
}

/**
 * Builds a bounded, pruned 2D/UI/TileMap scene representation from a parsed `.tscn` / `.escn` document.
 * Returns `null` for pure 3D scenes or empty scenes without any 2D, UI, tilemap, shape, collider, or camera nodes.
 */
export function extractGodotScene2d(doc: GodotDoc): GodotScene2dData | null {
  if (doc.kind !== 'scene' || doc.nodes.length === 0) return null

  const rootType = doc.nodes[0]?.type ?? ''
  const is3dRoot = NODE_3D_ROOT_RE.test(rootType)

  const extById = indexExtResources(doc.extResources)
  const subById = indexSubResources(doc.subResources)

  const rawParents: number[] = []
  const pathToRawIdx = new Map<string, number>()
  const extracted: (GodotScene2dNode & { meaningful: boolean; isUi: boolean; isTileMap: boolean })[] = []
  let has2dContent = false

  for (let i = 0; i < doc.nodes.length; i++) {
    const n = doc.nodes[i]!
    let parentIdx = -1
    let fullPath = ''
    if (i === 0) {
      parentIdx = -1
      fullPath = ''
    } else if (n.parent === '.' || n.parent === undefined) {
      parentIdx = 0
      fullPath = n.name
    } else {
      parentIdx = pathToRawIdx.get(n.parent) ?? 0
      fullPath = `${n.parent}/${n.name}`
    }
    rawParents.push(parentIdx)
    if (i > 0 && !pathToRawIdx.has(fullPath)) pathToRawIdx.set(fullPath, i)

    const nt = n.type ?? ''
    const isSprite = SPRITE_2D_TYPES.has(nt)
    const isTileMap = TILEMAP_TYPES.has(nt)
    const isShape = SHAPE_2D_TYPES.has(nt)
    const controlKind = CONTROL_MAP.get(nt)
    const isNode2d = NODE_2D_TYPES.has(nt)
    const isCamera2d = nt === 'Camera2D'

    const nodeOut: GodotScene2dNode & { meaningful: boolean; isUi: boolean; isTileMap: boolean } = {
      name: capText(n.name),
      ...(nt ? { type: capText(nt) } : {}),
      parent: parentIdx,
      meaningful: false,
      isUi: controlKind !== undefined,
      isTileMap,
    }

    const p = n.props ?? {}
    if (p.visible === false) nodeOut.visible = false
    if (finite(p.z_index)) nodeOut.zIndex = clamp(Math.trunc(p.z_index), -4096, 4096)
    if (finite(p.layer)) nodeOut.layer = clamp(Math.trunc(p.layer), -128, 128)
    const mod = color4(p.modulate)
    if (mod) nodeOut.modulate = mod

    const tr = extractTransform2d(p)
    if (tr) nodeOut.transform = tr

    if (n.instance !== undefined && !is3dRoot) {
      const ext = extById.get(n.instance)
      if (ext && SUBSCENE_EXT.test(ext.path)) {
        nodeOut.instance = {
          extId: capText(ext.id),
          path: capText(ext.path),
          ...(ext.uid ? { uid: capText(ext.uid) } : {}),
        }
        nodeOut.meaningful = true
      }
    }

    if (isSprite) {
      let tex: GodotScene2dTexRef | undefined
      if (nt === 'AnimatedSprite2D' || nt === 'AnimatedSprite') {
        const sfRef = refOf(p.sprite_frames)
        const animName = typeof p.animation === 'string' && p.animation.length > 0 ? capText(p.animation) : undefined
        const frameIdx = finite(p.frame) && p.frame >= 0 ? Math.trunc(p.frame) : 0
        if (sfRef?.ref === 'ext') {
          const ext = extById.get(sfRef.id)
          if (ext && TRES_EXT.test(ext.path)) {
            tex = {
              kind: 'spriteframes',
              id: capText(ext.id),
              path: capText(ext.path),
              ...(ext.uid ? { uid: capText(ext.uid) } : {}),
              ...(animName ? { animation: animName } : {}),
              frame: frameIdx,
            }
          }
        }
      } else {
        const reg = p.region_enabled === true ? rectRegion(p.region_rect) : undefined
        tex = resolveTexRef(p.texture, extById, subById, reg)
      }
      const off = vec2Any(p.offset)
      nodeOut.sprite = {
        ...(tex ? { tex } : {}),
        ...(finite(p.hframes) && p.hframes >= 1 ? { hframes: Math.min(256, Math.trunc(p.hframes)) } : {}),
        ...(finite(p.vframes) && p.vframes >= 1 ? { vframes: Math.min(256, Math.trunc(p.vframes)) } : {}),
        ...(finite(p.frame) && p.frame >= 0 ? { frame: Math.trunc(p.frame) } : {}),
        centered: p.centered !== false,
        ...(off ? { offset: off } : {}),
        ...(p.flip_h === true ? { flipH: true } : {}),
        ...(p.flip_v === true ? { flipV: true } : {}),
      }
      nodeOut.meaningful = true
      has2dContent = true
    } else if (controlKind !== undefined) {
      const rect = extractControlRect(p)
      if (rect) nodeOut.rect = rect
      const txt = typeof p.text === 'string' ? capText(p.text.slice(0, 200)) : undefined
      let color = color4(p.color)
      const styleRef = refOf(p['theme_override_styles/panel'])
      if (!color && styleRef?.ref === 'sub') {
        const sb = subById.get(styleRef.id)
        if (sb?.type === 'StyleBoxFlat') color = color4(sb.props?.bg_color)
      }
      const tex = resolveTexRef(p.texture, extById, subById)
      nodeOut.control = {
        kind: controlKind,
        ...(color ? { color } : {}),
        ...(txt !== undefined && txt.length > 0 ? { text: txt } : {}),
        ...(tex ? { tex } : {}),
      }
      nodeOut.meaningful = true
      has2dContent = true
    } else if (isTileMap) {
      const rawData = ctorArgs(p.tile_map_data, 'PackedByteArray')
      const cells = rawData ? decodeTileMapDataBytes(rawData) : []
      let tileSize: [number, number] = [16, 16]
      let sources: Record<number, GodotTileSetSourceData> | undefined
      let tileSetExt: GodotScene2dTileMap['tileSetExt']
      const tsRef = refOf(p.tile_set)
      if (tsRef?.ref === 'sub') {
        const tsSub = subById.get(tsRef.id)
        if (tsSub?.type === 'TileSet') {
          const ts = extractTileSetFromProps(tsSub.props ?? {}, extById, subById)
          tileSize = ts.tileSize
          if (Object.keys(ts.sources).length > 0) sources = ts.sources
        }
      } else if (tsRef?.ref === 'ext') {
        const ext = extById.get(tsRef.id)
        if (ext && TRES_EXT.test(ext.path)) {
          tileSetExt = {
            id: capText(ext.id),
            path: capText(ext.path),
            ...(ext.uid ? { uid: capText(ext.uid) } : {}),
          }
        }
      }
      nodeOut.tileMap = {
        tileSize,
        ...(sources ? { sources } : {}),
        ...(tileSetExt ? { tileSetExt } : {}),
        cells,
      }
      nodeOut.meaningful = true
      has2dContent = true
    } else if (nt === 'Polygon2D') {
      const pts = pointList(p.polygon)
      if (pts.length >= 3) {
        const col = color4(p.color)
        const tex = resolveTexRef(p.texture, extById, subById)
        nodeOut.polygon = {
          points: pts,
          ...(col ? { color: col } : {}),
          ...(tex ? { tex } : {}),
        }
        nodeOut.meaningful = true
        has2dContent = true
      }
    } else if (nt === 'Line2D') {
      const pts = pointList(p.points)
      if (pts.length >= 2) {
        const col = color4(p.default_color)
        nodeOut.line = {
          points: pts,
          width: finite(p.width) ? clamp(p.width, 0.5, 500) : 10,
          ...(col ? { color: col } : {}),
          ...(p.closed === true ? { closed: true } : {}),
        }
        nodeOut.meaningful = true
        has2dContent = true
      }
    } else if (isShape) {
      const shape = extractCollider2d(nt, p, subById)
      if (shape) {
        nodeOut.collider = shape
        nodeOut.meaningful = true
        has2dContent = true
      }
    } else if (isCamera2d) {
      const zm = vec2Any(p.zoom) ?? [1, 1]
      const off = vec2Any(p.offset)
      nodeOut.camera = { zoom: [Math.max(0.01, zm[0]), Math.max(0.01, zm[1])], ...(off ? { offset: off } : {}) }
      nodeOut.meaningful = true
      has2dContent = true
    } else if (isNode2d) {
      nodeOut.meaningful = true
      has2dContent = true
    }

    extracted.push(nodeOut)
  }

  // Pure 3D scenes with no explicit 2D/UI/tilemap content stay strictly 3D.
  if (is3dRoot && !has2dContent) return null
  if (!extracted.some((n) => n.meaningful)) return null

  const { keptRaw: limitedRaw, compactIdx, truncated } = pruneSceneAncestors(
    extracted.length,
    (idx) => extracted[idx]!.meaningful,
    rawParents,
    MAX_SCENE2D_NODES,
  )

  let uiCount = 0
  let tileMapCount = 0
  let nonUi2dCount = 0

  const nodes: GodotScene2dNode[] = limitedRaw.map((rawIdx, myIdx) => {
    const item = extracted[rawIdx]!
    const mappedParent = rawParents[rawIdx] !== undefined && rawParents[rawIdx]! >= 0 ? (compactIdx.get(rawParents[rawIdx]!) ?? -1) : -1
    const parent = mappedParent < myIdx ? mappedParent : -1
    if (item.isTileMap) tileMapCount++
    else if (item.isUi) uiCount++
    else if (item.sprite || item.polygon || item.line || item.collider || item.camera) nonUi2dCount++

    return {
      name: item.name,
      ...(item.type ? { type: item.type } : {}),
      parent,
      ...(item.visible === false ? { visible: false as const } : {}),
      ...(item.zIndex !== undefined ? { zIndex: item.zIndex } : {}),
      ...(item.layer !== undefined ? { layer: item.layer } : {}),
      ...(item.modulate ? { modulate: item.modulate } : {}),
      ...(item.transform ? { transform: item.transform } : {}),
      ...(item.rect ? { rect: item.rect } : {}),
      ...(item.instance ? { instance: item.instance } : {}),
      ...(item.sprite ? { sprite: item.sprite } : {}),
      ...(item.control ? { control: item.control } : {}),
      ...(item.polygon ? { polygon: item.polygon } : {}),
      ...(item.line ? { line: item.line } : {}),
      ...(item.collider ? { collider: item.collider } : {}),
      ...(item.camera ? { camera: item.camera } : {}),
      ...(item.tileMap ? { tileMap: item.tileMap } : {}),
    }
  })

  const sceneKind: GodotScene2dData['sceneKind'] =
    tileMapCount > 0 ? 'tilemap' : uiCount > 0 && uiCount >= nonUi2dCount ? 'ui' : '2d'

  return {
    sceneKind,
    nodes,
    ...(truncated ? { truncated: true } : {}),
  }
}
