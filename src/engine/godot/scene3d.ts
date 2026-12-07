/**
 * Clean-room Godot 4 `.tscn` 3D scene tree extractor.
 * Consumes a parsed `GodotDoc` and emits a compact, bounded, JSON-safe 3D hierarchy of
 * instanced sub-scenes/meshes, primitive meshes, lights, inline/external PBR materials, and
 * transforms. Never touches `fs`, never parses scripts or shaders, and never imports Three.js.
 */
import { capText } from '../limits'
import { extractGodotPbrProps, type GodotPbrMaterialData } from './material'
import type { GodotDoc, GodotExtResource, GodotSubResource, GodotValue } from './parse'

export const MAX_SCENE_NODES = 256
export const MAX_SCENE_MATERIALS = 32
export const MAX_SCENE_NESTING_DEPTH = 4
export const MAX_SCENE_TOTAL_NODES = 512
export const MAX_SCENE_TOTAL_SUBSCENES = 32

export interface GodotNodeTransform {
  /** Row-major 3x4 basis + origin from `Transform3D(r0c0..r2c2, ox, oy, oz)`. */
  matrix?: [number, number, number, number, number, number, number, number, number, number, number, number]
  position?: [number, number, number]
  /** Euler XYZ angles in radians (`YXZ` rotation order in Godot 3D). */
  rotation?: [number, number, number]
  quaternion?: [number, number, number, number]
  scale?: [number, number, number]
}

export type GodotPrimitiveMesh =
  | { kind: 'box'; size: [number, number, number] }
  | { kind: 'sphere'; radius: number; height: number }
  | { kind: 'plane'; size: [number, number] }
  | { kind: 'quad'; size: [number, number] }
  | { kind: 'cylinder'; topRadius: number; bottomRadius: number; height: number }
  | { kind: 'capsule'; radius: number; height: number }
  | { kind: 'torus'; innerRadius: number; outerRadius: number }
  | { kind: 'prism'; size: [number, number, number] }
  | { kind: 'polygon'; points: [number, number][]; depth: number }

export interface GodotSceneEnvironment {
  backgroundColor?: [number, number, number]
  ambientColor?: [number, number, number]
  ambientEnergy?: number
}

export interface GodotSceneLight {
  kind: 'directional' | 'omni' | 'spot'
  color: [number, number, number]
  energy: number
  range?: number
  spotAngle?: number
  shadow?: boolean
}

export type GodotSceneMaterialRef =
  | { kind: 'sub'; id: string }
  | { kind: 'ext'; id: string; path: string; uid?: string }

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
  material?: GodotSceneMaterialRef
  light?: GodotSceneLight
}

export interface GodotScene3dData {
  nodes: GodotSceneNode[]
  subMaterials?: Record<string, GodotPbrMaterialData>
  environment?: GodotSceneEnvironment
  truncated?: true
}

const INSTANCE_EXT = /\.(glb|gltf|tscn|fbx|obj|stl|ply|dae)$/i
const MESH_EXT = /\.(glb|gltf|fbx|obj|stl|ply|dae)$/i
const MATERIAL_EXT = /\.(tres|material)$/i

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function dim(v: GodotValue | undefined, fallback: number, min = 0.001, max = 10_000): number {
  return finite(v) ? clamp(v, min, max) : fallback
}

function ctorArgs(v: GodotValue | undefined, expected: string): number[] | null {
  if (!isObj(v)) return null
  const r = v as Record<string, unknown>
  if (r.ctor !== expected || !Array.isArray(r.args)) return null
  return r.args.every(finite) ? (r.args as number[]) : null
}

function refOf(v: GodotValue | undefined): { ref: 'ext' | 'sub'; id: string } | null {
  if (!isObj(v)) return null
  const r = v as Record<string, unknown>
  if ((r.ref !== 'ext' && r.ref !== 'sub') || typeof r.id !== 'string') return null
  return { ref: r.ref, id: r.id }
}

function vec2(v: GodotValue | undefined, fallback: [number, number]): [number, number] {
  const a = ctorArgs(v, 'Vector2') ?? ctorArgs(v, 'Vector2i')
  return a && a.length >= 2 ? [clamp(a[0]!, 0.001, 10_000), clamp(a[1]!, 0.001, 10_000)] : fallback
}

