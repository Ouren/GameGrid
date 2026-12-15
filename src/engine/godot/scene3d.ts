/**
 * Clean-room Godot 4 `.tscn` 3D scene tree extractor.
 * Consumes a parsed `GodotDoc` and emits a compact, bounded, JSON-safe 3D hierarchy of
 * instanced sub-scenes/meshes, primitive meshes, lights, inline/external PBR materials, and
 * transforms. Never touches `fs`, never parses scripts or shaders, and never imports Three.js.
 */
import { capText } from '../limits'
import { extractGodotPbrProps, extractGodotShaderProps, shaderMaterialToPbrPreview, type GodotPbrMaterialData } from './material'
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
  surfaceMaterials?: Record<number, GodotSceneMaterialRef>
  /** Path relative to the owning instanced model/sub-scene when overriding a child mesh inside it. */
  subNodePath?: string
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
    if (sub && (sub.type === 'StandardMaterial3D' || sub.type === 'ORMMaterial3D' || sub.type === 'ShaderMaterial')) {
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
  const rawUnmatchedSuffix: string[] = []
  const pathToRawIdx = new Map<string, number>()
  const extracted: (GodotSceneNode & { renderable: boolean; hasGeometry: boolean })[] = []
  let environment: GodotSceneEnvironment | undefined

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
    if (sub.type === 'StandardMaterial3D' || sub.type === 'ORMMaterial3D') {
      pbr = extractGodotPbrProps(sub.type, sub.props ?? {}, extById, subById)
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
    ...(truncated ? { truncated: true } : {}),
  }
}
