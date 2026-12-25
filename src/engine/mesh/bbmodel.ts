/**
 * Clean-room bounded Blockbench (`.bbmodel`) JSON parser & metadata scanner.
 * Authored strictly from the public `.bbmodel` JSON document schema (no GPL-3.0 Blockbench code
 * read or referenced). Zero external dependencies; browser-safe and Node-safe.
 */
import { MeshParseError } from './errors'

export const BBMODEL_LIMITS = {
  maxBytes: 32 * 1024 * 1024,
  maxElements: 16_384,
  maxGroups: 1_024,
  maxTextures: 64,
  maxDepth: 64,
  maxDataUriBytes: 16 * 1024 * 1024,
  maxAnimations: 256,
  maxAnimNames: 100,
  maxMeshVerts: 65_536,
  maxMeshFaces: 65_536,
  maxFaceVerts: 16,
  maxNameLen: 200,
} as const

export type BbCubeFaceName = 'north' | 'east' | 'south' | 'west' | 'up' | 'down'
export const BB_CUBE_FACES: readonly BbCubeFaceName[] = ['north', 'east', 'south', 'west', 'up', 'down']

export type Vec3 = [number, number, number]
export type Vec2 = [number, number]

export interface BbCubeFace {
  uv: [number, number, number, number]
  texture: number | null
  rotation: number
}

export interface BbCubeElement {
  kind: 'cube'
  uuid: string
  name: string
  from: Vec3
  to: Vec3
  origin: Vec3
  rotation: Vec3
  inflate: number
  visible: boolean
  boxUv: boolean
  uvOffset: Vec2
  faces: Partial<Record<BbCubeFaceName, BbCubeFace>>
}

export interface BbMeshFace {
  vertices: string[]
  uv: Record<string, Vec2>
  texture: number | null
}

export interface BbMeshElement {
  kind: 'mesh'
  uuid: string
  name: string
  origin: Vec3
  rotation: Vec3
  visible: boolean
  vertices: Record<string, Vec3>
  faces: BbMeshFace[]
}

export type BbElement = BbCubeElement | BbMeshElement

export type BbOutlinerNode =
  | { kind: 'element'; uuid: string }
  | {
      kind: 'group'
      uuid: string
      name: string
      origin: Vec3
      rotation: Vec3
      visible: boolean
      children: BbOutlinerNode[]
    }

export interface BbTexture {
  index: number
  name: string
  /** Validated `data:image/(png|jpeg|jpg|webp);base64,...` URI when embedded. */
  dataUri?: string
  /** Safe relative sibling path when external. */
  relativePath?: string
  width?: number
  height?: number
  uvWidth?: number
  uvHeight?: number
}

export interface BbmodelScan {
  formatVersion?: string
  modelFormat?: string
  boxUv: boolean
  name?: string
  resolution: { width: number; height: number }
  cubes: number
  meshes: number
  elements: number
  groups: number
  textures: number
  embeddedTextures: number
  externalTextures: string[]
  animations: number
  animationNames: string[]
  bounds: { min: Vec3; max: Vec3 } | null
}

export interface ParsedBbmodel {
  scan: BbmodelScan
  elements: BbElement[]
  outliner: BbOutlinerNode[]
  textures: BbTexture[]
}

