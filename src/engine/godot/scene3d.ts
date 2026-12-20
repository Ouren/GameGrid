/**
 * Clean-room Godot 4 `.tscn` 3D scene tree extractor.
 * Consumes a parsed `GodotDoc` and emits a compact, bounded, JSON-safe 3D hierarchy of
 * instanced sub-scenes/meshes, primitive meshes, lights, inline/external PBR materials, and
 * transforms. Never touches `fs`, never parses scripts or shaders, and never imports Three.js.
 */
import { capText } from '../limits'
import {
  MAX_SCENE_MATERIALS,
  MAX_SCENE_NESTING_DEPTH,
  MAX_SCENE_NODES,
  MAX_SCENE_TOTAL_NODES,
  MAX_SCENE_TOTAL_SUBSCENES,
  type SceneEnvironment,
  type SceneLight,
  type SceneNodeTransform,
  type ScenePrimitiveMesh,
} from '../scene3d'
import { extractGodotPbrProps, extractGodotShaderProps, shaderMaterialToPbrPreview, type GodotPbrMaterialData } from './material'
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
  vec2Pos as vec2,
  vec3Any,
  vec3Pos,
} from './values'

export { MAX_SCENE_MATERIALS, MAX_SCENE_NESTING_DEPTH, MAX_SCENE_NODES, MAX_SCENE_TOTAL_NODES, MAX_SCENE_TOTAL_SUBSCENES }

export type GodotNodeTransform = SceneNodeTransform
export type GodotPrimitiveMesh = ScenePrimitiveMesh
export type GodotSceneEnvironment = SceneEnvironment
export type GodotSceneLight = SceneLight

export const MAX_MULTIMESH_INSTANCES = 64
export const MAX_GRIDMAP_CELLS = 128

export type GodotSceneMaterialRef =
  | { kind: 'sub'; id: string }
  | { kind: 'ext'; id: string; path: string; uid?: string }

export interface GodotSceneSprite3dRef {
  texture?:
    | { kind: 'ext'; id: string; path: string; uid?: string; region?: { x: number; y: number; w: number; h: number } }
    | { kind: 'spriteframes'; id: string; path: string; uid?: string; animation?: string; frame?: number }
  hframes?: number
  vframes?: number
  frame?: number
  pixelSize: number
  centered: boolean
  offset?: [number, number]
  flipH?: boolean
  flipV?: boolean
  modulate?: [number, number, number, number]
  billboard?: 'disabled' | 'enabled' | 'fixed-y'
}

export interface GodotSceneLabel3d {
  text: string
  pixelSize: number
  fontSize: number
  modulate?: [number, number, number, number]
  billboard?: 'disabled' | 'enabled' | 'fixed-y'
}

export interface GodotSceneNode {
  name: string
  type?: string
  /** Parent index in `nodes`, or `-1` for root. */
  parent: number
  visible?: false
  transform?: GodotNodeTransform
  instance?: { extId: string; path: string; uid?: string }
  primitive?: GodotPrimitiveMesh
  meshExt?: { extId: string; path: string; uid?: string }
  sprite3d?: GodotSceneSprite3dRef
  label3d?: GodotSceneLabel3d
  instances?: GodotNodeTransform[]
  collider?: true
  material?: GodotSceneMaterialRef
  surfaceMaterials?: Record<number, GodotSceneMaterialRef>
  /** Path relative to the owning instanced model/sub-scene when overriding a child mesh inside it. */
  subNodePath?: string
  light?: GodotSceneLight
}

export interface GodotScene3dData {
  nodes: GodotSceneNode[]
  subMaterials?: Record<string, GodotPbrMaterialData>
  environment?: GodotSceneEnvironment
  environmentExt?: { id: string; path: string; uid?: string }
  truncated?: true
}

const INSTANCE_EXT = /\.(glb|gltf|tscn|escn|fbx|obj|stl|ply|dae)$/i
const MESH_EXT = /\.(glb|gltf|fbx|obj|stl|ply|dae)$/i
const TRES_EXT = /\.tres$/i
const PRIMITIVE_MESH_TYPES: ReadonlySet<string> = new Set([
  'BoxMesh',
  'SphereMesh',
  'PlaneMesh',
  'QuadMesh',
  'CylinderMesh',
  'CapsuleMesh',
  'TorusMesh',
  'PrismMesh',
  'TextMesh',
  'TubeTrailMesh',
  'RibbonTrailMesh',
  'Mesh',
  'PrimitiveMesh',
])
const MATERIAL_EXT = /\.(tres|material)$/i
const TEXTURE_EXT = /\.(png|jpe?g|webp|gif|tga|bmp|tiff?|dds|svg|exr|hdr)$/i

function dim(v: GodotValue | undefined, fallback: number, min = 0.001, max = 10_000): number {
  return finite(v) ? clamp(v, min, max) : fallback
}