function vec3Pos(v: GodotValue | undefined, fallback: [number, number, number]): [number, number, number] {
  const a = ctorArgs(v, 'Vector3') ?? ctorArgs(v, 'Vector3i')
  return a && a.length >= 3 ? [clamp(a[0]!, 0.001, 10_000), clamp(a[1]!, 0.001, 10_000), clamp(a[2]!, 0.001, 10_000)] : fallback
}

function vec3Any(v: GodotValue | undefined): [number, number, number] | undefined {
  const a = ctorArgs(v, 'Vector3') ?? ctorArgs(v, 'Vector3i')
  if (!a || a.length < 3) return undefined
  return [clamp(a[0]!, -1e6, 1e6), clamp(a[1]!, -1e6, 1e6), clamp(a[2]!, -1e6, 1e6)]
}

function extractTransform(props: Record<string, GodotValue> | undefined): GodotNodeTransform | undefined {
  if (!props) return undefined
  const out: GodotNodeTransform = {}
  const mat = ctorArgs(props.transform, 'Transform3D')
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

function extractPrimitive(sub: GodotSubResource | undefined): GodotPrimitiveMesh | undefined {
  if (!sub) return undefined
  const p = sub.props ?? {}
  switch (sub.type) {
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
    default:
      return undefined
  }
}

function extractCsgPrimitive(type: string | undefined, props: Record<string, GodotValue> | undefined): GodotPrimitiveMesh | undefined {
  if (!type || !props) return undefined
  switch (type) {
    case 'CSGBox3D':
      return { kind: 'box', size: vec3Pos(props.size, [1, 1, 1]) }
    case 'CSGSphere3D': {
      const r = dim(props.radius, 0.5)
      return { kind: 'sphere', radius: r, height: r * 2 }
    }
    case 'CSGCylinder3D': {
      const r = dim(props.radius, 0.5)
      return {
        kind: 'cylinder',
        topRadius: props.cone === true ? 0 : r,
        bottomRadius: r,
        height: dim(props.height, 2),
      }
    }
    case 'CSGTorus3D': {
      const inner = dim(props.inner_radius, 0.5)
      const outer = Math.max(inner + 0.001, dim(props.outer_radius, 1))
      return { kind: 'torus', innerRadius: inner, outerRadius: outer }
    }
    case 'CSGPolygon3D': {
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

function extractEnvironment(sub: GodotSubResource | undefined): GodotSceneEnvironment | undefined {
  if (!sub || sub.type !== 'Environment') return undefined
  const p = sub.props ?? {}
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
  return Object.keys(out).length > 0 ? out : undefined
}

function extractLight(type: string | undefined, props: Record<string, GodotValue> | undefined): GodotSceneLight | undefined {
  if (type !== 'DirectionalLight3D' && type !== 'OmniLight3D' && type !== 'SpotLight3D') return undefined
  const p = props ?? {}
  const c = ctorArgs(p.light_color, 'Color')
  const color: [number, number, number] = c && c.length >= 3 ? [clamp(c[0]!, 0, 1), clamp(c[1]!, 0, 1), clamp(c[2]!, 0, 1)] : [1, 1, 1]
  const energy = finite(p.light_energy) ? clamp(p.light_energy, 0, 16) : 1
  const shadow = p.shadow_enabled === true ? true : undefined
  if (type === 'DirectionalLight3D') {
    return { kind: 'directional', color, energy, ...(shadow ? { shadow } : {}) }
  }
  if (type === 'OmniLight3D') {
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

function resolveMaterialRef(
  nodeProps: Record<string, GodotValue> | undefined,
  meshSub: GodotSubResource | undefined,
  extById: Map<string, GodotExtResource>,
  subById: Map<string, GodotSubResource>,
): GodotSceneMaterialRef | undefined {
  const candidates = [
    nodeProps?.material_override,
    nodeProps?.['surface_material_override/0'],
    nodeProps?.['material/0'],
    nodeProps?.material,
    meshSub?.props?.material,
  ]
  for (const cand of candidates) {
    const ref = refOf(cand)
    if (!ref) continue
    if (ref.ref === 'sub') {
      const sub = subById.get(ref.id)
      if (sub && (sub.type === 'StandardMaterial3D' || sub.type === 'ORMMaterial3D')) {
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
  }
  return undefined
}

/**
 * Builds a bounded, pruned 3D scene representation from a parsed `.tscn` document.
 * Returns `null` when the scene has no 3D meshes or instanced sub-scenes (e.g. pure 2D/UI scenes).
 */
export function extractGodotScene3d(doc: GodotDoc): GodotScene3dData | null {
  if (doc.kind !== 'scene' || doc.nodes.length === 0) return null

  const extById = new Map<string, GodotExtResource>()
  const extDup = new Set<string>()
  for (const e of doc.extResources) {
    if (extDup.has(e.id)) continue
    if (extById.has(e.id)) {
      extById.delete(e.id)
      extDup.add(e.id)
    } else {
      extById.set(e.id, e)
    }
  }

  const subById = new Map<string, GodotSubResource>()
  for (const s of doc.subResources) {
    if (!subById.has(s.id)) subById.set(s.id, s)
  }

  const rawParents: number[] = []
  const pathToRawIdx = new Map<string, number>()
  const extracted: (GodotSceneNode & { renderable: boolean; hasGeometry: boolean })[] = []
  let environment: GodotSceneEnvironment | undefined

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
      const prim = extractPrimitive(meshSub)
      if (prim) {
        nodeOut.primitive = prim
        nodeOut.renderable = true
        nodeOut.hasGeometry = true
      }
    } else if (meshRef?.ref === 'ext') {
      const ext = extById.get(meshRef.id)
      if (ext && MESH_EXT.test(ext.path)) {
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
        nodeOut.renderable = true
        nodeOut.hasGeometry = true
      }
    }

    if (!environment && n.type === 'WorldEnvironment') {
      const envRef = refOf(n.props?.environment)
      if (envRef?.ref === 'sub') environment = extractEnvironment(subById.get(envRef.id))
    }

    const matRef = resolveMaterialRef(n.props, meshSub, extById, subById)
    if (matRef) nodeOut.material = matRef

    const light = extractLight(n.type, n.props)
    if (light) {
      nodeOut.light = light
      nodeOut.renderable = true
    }

    extracted.push(nodeOut)
  }

  // Must contain at least one 3D mesh or instanced scene (pure Light/Node3D scenes with zero geometry stay unpreviewable).
  if (!extracted.some((n) => n.hasGeometry)) return null

  const keep = new Set<number>()
  for (let i = 0; i < extracted.length; i++) {
    if (!extracted[i]!.renderable) continue
    let cur = i
    const guard = new Set<number>()
    while (cur >= 0 && cur < extracted.length && !keep.has(cur) && !guard.has(cur)) {
      guard.add(cur)
      keep.add(cur)
      cur = rawParents[cur] ?? -1
    }
  }

  const keptRaw = [...keep].sort((a, b) => a - b)
  let truncated = false
  const limitedRaw = keptRaw.length > MAX_SCENE_NODES ? ((truncated = true), keptRaw.slice(0, MAX_SCENE_NODES)) : keptRaw

  const compactIdx = new Map<number, number>()
  limitedRaw.forEach((rawIdx, compact) => compactIdx.set(rawIdx, compact))

  const subMaterials: Record<string, GodotPbrMaterialData> = Object.create(null) as Record<string, GodotPbrMaterialData>
  let matCount = 0

  const nodes: GodotSceneNode[] = limitedRaw.map((rawIdx, myIdx) => {
    const item = extracted[rawIdx]!
    const mappedParent = rawParents[rawIdx] !== undefined && rawParents[rawIdx]! >= 0 ? compactIdx.get(rawParents[rawIdx]!) ?? -1 : -1
    const parent = mappedParent < myIdx ? mappedParent : -1

    let matRef = item.material
    if (matRef?.kind === 'sub') {
      if (!(matRef.id in subMaterials)) {
        if (matCount < MAX_SCENE_MATERIALS) {
          const sub = subById.get(matRef.id)
          if (sub && (sub.type === 'StandardMaterial3D' || sub.type === 'ORMMaterial3D')) {
            subMaterials[matRef.id] = extractGodotPbrProps(sub.type, sub.props ?? {}, extById, subById)
            matCount++
          } else {
            matRef = undefined
          }
        } else {
          truncated = true
          matRef = undefined
        }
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
      ...(matRef ? { material: matRef } : {}),
      ...(item.light ? { light: item.light } : {}),
    }
    return out
  })

  return {
    nodes,
    ...(Object.keys(subMaterials).length > 0 ? { subMaterials } : {}),
    ...(environment ? { environment } : {}),
    ...(truncated ? { truncated: true } : {}),
  }
}