function fail(reason: string): never {
  throw new MeshParseError('bbmodel', reason)
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

function safeStr(v: unknown, maxLen: number = BBMODEL_LIMITS.maxNameLen): string {
  return typeof v === 'string' ? v.slice(0, maxLen) : ''
}

function readVec3(v: unknown, fallback: Vec3 = [0, 0, 0]): Vec3 {
  if (!Array.isArray(v) || v.length < 3) return [...fallback]
  const x = isFiniteNum(v[0]) ? v[0] : fallback[0]
  const y = isFiniteNum(v[1]) ? v[1] : fallback[1]
  const z = isFiniteNum(v[2]) ? v[2] : fallback[2]
  return [x, y, z]
}

function readVec2(v: unknown, fallback: Vec2 = [0, 0]): Vec2 {
  if (!Array.isArray(v) || v.length < 2) return [...fallback]
  return [isFiniteNum(v[0]) ? v[0] : fallback[0], isFiniteNum(v[1]) ? v[1] : fallback[1]]
}

function readUv4(v: unknown, fallback: [number, number, number, number]): [number, number, number, number] {
  if (!Array.isArray(v) || v.length < 4) return [...fallback]
  return [
    isFiniteNum(v[0]) ? v[0] : fallback[0],
    isFiniteNum(v[1]) ? v[1] : fallback[1],
    isFiniteNum(v[2]) ? v[2] : fallback[2],
    isFiniteNum(v[3]) ? v[3] : fallback[3],
  ]
}

function safeDataUri(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  if (!/^data:image\/(?:png|jpe?g|webp);base64,/i.test(raw)) return undefined
  const comma = raw.indexOf(',')
  const estBytes = Math.floor(((raw.length - comma - 1) * 3) / 4)
  if (estBytes <= 0 || estBytes > BBMODEL_LIMITS.maxDataUriBytes) return undefined
  return raw
}

function safeRelativePath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const norm = raw.replace(/\\/g, '/').trim()
  if (!norm || norm.includes('\0') || norm.length > 512) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(norm)) return undefined
  if (norm.startsWith('/')) return undefined
  if (norm.split('/').some((seg) => seg === '..')) return undefined
  return norm.replace(/^(?:\.\/)+/, '')
}

function texIndexOf(raw: unknown, maxTex: number): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw < maxTex) return raw
  return null
}

function parseCube(obj: Json, globalBoxUv: boolean, maxTex: number, idx: number): BbCubeElement {
  const from = readVec3(obj.from, [0, 0, 0])
  const to = readVec3(obj.to, [1, 1, 1])
  const origin = readVec3(obj.origin, [0, 0, 0])
  const rotation = readVec3(obj.rotation, [0, 0, 0])
  const inflate = isFiniteNum(obj.inflate) ? Math.max(-1000, Math.min(1000, obj.inflate)) : 0
  const visible = obj.visibility !== false
  const boxUv = typeof obj.box_uv === 'boolean' ? obj.box_uv : globalBoxUv
  const uvOffset = readVec2(obj.uv_offset, [0, 0])
  const faces: Partial<Record<BbCubeFaceName, BbCubeFace>> = {}
  if (isObj(obj.faces)) {
    for (const faceName of BB_CUBE_FACES) {
      const fRaw = obj.faces[faceName]
      if (!isObj(fRaw)) continue
      const rotRaw = isFiniteNum(fRaw.rotation) ? Math.round(fRaw.rotation) : 0
      const rotationDeg = ((rotRaw % 360) + 360) % 360
      faces[faceName] = {
        uv: readUv4(fRaw.uv, [0, 0, 16, 16]),
        texture: texIndexOf(fRaw.texture, maxTex),
        rotation: rotationDeg,
      }
    }
  }
  return {
    kind: 'cube',
    uuid: safeStr(obj.uuid) || `cube-${idx}`,
    name: safeStr(obj.name) || `Cube ${idx + 1}`,
    from,
    to,
    origin,
    rotation,
    inflate,
    visible,
    boxUv,
    uvOffset,
    faces,
  }
}