function extractTransform(props: Record<string, GodotValue> | undefined): GodotNodeTransform | undefined {
  if (!props) return undefined
  const out: GodotNodeTransform = {}
  const mat = ctorArgs(props.transform, 'Transform3D') ?? ctorArgs(props.transform, 'Transform')
  if (mat && mat.length >= 12) {
    out.matrix = mat.slice(0, 12).map((n) => clamp(n, -1e6, 1e6)) as GodotNodeTransform['matrix']
  } else {
    const pos = vec3Any(props.position)
    if (pos) out.position = pos
    const rot = vec3Any(props.rotation)
    if (rot) out.rotation = rot
    const quat = ctorArgs(props.quaternion, 'Quaternion')
    if (quat && quat.length >= 4) {
      out.quaternion = [clamp(quat[0]!, -1, 1), clamp(quat[1]!, -1, 1), clamp(quat[2]!, -1, 1), clamp(quat[3]!, -1, 1)]
    }
    const scl = vec3Any(props.scale)
    if (scl) out.scale = scl
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function billboardMode(v: GodotValue | undefined): 'disabled' | 'enabled' | 'fixed-y' | undefined {
  if (v === 1) return 'enabled'
  if (v === 2) return 'fixed-y'
  if (v === 0) return 'disabled'
  return undefined
}

function extractPrimitiveFromProps(type: string, p: Record<string, GodotValue>): GodotPrimitiveMesh | undefined {
  switch (type) {
    case 'BoxMesh':
      return { kind: 'box', size: vec3Pos(p.size, [1, 1, 1]) }
    case 'SphereMesh':
      return { kind: 'sphere', radius: dim(p.radius, 0.5), height: dim(p.height, 1) }
    case 'PlaneMesh':
      return { kind: 'plane', size: vec2(p.size, [2, 2]) }
    case 'QuadMesh':
      return { kind: 'quad', size: vec2(p.size, [1, 1]) }
    case 'CylinderMesh':
      return {
        kind: 'cylinder',
        topRadius: dim(p.top_radius, 0.5, 0, 10_000),
        bottomRadius: dim(p.bottom_radius, 0.5, 0, 10_000),
        height: dim(p.height, 2),
      }
    case 'CapsuleMesh':
      return { kind: 'capsule', radius: dim(p.radius, 0.5), height: dim(p.height, 2) }
    case 'TorusMesh': {
      const inner = dim(p.inner_radius, 0.5)
      const outer = Math.max(inner + 0.001, dim(p.outer_radius, 1))
      return { kind: 'torus', innerRadius: inner, outerRadius: outer }
    }
    case 'PrismMesh':
      return { kind: 'prism', size: vec3Pos(p.size, [1, 1, 1]) }
    case 'TubeTrailMesh': {
      const r = dim(p.radius, 0.5)
      const h = dim(p.section_length, 0.2) * dim(p.sections, 5, 1, 64)
      return { kind: 'cylinder', topRadius: r, bottomRadius: r, height: clamp(h, 0.01, 1000) }
    }
    case 'RibbonTrailMesh': {
      const w = dim(p.size, 1)
      const h = dim(p.section_length, 0.2) * dim(p.sections, 5, 1, 64)
      return { kind: 'quad', size: [w, clamp(h, 0.01, 1000)] }
    }
    default:
      return undefined
  }
}

function extractPrimitive(sub: GodotSubResource | undefined): GodotPrimitiveMesh | undefined {
  if (!sub) return undefined
  return extractPrimitiveFromProps(sub.type, sub.props ?? {})
}

/** Extracts a standalone Godot primitive mesh `.tres` document into a ScenePrimitiveMesh, or undefined. */
export function extractGodotPrimitiveMesh(doc: GodotDoc): GodotPrimitiveMesh | undefined {
  if (doc.kind !== 'resource' || !doc.resourceType) return undefined
  return extractPrimitiveFromProps(doc.resourceType, doc.resourceProps ?? {})
}

function extractColliderShape(sub: GodotSubResource | undefined): GodotPrimitiveMesh | undefined {
  if (!sub) return undefined
  const p = sub.props ?? {}
  switch (sub.type) {
    case 'BoxShape3D':
    case 'BoxShape': {
      const sz = ctorArgs(p.size, 'Vector3')
      if (sz && sz.length >= 3) {
        return { kind: 'box', size: [clamp(sz[0]!, 0.001, 10_000), clamp(sz[1]!, 0.001, 10_000), clamp(sz[2]!, 0.001, 10_000)] }
      }
      const ext = ctorArgs(p.extents, 'Vector3')
      if (ext && ext.length >= 3) {
        return { kind: 'box', size: [clamp(ext[0]! * 2, 0.001, 10_000), clamp(ext[1]! * 2, 0.001, 10_000), clamp(ext[2]! * 2, 0.001, 10_000)] }
      }
      return { kind: 'box', size: [1, 1, 1] }
    }
    case 'SphereShape3D':
    case 'SphereShape': {
      const r = dim(p.radius, 0.5)
      return { kind: 'sphere', radius: r, height: r * 2 }
    }
    case 'CapsuleShape3D':
    case 'CapsuleShape':
      return { kind: 'capsule', radius: dim(p.radius, 0.5), height: dim(p.height, 2) }
    case 'CylinderShape3D':
    case 'CylinderShape': {
      const r = dim(p.radius, 0.5)
      return { kind: 'cylinder', topRadius: r, bottomRadius: r, height: dim(p.height, 2) }
    }
    default:
      return undefined
  }
}

function extractCsgPrimitive(type: string | undefined, props: Record<string, GodotValue> | undefined): GodotPrimitiveMesh | undefined {
  if (!type || !props) return undefined
  switch (type) {
    case 'CSGBox3D':
    case 'CSGBox':
      return { kind: 'box', size: vec3Pos(props.size, [1, 1, 1]) }
    case 'CSGSphere3D':
    case 'CSGSphere': {
      const r = dim(props.radius, 0.5)
      return { kind: 'sphere', radius: r, height: r * 2 }
    }
    case 'CSGCylinder3D':
    case 'CSGCylinder': {
      const r = dim(props.radius, 0.5)
      return {
        kind: 'cylinder',
        topRadius: props.cone === true ? 0 : r,
        bottomRadius: r,
        height: dim(props.height, 2),
      }
    }
    case 'CSGTorus3D':
    case 'CSGTorus': {
      const inner = dim(props.inner_radius, 0.5)
      const outer = Math.max(inner + 0.001, dim(props.outer_radius, 1))
      return { kind: 'torus', innerRadius: inner, outerRadius: outer }
    }
    case 'CSGPolygon3D':
    case 'CSGPolygon': {
      const depth = dim(props.depth, 1)
      const pts: [number, number][] = []
      const rawPoly = props.polygon
      if (isObj(rawPoly) && Array.isArray((rawPoly as { args?: unknown }).args)) {
        const args = (rawPoly as { args: unknown[] }).args
        if (args.every(finite) && args.length >= 6) {
          for (let i = 0; i + 1 < args.length && pts.length < 32; i += 2) {
            pts.push([clamp(args[i]!, -1000, 1000), clamp(args[i + 1]!, -1000, 1000)])
          }
        } else {
          for (const item of args.slice(0, 32)) {
            const v = ctorArgs(item as GodotValue, 'Vector2')
            if (v && v.length >= 2) pts.push([clamp(v[0]!, -1000, 1000), clamp(v[1]!, -1000, 1000)])
          }
        }
      }
      if (pts.length >= 3) return { kind: 'polygon', points: pts, depth }
      return { kind: 'prism', size: [1, 1, depth] }
    }
    default:
      return undefined
  }
}

function extractEnvironmentProps(
  p: Record<string, GodotValue>,
  subById: Map<string, GodotSubResource>,
): GodotSceneEnvironment | undefined {
  const out: GodotSceneEnvironment = {}
  const bg = ctorArgs(p.background_color, 'Color')
  if (bg && bg.length >= 3) {
    out.backgroundColor = [clamp(bg[0]!, 0, 1), clamp(bg[1]!, 0, 1), clamp(bg[2]!, 0, 1)]
  }
  const amb = ctorArgs(p.ambient_light_color, 'Color')
  if (amb && amb.length >= 3) {
    out.ambientColor = [clamp(amb[0]!, 0, 1), clamp(amb[1]!, 0, 1), clamp(amb[2]!, 0, 1)]
  }
  if (finite(p.ambient_light_energy)) {
    out.ambientEnergy = clamp(p.ambient_light_energy, 0, 8)
  }
  const skyRef = refOf(p.sky)
  if (skyRef?.ref === 'sub') {
    const skySub = subById.get(skyRef.id)
    const skyMatRef = refOf(skySub?.props?.sky_material)
    if (skyMatRef?.ref === 'sub') {
      const skyMat = subById.get(skyMatRef.id)
      if (skyMat && (skyMat.type === 'ProceduralSkyMaterial' || skyMat.type === 'PhysicalSkyMaterial')) {
        const sp = skyMat.props ?? {}
        const top = ctorArgs(sp.sky_top_color, 'Color')
        if (top && top.length >= 3) {
          out.skyTopColor = [clamp(top[0]!, 0, 1), clamp(top[1]!, 0, 1), clamp(top[2]!, 0, 1)]
        }
        const hor = ctorArgs(sp.sky_horizon_color, 'Color')
        if (hor && hor.length >= 3) {
          out.skyHorizonColor = [clamp(hor[0]!, 0, 1), clamp(hor[1]!, 0, 1), clamp(hor[2]!, 0, 1)]
        }
      }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function extractEnvironment(sub: GodotSubResource | undefined, subById: Map<string, GodotSubResource>): GodotSceneEnvironment | undefined {
  if (!sub || sub.type !== 'Environment') return undefined
  return extractEnvironmentProps(sub.props ?? {}, subById)
}

/** Extracts Environment properties from a standalone `Environment` `.tres` resource document. */
export function extractGodotEnvironment(doc: GodotDoc): GodotSceneEnvironment | undefined {
  if (doc.kind !== 'resource' || doc.resourceType !== 'Environment') return undefined
  const subById = new Map<string, GodotSubResource>()
  for (const s of doc.subResources) if (!subById.has(s.id)) subById.set(s.id, s)
  return extractEnvironmentProps(doc.resourceProps ?? {}, subById)
}

function extractLight(type: string | undefined, props: Record<string, GodotValue> | undefined): GodotSceneLight | undefined {
  const isDir = type === 'DirectionalLight3D' || type === 'DirectionalLight'
  const isOmni = type === 'OmniLight3D' || type === 'OmniLight'
  const isSpot = type === 'SpotLight3D' || type === 'SpotLight'
  if (!isDir && !isOmni && !isSpot) return undefined
  const p = props ?? {}
  const c = ctorArgs(p.light_color, 'Color')
  const color: [number, number, number] = c && c.length >= 3 ? [clamp(c[0]!, 0, 1), clamp(c[1]!, 0, 1), clamp(c[2]!, 0, 1)] : [1, 1, 1]
  const energy = finite(p.light_energy) ? clamp(p.light_energy, 0, 16) : 1
  const shadow = p.shadow_enabled === true ? true : undefined
  if (isDir) {
    return { kind: 'directional', color, energy, ...(shadow ? { shadow } : {}) }
  }
  if (isOmni) {
    return {
      kind: 'omni',
      color,
      energy,
      range: finite(p.omni_range) ? clamp(p.omni_range, 0.1, 1000) : 5,
      ...(shadow ? { shadow } : {}),
    }
  }
  return {
    kind: 'spot',
    color,
    energy,
    range: finite(p.spot_range) ? clamp(p.spot_range, 0.1, 1000) : 5,
    spotAngle: finite(p.spot_angle) ? clamp(p.spot_angle, 1, 179) : 45,
    ...(shadow ? { shadow } : {}),
  }
}

function extractSprite3d(
  type: string | undefined,
  props: Record<string, GodotValue> | undefined,
  extById: Map<string, GodotExtResource>,
  subById: Map<string, GodotSubResource>,
): GodotSceneSprite3dRef | undefined {
  if (type !== 'Sprite3D' && type !== 'AnimatedSprite3D') return undefined
  const p = props ?? {}
  const out: GodotSceneSprite3dRef = {
    pixelSize: dim(p.pixel_size, 0.01, 0.0001, 10),
    centered: p.centered !== false,
  }
  if (type === 'Sprite3D') {
    const texRef = refOf(p.texture)
    if (texRef?.ref === 'ext') {
      const ext = extById.get(texRef.id)
      if (ext && TEXTURE_EXT.test(ext.path)) {
        out.texture = {
          kind: 'ext',
          id: capText(ext.id),
          path: capText(ext.path),
          ...(ext.uid ? { uid: capText(ext.uid) } : {}),
          ...(p.region_enabled === true ? (() => { const r = rectRegion(p.region_rect); return r ? { region: r } : {} })() : {}),
        }
      }
    } else if (texRef?.ref === 'sub') {
      const sub = subById.get(texRef.id)
      if (sub?.type === 'AtlasTexture') {
        const atlasRef = refOf(sub.props?.atlas)
        if (atlasRef?.ref === 'ext') {
          const ext = extById.get(atlasRef.id)
          if (ext && TEXTURE_EXT.test(ext.path)) {
            const region = rectRegion(sub.props?.region)
            out.texture = {
              kind: 'ext',
              id: capText(ext.id),
              path: capText(ext.path),
              ...(ext.uid ? { uid: capText(ext.uid) } : {}),
              ...(region ? { region } : {}),
            }
          }
        }
      }
    }
    if (finite(p.hframes) && p.hframes >= 1) out.hframes = Math.min(256, Math.trunc(p.hframes))
    if (finite(p.vframes) && p.vframes >= 1) out.vframes = Math.min(256, Math.trunc(p.vframes))
    if (finite(p.frame) && p.frame >= 0) out.frame = Math.trunc(p.frame)
  } else {
    const sfRef = refOf(p.sprite_frames)
    const animName = typeof p.animation === 'string' && p.animation.length > 0 ? capText(p.animation) : undefined
    const frameIdx = finite(p.frame) && p.frame >= 0 ? Math.trunc(p.frame) : 0
    if (sfRef?.ref === 'ext') {
      const ext = extById.get(sfRef.id)
      if (ext && TRES_EXT.test(ext.path)) {
        out.texture = {
          kind: 'spriteframes',
          id: capText(ext.id),
          path: capText(ext.path),
          ...(ext.uid ? { uid: capText(ext.uid) } : {}),
          ...(animName ? { animation: animName } : {}),
          frame: frameIdx,
        }
      }
    }
  }
  const off = ctorArgs(p.offset, 'Vector2') ?? ctorArgs(p.offset, 'Vector2i')
  if (off && off.length >= 2) out.offset = [clamp(off[0]!, -10000, 10000), clamp(off[1]!, -10000, 10000)]
  if (p.flip_h === true) out.flipH = true
  if (p.flip_v === true) out.flipV = true
  const mod = color4(p.modulate)
  if (mod) out.modulate = mod
  const bb = billboardMode(p.billboard)
  if (bb && bb !== 'disabled') out.billboard = bb
  return out
}

function extractMultiMeshTransforms(sub: GodotSubResource): GodotNodeTransform[] {
  const p = sub.props ?? {}
  if (p.transform_format === 0) return []
  const buf = ctorArgs(p.buffer, 'PackedFloat32Array')
  const rawArr = buf ?? ctorArgs(p.transform_array, 'PackedFloat32Array')
  if (!rawArr || rawArr.length < 12) return []
  const stride = buf ? 12 + (p.use_colors === true ? 4 : 0) + (p.use_custom_data === true ? 4 : 0) : 12
  const out: GodotNodeTransform[] = []
  for (let i = 0; i + 12 <= rawArr.length && out.length < MAX_MULTIMESH_INSTANCES; i += stride) {
    const matrix = buf
      ? ([
          rawArr[i + 0]!, rawArr[i + 1]!, rawArr[i + 2]!,
          rawArr[i + 4]!, rawArr[i + 5]!, rawArr[i + 6]!,
          rawArr[i + 8]!, rawArr[i + 9]!, rawArr[i + 10]!,
          rawArr[i + 3]!, rawArr[i + 7]!, rawArr[i + 11]!,
        ].map((n) => clamp(n, -1e6, 1e6)) as GodotNodeTransform['matrix'])
      : (rawArr.slice(i, i + 12).map((n) => clamp(n, -1e6, 1e6)) as GodotNodeTransform['matrix'])
    out.push({ matrix })
  }
  return out
}

function extractGridMapCells(props: Record<string, GodotValue> | undefined): { cellSize: [number, number, number]; instances: GodotNodeTransform[] } | null {
  if (!props) return null
  const data = isObj(props.data) ? (props.data as Record<string, GodotValue>) : null
  const cells = data ? (ctorArgs(data.cells, 'PackedInt32Array') ?? ctorArgs(data.cells, 'PoolIntArray')) : null
  if (!cells || cells.length < 3) return null
  const cellSize = vec3Pos(props.cell_size, [2, 2, 2])
  const [sx, sy, sz] = cellSize
  const instances: GodotNodeTransform[] = []
  for (let i = 0; i + 2 < cells.length && instances.length < MAX_GRIDMAP_CELLS; i += 3) {
    const c0 = cells[i]! | 0
    const c1 = cells[i + 1]! | 0
    const c2 = cells[i + 2]! | 0
    const item = c2 & 0xffff
    if (item === 0xffff) continue
    const x = (c0 << 16) >> 16
    const y = c0 >> 16
    const z = (c1 << 16) >> 16
    instances.push({ position: [(x + 0.5) * sx, (y + 0.5) * sy, (z + 0.5) * sz] })
  }
  return instances.length > 0 ? { cellSize, instances } : null
}

const SURFACE_MAT_KEY = /^(?:surface_material_override|material)\/([0-9]|[12][0-9]|3[01])$/

function toSceneMaterialRef(
  cand: GodotValue | undefined,
  extById: Map<string, GodotExtResource>,
  subById: Map<string, GodotSubResource>,
): GodotSceneMaterialRef | undefined {
  const ref = refOf(cand)
  if (!ref) return undefined
  if (ref.ref === 'sub') {
    const sub = subById.get(ref.id)
    if (sub && (sub.type === 'StandardMaterial3D' || sub.type === 'SpatialMaterial' || sub.type === 'ORMMaterial3D' || sub.type === 'ShaderMaterial')) {
      return { kind: 'sub', id: capText(sub.id) }
    }
  } else {
    const ext = extById.get(ref.id)
    if (ext && MATERIAL_EXT.test(ext.path)) {
      return {
        kind: 'ext',
        id: capText(ext.id),
        path: capText(ext.path),
        ...(ext.uid ? { uid: capText(ext.uid) } : {}),
      }
    }
  }
  return undefined
}

function resolveNodeMaterials(
  nodeProps: Record<string, GodotValue> | undefined,
  meshSub: GodotSubResource | undefined,
  extById: Map<string, GodotExtResource>,
  subById: Map<string, GodotSubResource>,
  preferSingleSlot0AsMaterial: boolean,
): { material?: GodotSceneMaterialRef; surfaceMaterials?: Record<number, GodotSceneMaterialRef> } {
  const overrideMat = toSceneMaterialRef(nodeProps?.material_override, extById, subById)
  if (overrideMat) return { material: overrideMat }

  const surfaceMaterials: Record<number, GodotSceneMaterialRef> = {}
  if (nodeProps) {
    // Prefer surface_material_override/<N> over material/<N> at the same surface index.
    for (const prefix of ['surface_material_override/', 'material/'] as const) {
      for (const [k, v] of Object.entries(nodeProps)) {
        if (!k.startsWith(prefix)) continue
        const m = SURFACE_MAT_KEY.exec(k)
        if (!m) continue
        const idx = Number(m[1])
        if (idx in surfaceMaterials) continue
        const ref = toSceneMaterialRef(v, extById, subById)
        if (ref) surfaceMaterials[idx] = ref
      }
    }
  }

  const surfKeys = Object.keys(surfaceMaterials)
  if (surfKeys.length > 0) {
    if (preferSingleSlot0AsMaterial && surfKeys.length === 1 && surfaceMaterials[0]) {
      return { material: surfaceMaterials[0] }
    }
    return { surfaceMaterials }
  }

  const fallbackMat =
    toSceneMaterialRef(nodeProps?.material, extById, subById) ??
    toSceneMaterialRef(meshSub?.props?.material, extById, subById)
  return fallbackMat ? { material: fallbackMat } : {}
}

/**
 * Builds a bounded, pruned 3D scene representation from a parsed `.tscn` document.
 * Returns `null` when the scene has no 3D meshes or instanced sub-scenes (e.g. pure 2D/UI scenes).
 */
export function extractGodotScene3d(doc: GodotDoc): GodotScene3dData | null {
  if (doc.kind !== 'scene' || doc.nodes.length === 0) return null

  const extById = indexExtResources(doc.extResources)
  const subById = indexSubResources(doc.subResources)

  const rawParents: number[] = []
  const rawUnmatchedSuffix: string[] = []
  const pathToRawIdx = new Map<string, number>()
  const extracted: (GodotSceneNode & { renderable: boolean; hasGeometry: boolean })[] = []
  let environment: GodotSceneEnvironment | undefined
  let environmentExt: GodotScene3dData['environmentExt']

  for (let i = 0; i < doc.nodes.length; i++) {
    const n = doc.nodes[i]!
    let parentIdx = -1
    let fullPath = ''
    let unmatchedSuffix = ''
    if (i === 0) {
      parentIdx = -1
      fullPath = ''
    } else if (n.parent === '.' || n.parent === undefined) {
      parentIdx = 0
      fullPath = n.name
    } else {
      const exact = pathToRawIdx.get(n.parent)
      if (exact !== undefined) {
        parentIdx = exact
      } else {
        const segs = n.parent.split('/')
        let foundIdx = 0
        let cutAt = 0
        for (let k = segs.length - 1; k >= 1; k--) {
          const prefix = segs.slice(0, k).join('/')
          const hit = pathToRawIdx.get(prefix)
          if (hit !== undefined) {
            foundIdx = hit
            cutAt = k
            break
          }
        }
        parentIdx = foundIdx
        unmatchedSuffix = segs.slice(cutAt).join('/')
      }
      fullPath = `${n.parent}/${n.name}`
    }
    rawParents.push(parentIdx)
    rawUnmatchedSuffix.push(unmatchedSuffix)
    if (i > 0 && !pathToRawIdx.has(fullPath)) pathToRawIdx.set(fullPath, i)

    const nodeOut: GodotSceneNode & { renderable: boolean; hasGeometry: boolean } = {
      name: capText(n.name),
      ...(n.type ? { type: capText(n.type) } : {}),
      parent: parentIdx,
      renderable: false,
      hasGeometry: false,
    }

    if (n.props?.visible === false) nodeOut.visible = false
    const transform = extractTransform(n.props)
    if (transform) nodeOut.transform = transform

    if (n.instance !== undefined) {
      const ext = extById.get(n.instance)
      if (ext && INSTANCE_EXT.test(ext.path)) {
        nodeOut.instance = {
          extId: capText(ext.id),
          path: capText(ext.path),
          ...(ext.uid ? { uid: capText(ext.uid) } : {}),
        }
        nodeOut.renderable = true
        nodeOut.hasGeometry = true
      }
    }

    const meshRef = refOf(n.props?.mesh)
    let meshSub: GodotSubResource | undefined
    if (meshRef?.ref === 'sub') {
      meshSub = subById.get(meshRef.id)
      if (meshSub?.type === 'TextMesh') {
        const txt = typeof meshSub.props?.text === 'string' && meshSub.props.text.length > 0 ? capText(meshSub.props.text.slice(0, 160)) : 'Text'
        nodeOut.label3d = { text: txt, pixelSize: 0.01, fontSize: 32 }
        nodeOut.renderable = true
        nodeOut.hasGeometry = true
      } else {
        const prim = extractPrimitive(meshSub)
        if (prim) {
          nodeOut.primitive = prim
          nodeOut.renderable = true
          nodeOut.hasGeometry = true
        }
      }
    } else if (meshRef?.ref === 'ext') {
      const ext = extById.get(meshRef.id)
      const isTresPrim = Boolean(ext && TRES_EXT.test(ext.path) && (PRIMITIVE_MESH_TYPES.has(ext.type) || !ext.type))
      if (ext && (MESH_EXT.test(ext.path) || isTresPrim)) {
        nodeOut.meshExt = {
          extId: capText(ext.id),
          path: capText(ext.path),
          ...(ext.uid ? { uid: capText(ext.uid) } : {}),
        }
        nodeOut.renderable = true
        nodeOut.hasGeometry = true
      }
    } else {
      const csg = extractCsgPrimitive(n.type, n.props)
      if (csg) {
        nodeOut.primitive = csg
        if (n.props?.operation === 2) nodeOut.collider = true
        nodeOut.renderable = true
        nodeOut.hasGeometry = true
      }
    }

    if (!nodeOut.hasGeometry && (n.type === 'Sprite3D' || n.type === 'AnimatedSprite3D')) {
      const spr = extractSprite3d(n.type, n.props, extById, subById)
      if (spr) {
        nodeOut.sprite3d = spr
        nodeOut.renderable = true
        nodeOut.hasGeometry = true
      }
    } else if (!nodeOut.hasGeometry && n.type === 'Label3D') {
      const txt = typeof n.props?.text === 'string' ? capText(n.props.text.slice(0, 160)) : ''
      const mod = color4(n.props?.modulate)
      const bb = billboardMode(n.props?.billboard)
      nodeOut.label3d = {
        text: txt || 'Label3D',
        pixelSize: dim(n.props?.pixel_size, 0.005, 0.0001, 10),
        fontSize: finite(n.props?.font_size) ? clamp(Math.trunc(n.props.font_size), 6, 256) : 32,
        ...(mod ? { modulate: mod } : {}),
        ...(bb && bb !== 'disabled' ? { billboard: bb } : {}),
      }
      nodeOut.renderable = true
      nodeOut.hasGeometry = true
    } else if (!nodeOut.hasGeometry && n.type === 'Decal') {
      nodeOut.primitive = { kind: 'box', size: vec3Pos(n.props?.size, [2, 2, 2]) }
      nodeOut.collider = true
      nodeOut.renderable = true
      nodeOut.hasGeometry = true
    } else if (!nodeOut.hasGeometry && (n.type === 'MultiMeshInstance3D' || n.type === 'MultiMeshInstance')) {
      const mmRef = refOf(n.props?.multimesh)
      const mmSub = mmRef?.ref === 'sub' ? subById.get(mmRef.id) : undefined
      if (mmSub?.type === 'MultiMesh') {
        const innerMeshRef = refOf(mmSub.props?.mesh)
        if (innerMeshRef?.ref === 'sub') {
          const innerSub = subById.get(innerMeshRef.id)
          const prim = extractPrimitive(innerSub)
          if (prim) {
            nodeOut.primitive = prim
            meshSub = innerSub
          }
        } else if (innerMeshRef?.ref === 'ext') {
          const ext = extById.get(innerMeshRef.id)
          const isTresPrim = Boolean(ext && TRES_EXT.test(ext.path) && (PRIMITIVE_MESH_TYPES.has(ext.type) || !ext.type))
          if (ext && (MESH_EXT.test(ext.path) || isTresPrim)) {
            nodeOut.meshExt = {
              extId: capText(ext.id),
              path: capText(ext.path),
              ...(ext.uid ? { uid: capText(ext.uid) } : {}),
            }
          }
        }
        if (nodeOut.primitive || nodeOut.meshExt) {
          const insts = extractMultiMeshTransforms(mmSub)
          if (insts.length > 0) nodeOut.instances = insts
          nodeOut.renderable = true
          nodeOut.hasGeometry = true
        }
      }
    } else if (!nodeOut.hasGeometry && n.type === 'GridMap') {
      const gm = extractGridMapCells(n.props)
      if (gm) {
        nodeOut.primitive = { kind: 'box', size: gm.cellSize }
        nodeOut.instances = gm.instances
        nodeOut.renderable = true
        nodeOut.hasGeometry = true
      }
    } else if (!nodeOut.hasGeometry && (n.type === 'CollisionShape3D' || n.type === 'CollisionShape')) {
      const shapeRef = refOf(n.props?.shape)
      if (shapeRef?.ref === 'sub') {
        const shapePrim = extractColliderShape(subById.get(shapeRef.id))
        if (shapePrim) {
          nodeOut.primitive = shapePrim
          nodeOut.collider = true
          nodeOut.renderable = true
          nodeOut.hasGeometry = true
        }
      }
    }

    if (!environment && !environmentExt && n.type === 'WorldEnvironment') {
      const envRef = refOf(n.props?.environment)
      if (envRef?.ref === 'sub') environment = extractEnvironment(subById.get(envRef.id), subById)
      else if (envRef?.ref === 'ext') {
        const ext = extById.get(envRef.id)
        if (ext && TRES_EXT.test(ext.path)) {
          environmentExt = {
            id: capText(ext.id),
            path: capText(ext.path),
            ...(ext.uid ? { uid: capText(ext.uid) } : {}),
          }
        }
      }
    }

    const preferSlot0AsMat = Boolean(nodeOut.primitive)
    const { material: matRef, surfaceMaterials } = resolveNodeMaterials(n.props, meshSub, extById, subById, preferSlot0AsMat)
    if (matRef) nodeOut.material = matRef
    if (surfaceMaterials) nodeOut.surfaceMaterials = surfaceMaterials

    const light = extractLight(n.type, n.props)
    if (light) {
      nodeOut.light = light
      nodeOut.renderable = true
    }

    extracted.push(nodeOut)
  }

  // Must contain at least one 3D mesh or instanced scene (pure Light/Node3D scenes with zero geometry stay unpreviewable).
  if (!extracted.some((n) => n.hasGeometry)) return null

  // Preserve inherited-scene child material overrides (`[node name="SubMesh" parent="." index="0"]`).
  for (let i = 1; i < extracted.length; i++) {
    const item = extracted[i]!
    if (item.hasGeometry || item.light || (!item.material && !item.surfaceMaterials)) continue
    const parts: string[] = []
    let cur = i
    let foundInstIdx = -1
    const guard = new Set<number>()
    while (cur > 0 && cur < extracted.length && !guard.has(cur)) {
      guard.add(cur)
      parts.unshift(extracted[cur]!.name)
      const suf = rawUnmatchedSuffix[cur]
      if (suf) parts.unshift(suf)
      const p = rawParents[cur] ?? -1
      if (p < 0 || p >= extracted.length) break
      const parentItem = extracted[p]!
      if (parentItem.instance || parentItem.meshExt) {
        foundInstIdx = p
        break
      }
      cur = p
    }
    if (foundInstIdx >= 0 && parts.length > 0) {
      item.renderable = true
      item.subNodePath = capText(parts.join('/'))
      rawParents[i] = foundInstIdx
    }
  }

  const { keptRaw: limitedRaw, compactIdx, truncated: nodesTruncated } = pruneSceneAncestors(
    extracted.length,
    (idx) => extracted[idx]!.renderable,
    rawParents,
    MAX_SCENE_NODES,
  )
  let truncated = nodesTruncated

  const subMaterials: Record<string, GodotPbrMaterialData> = Object.create(null) as Record<string, GodotPbrMaterialData>
  let matCount = 0

  const ensureSubMat = (ref: GodotSceneMaterialRef | undefined): GodotSceneMaterialRef | undefined => {
    if (!ref || ref.kind !== 'sub') return ref
    if (ref.id in subMaterials) return ref
    if (matCount >= MAX_SCENE_MATERIALS) {
      truncated = true
      return undefined
    }
    const sub = subById.get(ref.id)
    if (!sub) return undefined
    let pbr: GodotPbrMaterialData | null = null
    if (sub.type === 'StandardMaterial3D' || sub.type === 'SpatialMaterial' || sub.type === 'ORMMaterial3D') {
      pbr = extractGodotPbrProps(sub.type === 'SpatialMaterial' ? 'StandardMaterial3D' : sub.type, sub.props ?? {}, extById, subById)
    } else if (sub.type === 'ShaderMaterial') {
      pbr = shaderMaterialToPbrPreview(extractGodotShaderProps(sub.props ?? {}, extById, subById))
    }
    if (!pbr) return undefined
    subMaterials[ref.id] = pbr
    matCount++
    return ref
  }

  const nodes: GodotSceneNode[] = limitedRaw.map((rawIdx, myIdx) => {
    const item = extracted[rawIdx]!
    const mappedParent = rawParents[rawIdx] !== undefined && rawParents[rawIdx]! >= 0 ? compactIdx.get(rawParents[rawIdx]!) ?? -1 : -1
    const parent = mappedParent < myIdx ? mappedParent : -1

    const matRef = ensureSubMat(item.material)
    let surfaceMaterials: Record<number, GodotSceneMaterialRef> | undefined
    if (item.surfaceMaterials) {
      for (const [k, ref] of Object.entries(item.surfaceMaterials)) {
        const resolvedRef = ensureSubMat(ref)
        if (resolvedRef) (surfaceMaterials ??= {})[Number(k)] = resolvedRef
      }
    }

    const out: GodotSceneNode = {
      name: item.name,
      ...(item.type ? { type: item.type } : {}),
      parent,
      ...(item.visible === false ? { visible: false as const } : {}),
      ...(item.transform ? { transform: item.transform } : {}),
      ...(item.instance ? { instance: item.instance } : {}),
      ...(item.primitive ? { primitive: item.primitive } : {}),
      ...(item.meshExt ? { meshExt: item.meshExt } : {}),
      ...(item.sprite3d ? { sprite3d: item.sprite3d } : {}),
      ...(item.label3d ? { label3d: item.label3d } : {}),
      ...(item.instances ? { instances: item.instances } : {}),
      ...(item.collider ? { collider: true as const } : {}),
      ...(matRef ? { material: matRef } : {}),
      ...(surfaceMaterials ? { surfaceMaterials } : {}),
      ...(item.subNodePath ? { subNodePath: item.subNodePath } : {}),
      ...(item.light ? { light: item.light } : {}),
    }
    return out
  })

  return {
    nodes,
    ...(Object.keys(subMaterials).length > 0 ? { subMaterials } : {}),
    ...(environment ? { environment } : {}),
    ...(environmentExt ? { environmentExt } : {}),
    ...(truncated ? { truncated: true } : {}),
  }
}