function parseMeshElement(obj: Json, maxTex: number, idx: number): BbMeshElement | null {
  if (!isObj(obj.vertices) || !isObj(obj.faces)) return null
  const vertices: Record<string, Vec3> = {}
  let vCount = 0
  for (const [key, val] of Object.entries(obj.vertices)) {
    if (++vCount > BBMODEL_LIMITS.maxMeshVerts) fail('mesh element exceeds vertex cap')
    if (Array.isArray(val) && val.length >= 3 && isFiniteNum(val[0]) && isFiniteNum(val[1]) && isFiniteNum(val[2])) {
      vertices[key] = [val[0], val[1], val[2]]
    }
  }
  const faces: BbMeshFace[] = []
  for (const rawFace of Object.values(obj.faces)) {
    if (!isObj(rawFace) || !Array.isArray(rawFace.vertices)) continue
    if (faces.length >= BBMODEL_LIMITS.maxMeshFaces) fail('mesh element exceeds face cap')
    const fVerts = rawFace.vertices
      .slice(0, BBMODEL_LIMITS.maxFaceVerts)
      .filter((v): v is string => typeof v === 'string' && Object.hasOwn(vertices, v))
    if (fVerts.length < 3) continue
    const uv: Record<string, Vec2> = {}
    if (isObj(rawFace.uv)) {
      for (const vid of fVerts) {
        const uvRaw = rawFace.uv[vid]
        if (Array.isArray(uvRaw) && uvRaw.length >= 2 && isFiniteNum(uvRaw[0]) && isFiniteNum(uvRaw[1])) {
          uv[vid] = [uvRaw[0], uvRaw[1]]
        }
      }
    }
    faces.push({ vertices: fVerts, uv, texture: texIndexOf(rawFace.texture, maxTex) })
  }
  return {
    kind: 'mesh',
    uuid: safeStr(obj.uuid) || `mesh-${idx}`,
    name: safeStr(obj.name) || `Mesh ${idx + 1}`,
    origin: readVec3(obj.origin, [0, 0, 0]),
    rotation: readVec3(obj.rotation, [0, 0, 0]),
    visible: obj.visibility !== false,
    vertices,
    faces,
  }
}

/** Parses and validates a `.bbmodel` JSON payload into geometry descriptors and summary stats. */
export function parseBbmodel(bytes: Uint8Array): ParsedBbmodel {
  if (bytes.byteLength > BBMODEL_LIMITS.maxBytes) fail('file exceeds the 32 MiB cap')
  let root: unknown
  try {
    root = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    fail('not valid UTF-8 JSON')
  }
  if (!isObj(root)) fail('root must be a JSON object')
  if (!Array.isArray(root.elements) && !Array.isArray(root.outliner) && !(isObj(root.meta) && typeof root.meta.model_format === 'string')) {
    fail('does not look like a Blockbench .bbmodel file')
  }

  const meta = isObj(root.meta) ? root.meta : {}
  const formatVersion = safeStr(meta.format_version, 32) || undefined
  const modelFormat = safeStr(meta.model_format, 64) || undefined
  const boxUv = meta.box_uv === true
  const name = safeStr(root.name) || undefined

  const resObj = isObj(root.resolution) ? root.resolution : {}
  const resW = isFiniteNum(resObj.width) && resObj.width > 0 ? Math.min(resObj.width, 16_384) : 16
  const resH = isFiniteNum(resObj.height) && resObj.height > 0 ? Math.min(resObj.height, 16_384) : 16

  const rawTextures = Array.isArray(root.textures) ? root.textures : []
  if (rawTextures.length > BBMODEL_LIMITS.maxTextures) fail('too many textures')
  const textures: BbTexture[] = []
  let embeddedTextures = 0
  const externalTextures: string[] = []
  for (let i = 0; i < rawTextures.length; i++) {
    const t = rawTextures[i]
    if (!isObj(t)) {
      textures.push({ index: i, name: `texture_${i}` })
      continue
    }
    const dataUri = safeDataUri(t.source)
    const relativePath = safeRelativePath(t.relative_path) ?? safeRelativePath(t.path)
    if (dataUri) embeddedTextures++
    else if (relativePath) externalTextures.push(relativePath)
    textures.push({
      index: i,
      name: safeStr(t.name) || `texture_${i}`,
      ...(dataUri ? { dataUri } : {}),
      ...(relativePath ? { relativePath } : {}),
      ...(isFiniteNum(t.width) && t.width > 0 ? { width: t.width } : {}),
      ...(isFiniteNum(t.height) && t.height > 0 ? { height: t.height } : {}),
      ...(isFiniteNum(t.uv_width) && t.uv_width > 0 ? { uvWidth: t.uv_width } : {}),
      ...(isFiniteNum(t.uv_height) && t.uv_height > 0 ? { uvHeight: t.uv_height } : {}),
    })
  }

  const rawElements = Array.isArray(root.elements) ? root.elements : []
  if (rawElements.length > BBMODEL_LIMITS.maxElements) fail('too many elements')
  const elements: BbElement[] = []
  let cubes = 0
  let meshes = 0
  const bMin: Vec3 = [Infinity, Infinity, Infinity]
  const bMax: Vec3 = [-Infinity, -Infinity, -Infinity]
  const grow = (p: Vec3) => {
    if (p[0] < bMin[0]) bMin[0] = p[0]
    if (p[1] < bMin[1]) bMin[1] = p[1]
    if (p[2] < bMin[2]) bMin[2] = p[2]
    if (p[0] > bMax[0]) bMax[0] = p[0]
    if (p[1] > bMax[1]) bMax[1] = p[1]
    if (p[2] > bMax[2]) bMax[2] = p[2]
  }

  for (let i = 0; i < rawElements.length; i++) {
    const el = rawElements[i]
    if (!isObj(el)) continue
    if (el.type === 'mesh') {
      const m = parseMeshElement(el, rawTextures.length, i)
      if (!m) continue
      meshes++
      elements.push(m)
      if (m.visible) {
        for (const v of Object.values(m.vertices)) grow(v)
      }
    } else if (el.type === undefined || el.type === 'cube') {
      const c = parseCube(el, boxUv, rawTextures.length, i)
      cubes++
      elements.push(c)
      if (c.visible) {
        grow([c.from[0] - c.inflate, c.from[1] - c.inflate, c.from[2] - c.inflate])
        grow([c.to[0] + c.inflate, c.to[1] + c.inflate, c.to[2] + c.inflate])
      }
    }
  }

  let groupCount = 0
  const parseOutliner = (items: unknown, depth: number): BbOutlinerNode[] => {
    if (!Array.isArray(items)) return []
    if (depth > BBMODEL_LIMITS.maxDepth) fail('outliner nesting exceeds depth cap')
    const out: BbOutlinerNode[] = []
    for (const item of items) {
      if (typeof item === 'string') {
        out.push({ kind: 'element', uuid: safeStr(item) })
      } else if (isObj(item)) {
        if (++groupCount > BBMODEL_LIMITS.maxGroups) fail('too many outliner groups')
        out.push({
          kind: 'group',
          uuid: safeStr(item.uuid) || `group-${groupCount}`,
          name: safeStr(item.name) || `Group ${groupCount}`,
          origin: readVec3(item.origin, [0, 0, 0]),
          rotation: readVec3(item.rotation, [0, 0, 0]),
          visible: item.visibility !== false,
          children: parseOutliner(item.children, depth + 1),
        })
      }
    }
    return out
  }
  const outliner = parseOutliner(root.outliner, 0)

  const rawAnims = Array.isArray(root.animations) ? root.animations : []
  const animCount = Math.min(rawAnims.length, BBMODEL_LIMITS.maxAnimations)
  const animationNames: string[] = []
  for (let i = 0; i < animCount; i++) {
    const a = rawAnims[i]
    if (!isObj(a)) continue
    const n = safeStr(a.name)
    if (n && animationNames.length < BBMODEL_LIMITS.maxAnimNames) animationNames.push(n)
  }

  const hasBounds = bMin.every(Number.isFinite) && bMax.every(Number.isFinite)
  const scan: BbmodelScan = {
    ...(formatVersion ? { formatVersion } : {}),
    ...(modelFormat ? { modelFormat } : {}),
    boxUv,
    ...(name ? { name } : {}),
    resolution: { width: resW, height: resH },
    cubes,
    meshes,
    elements: elements.length,
    groups: groupCount,
    textures: textures.length,
    embeddedTextures,
    externalTextures,
    animations: rawAnims.length,
    animationNames,
    bounds: hasBounds ? { min: bMin, max: bMax } : null,
  }

  return { scan, elements, outliner, textures }
}

/** Lightweight metadata-only entry point matching the other `scan*` mesh helpers. */
export function scanBbmodel(bytes: Uint8Array): BbmodelScan {
  return parseBbmodel(bytes).scan
}
