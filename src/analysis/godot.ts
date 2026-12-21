/**
 * Godot analyzer (.tscn, .tres). Reads the text through FileAccess, parses it with our own reader,
 * and resolves `res://` references to file records. Every path from the file is untrusted and is
 * resolved only through FileAccess.resolveSibling. Contract: docs/contracts/step-6-engine.md §2.
 */
import { EngineParseError } from '@/engine/errors'
import { extractGodotMaterial, materialExternalTextures, type GodotMaterialData } from '@/engine/godot/material'
import { parseGodotText, type GodotDoc, type GodotExtResource, type GodotMapString, type GodotNode } from '@/engine/godot/parse'
import { extractGodotScene2d, extractGodotTileSet } from '@/engine/godot/scene2d'
import { extractGodotEnvironment, extractGodotPrimitiveMesh, extractGodotScene3d } from '@/engine/godot/scene3d'
import { resRemainder } from '@/engine/godot/resPath'
import { extractGodotSpriteFrames } from '@/engine/godot/spriteFrames'
import { capText, LIMITS } from '@/engine/limits'
import { isGodotUid, isMapFileRef, isResPath, literalRef, MAX_MAP_NODES, resSegments } from '@/engine/quake/funcgodot'
import { hasUnsafeChars, REFERENCE_LIMITS } from '@/model/references'
import { CodeFileExcludedError, OffLimitsRefError, type FileAccess } from '@/storage/fileAccess'

import type { Analyzer, FileDoc, ReferenceOut } from './types'

const EXTS = new Set(['tscn', 'escn', 'tres', 'material'])
const MAX_RESOLVED = 500 // distinct paths resolved per file (each is an index lookup)
const MAX_LISTED = 1000 // ext resources listed in metadata
const MAX_PROJECT_CLIMB = 32

const extOf = (file: FileDoc): string => (file.ext ?? file.name.split('.').pop() ?? '').replace(/^\./, '').toLowerCase()

/** How many folders above the file the nearest project.godot sits, or null when there is none. */
export async function projectDepth(access: FileAccess, file: FileDoc): Promise<number | null> {
  const folders = file.relPath.split('/').length - 1
  for (let k = 0; k <= Math.min(folders, MAX_PROJECT_CLIMB); k++) {
    try {
      if (await access.resolveSibling(file.id, '../'.repeat(k) + 'project.godot')) return k
    } catch (e) {
      if (e instanceof OffLimitsRefError) return null // the ref cannot name a file: no project here
      throw e // a database or storage failure is not "no project"
    }
  }
  return null
}

/** `res://a/b.glb` -> `a/b.glb`; null when it is not res://, leaves the project, or looks encoded. */

/**
 * Bounded relative path helper for `./...` and `../...` ext_resource paths (still resolved strictly
 * through `FileAccess.resolveSibling`, which keeps reads inside the source root and blocks code).
 */
function relativeResourceRef(path: string): string | null {
  if (!path || path.startsWith('/') || path.includes('%') || BAD_IN_PATH.test(path) || /[?#]/.test(path)) return null
  const out: string[] = []
  for (const seg of path.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop()
      else out.push('..')
    } else {
      out.push(seg)
    }
  }
  if (out.length === 0 || out[out.length - 1] === '..') return null
  return out.join('/')
}

// ------------------------------------------------------------------ references (docs/architecture/references.md)

const SCRIPT_PATH = /\.(gd|cs)$/i
const SHADER_PATH = /\.(gdshader|gdshaderinc)$/i
const MATERIAL_PATH = /\.material$/i
const MATERIAL_EXT_TYPE = /(?:Material(2D|3D)?|VisualShader)$/
const TEXTURE_EXT_TYPE = /^(?:Texture2D|CompressedTexture2D|ImageTexture|Cubemap|Texture3D|TextureLayered|PortableCompressedTexture2D)$/
const BAD_IN_PATH = /[\u0000-\u001f\u007f-\u009f\\:]/

/**
 * `res://a/b.glb` as a path relative to the folder source's root: the project folder (the scene's folder
 * minus `up` folders) plus the rest of the path. '.', empty and '..' segments are handled as in
 * `resRemainder`, but a '%' stays: a res:// path is not percent-encoded. Null for a path that leaves the
 * project or another scheme. REJECTED for a name the store would refuse (a control, zero-width or bidi
 * character, a backslash, a colon, or too long): the caller counts it instead of dropping it silently.
 */
function projectRelativePath(file: FileDoc, up: number, path: string): string | null | typeof REJECTED {
  if (!path.startsWith('res://')) return null
  const out: string[] = []
  for (const seg of path.slice(6).split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.pop() === undefined) return null
    } else out.push(seg)
  }
  if (out.length === 0) return null
  const folders = file.relPath.split('/').slice(0, -1)
  const base = folders.slice(0, Math.max(0, folders.length - up))
  const full = [...base, ...out].join('/')
  const rest = out.join('/')
  return BAD_IN_PATH.test(rest) || hasUnsafeChars(full) || full.length > REFERENCE_LIMITS.path ? REJECTED : full
}

/** projectRelativePath: the path is well-formed res:// but the store would refuse its name. */
const REJECTED = Symbol('rejected')

/** The project folder, relative to the folder source's root ('' when it is the root): the scope of a Godot uid. */
export function projectScope(file: FileDoc, up: number): string {
  const folders = file.relPath.split('/').slice(0, -1)
  return folders.slice(0, Math.max(0, folders.length - up)).join('/')
}

type RefKind = 'inherits' | 'instances' | 'script' | 'shader' | 'material' | 'texture' | 'uses'

/**
 * What the scene's ext resources refer to, one entry per distinct (kind, path, key). Nothing is opened:
 * a script is only a path and an id.
 */
function referencesOf(doc: GodotDoc, file: FileDoc, up: number | null): { refs: ReferenceOut[]; cut: boolean; rejected: number } {
  const byId = extResourcesById(doc.extResources)
  const root = doc.nodes[0]
  const inherited = root && root.parent === undefined && root.instance !== undefined ? root.instance : undefined
  const instanced = new Set<string>()
  for (const [i, n] of doc.nodes.entries()) if (i > 0 && n.instance !== undefined) instanced.add(n.instance)
  const seen = new Set<string>()
  const refs: ReferenceOut[] = []
  let cut = false
  const rejectedPaths = new Set<string>() // names the store refuses, that left no reference at all
  const scope = up === null ? '' : projectScope(file, up)
  for (const e of doc.extResources) {
    const key = e.uid !== undefined && isGodotUid(e.uid) ? e.uid : undefined
    const rest = up === null ? null : projectRelativePath(file, up, e.path)
    const targetPath = typeof rest === 'string' ? rest : undefined
    if (targetPath === undefined && key === undefined) {
      if (rest === REJECTED) rejectedPaths.add(e.path)
      continue
    }
    // An id that is not unique names no one resource: no node can be said to instance it.
    const unique = byId.get(e.id) === e
    let kind: RefKind
    if (unique && inherited === e.id) kind = 'inherits'
    else if (unique && instanced.has(e.id)) kind = 'instances'
    else if (e.type === 'Script' || e.type === 'CSharpScript' || SCRIPT_PATH.test(e.path)) kind = 'script'
    else if (e.type === 'Shader' || e.type === 'ShaderInclude' || SHADER_PATH.test(e.path)) kind = 'shader'
    else if (MATERIAL_EXT_TYPE.test(e.type) || MATERIAL_PATH.test(e.path)) kind = 'material'
    else if (TEXTURE_EXT_TYPE.test(e.type)) kind = 'texture'
    else kind = 'uses'
    const id = JSON.stringify([kind, targetPath ?? null, key ?? null])
    if (seen.has(id)) continue
    if (refs.length >= REFERENCE_LIMITS.perFile) {
      cut = true
      break
    }
    seen.add(id)
    const ref: ReferenceOut = { kind }
    if (targetPath !== undefined) ref.targetPath = targetPath
    if (key !== undefined) {
      ref.targetKey = key
      if (scope) ref.scope = scope
    }
    refs.push(ref)
  }
  return { refs, cut, rejected: rejectedPaths.size }
}

// ------------------------------------------------------------------ FuncGodot (docs/engines/quake.md §2.9)

/** Most distinct settings paths looked up per file: one for each node that can be listed. */
const MAX_SETTINGS_LOOKUPS = MAX_MAP_NODES
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g

interface MapNode {
  name: string
  localMapFile?: string
  globalMapFile?: string
  /** A global_map_file was set but is not stored. Holds nothing of its value. */
  globalOverride?: true
  settingsPath?: string
  settingsFileRecordId?: string | number
  /** The node names settings that cannot be told: no other settings may stand in. */
  settingsUnresolved?: true
  /** A value was dropped. This is not the same as a value that was never set. */
  unusable?: true
}

/** A value to store, if it is well formed. `dropped` is false for one that is unset or empty. */
function wellFormed(raw: GodotMapString | undefined, valid: (value: string) => boolean): { value?: string; dropped: boolean } {
  if (raw === undefined || ('value' in raw && raw.value === '')) return { dropped: false }
  return 'value' in raw && valid(raw.value) ? { value: raw.value, dropped: false } : { dropped: true }
}

/** ext_resource ids to resources; null for an id used twice. Over-long ids never match anything. */
function extResourcesById(list: GodotExtResource[]): Map<string, GodotExtResource | null> {
  const out = new Map<string, GodotExtResource | null>()
  for (const e of list) if (e.id.length <= LIMITS.storedString) out.set(e.id, out.has(e.id) ? null : e)
  return out
}

/** What may be stored of one node; null when it has nothing to list. `cut`: something was dropped. */
function mapNode(node: GodotNode, byId: () => Map<string, GodotExtResource | null>): { entry: MapNode; cut: boolean } | null {
  if (!node.mapFile) return null
  const { localMap, globalMap, settings } = node.mapFile
  const local = wellFormed(localMap, isMapFileRef)
  const global = wellFormed(globalMap, isMapFileRef)
  const entry: MapNode = { name: capText(node.name).replace(CONTROL, '') }
  let dropped = local.dropped || global.dropped
  if (local.value !== undefined) entry.localMapFile = local.value
  if (global.value !== undefined) entry.globalMapFile = global.value
  if (global.dropped) entry.globalOverride = true
  if (settings) {
    const ext = 'ext' in settings ? byId().get(settings.ext) : undefined
    if (!ext) entry.settingsUnresolved = true
    else if (isResPath(ext.path)) entry.settingsPath = ext.path
    else {
      entry.settingsUnresolved = true
      dropped = true
    }
  }
  if (dropped) entry.unusable = true
  if (entry.localMapFile === undefined && entry.globalMapFile === undefined && !entry.globalOverride && !entry.unusable) return null
  // A settings id too long to keep was cut too, but the map path beside it stays good.
  const longSettings = settings !== undefined && 'rejected' in settings && settings.rejected === 'long'
  return { entry, cut: dropped || longSettings || node.name.length > LIMITS.storedString }
}

/** The nodes to store: filtered first, then capped. */
function mapNodesOf(doc: GodotDoc): { nodes: MapNode[]; cut: boolean } {
  let ids: Map<string, GodotExtResource | null> | undefined
  const byId = () => (ids ??= extResourcesById(doc.extResources))
  const nodes: MapNode[] = []
  let cut = false
  for (const node of doc.nodes) {
    const found = mapNode(node, byId)
    if (!found) continue
    if (nodes.length === MAX_MAP_NODES) return { nodes, cut: true }
    nodes.push(found.entry)
    cut ||= found.cut
  }
  return { nodes, cut }
}

type FolderKey = 'baseTextureDir' | 'baseMaterialDir'
/** `rejected` names the folders that were set and not kept: they are not the same as unset. */
type FuncGodotFolders = Partial<Record<FolderKey, string>> & { rejected?: FolderKey[] }

/** The two folders of a FuncGodotMapSettings resource. No defaults: unset stays unset. */
function funcGodotDirs(doc: GodotDoc): { dirs: FuncGodotFolders; cut: boolean } {
  const dirs: FuncGodotFolders = {}
  let cut = false
  for (const key of ['baseTextureDir', 'baseMaterialDir'] as const) {
    const { value, dropped } = wellFormed(doc.funcGodot?.[key], (v) => isResPath(v, { directory: true }))
    if (value !== undefined) dirs[key] = value
    if (dropped) (dirs.rejected ??= []).push(key)
    cut ||= dropped
  }
  return { dirs, cut }
}

const MESH_PATH = /\.(glb|gltf|fbx|obj|dae|blend|mesh|res)$/i
const SPRITE_NODES = ['Sprite2D', 'Sprite3D', 'AnimatedSprite2D', 'AnimatedSprite3D', 'Sprite', 'AnimatedSprite']
const MESH_NODES = [
  'MeshInstance3D',
  'MeshInstance',
  'MultiMeshInstance3D',
  'MultiMeshInstance',
  'GridMap',
  'CSGBox3D',
  'CSGSphere3D',
  'CSGCylinder3D',
  'CSGTorus3D',
  'CSGPolygon3D',
  'CSGMesh3D',
  'CSGBox',
  'CSGSphere',
  'CSGCylinder',
  'CSGTorus',
  'CSGPolygon',
  'CSGMesh',
]
const CSG_NODE_SET: ReadonlySet<string> = new Set([
  'CSGBox3D',
  'CSGSphere3D',
  'CSGCylinder3D',
  'CSGTorus3D',
  'CSGPolygon3D',
  'CSGMesh3D',
  'CSGCombiner3D',
  'CSGBox',
  'CSGSphere',
  'CSGCylinder',
  'CSGTorus',
  'CSGPolygon',
  'CSGMesh',
  'CSGCombiner',
])
const COLLIDER_NODE_SET: ReadonlySet<string> = new Set([
  'CollisionShape3D',
  'CollisionShape',
  'CollisionPolygon3D',
  'CollisionShape2D',
  'CollisionPolygon2D',
])

export const godotAnalyzer: Analyzer = {
  id: 'godot',
  /** 2: FuncGodot's map properties, settings folders and script_class. 3: ext resource uids, `references` and the file's own uid as a key. 4: uids scoped to the project folder; a rejected reference is counted. 5: material properties, typed shader/material/texture references, .material support. 6: SpriteFrames animation order, speed, loop, duration and AtlasTexture regions. 7: 3D scene composition node tree, primitives, lights and inline materials. 8: `has-mesh` also for FBX, OBJ, DAE and Blender model paths. 9: inherited-scene child material overrides, multi-surface overrides, ShaderMaterial PBR preview extraction, `Sky` wrapper materials, and relative `./` resource paths. 10: 2D/UI/TileMap scenes (`scene2d`), `.escn` support, expanded 3D nodes (`Sprite3D`, `AnimatedSprite3D`, `Label3D`, `Decal`, `MultiMeshInstance3D`, `GridMap`, `CollisionShape3D`, `TextMesh`, `TubeTrailMesh`, `RibbonTrailMesh`), Godot 3 aliases, and standalone `.tres` `primitiveMesh` / `environment` / `tileSet` metadata. */
  version: 10,
  exts: [...EXTS],
  projectScoped: 'godot',
  accepts: (file) => EXTS.has(extOf(file)),
  async analyze({ file, access, signal }) {
    signal?.throwIfAborted()
    const bytes = await access.readBytes(file.id, LIMITS.textBytes + 1)
    if (bytes.byteLength > LIMITS.textBytes) throw new EngineParseError('godot', 'file is too large')
    const doc = parseGodotText(new TextDecoder('utf-8').decode(bytes), { keepScene: true })

    signal?.throwIfAborted()
    const up = await projectDepth(access, file)
    const slice = doc.extResources.slice(0, MAX_LISTED)
    const refForExt = slice.map((e) => {
      const rest = up === null ? null : resRemainder(e.path)
      return up !== null && rest !== null ? '../'.repeat(up) + rest : relativeResourceRef(e.path)
    })
    const uniqueExtRefs: string[] = []
    const seenExtRefs = new Set<string>()
    for (const ref of refForExt) {
      if (ref === null || seenExtRefs.has(ref)) continue
      if (uniqueExtRefs.length >= MAX_RESOLVED) break
      seenExtRefs.add(ref)
      uniqueExtRefs.push(ref)
    }
    const resolveBatch = async (refs: string[]): Promise<(FileDoc | null)[]> => {
      if (refs.length === 0) return []
      signal?.throwIfAborted()
      if (typeof access.resolveSiblings === 'function') {
        return access.resolveSiblings(file.id, refs)
      }
      const out: (FileDoc | null)[] = []
      for (const ref of refs) {
        signal?.throwIfAborted()
        try {
          out.push(await access.resolveSibling(file.id, ref))
        } catch (e) {
          if (!(e instanceof OffLimitsRefError || e instanceof CodeFileExcludedError)) throw e
          out.push(null)
        }
      }
      return out
    }
    const resolved = new Map<string, string | number | null>()
    if (uniqueExtRefs.length > 0) {
      const batch = await resolveBatch(uniqueExtRefs)
      for (let idx = 0; idx < uniqueExtRefs.length; idx++) {
        resolved.set(uniqueExtRefs[idx]!, batch[idx]?.id ?? null)
      }
    }
    let truncated = false
    const extResources: { type: string; path: string; fileRecordId: string | number | null; uid?: string }[] = []
    for (let idx = 0; idx < slice.length; idx++) {
      const e = slice[idx]!
      const ref = refForExt[idx] ?? null
      const id = ref !== null ? (resolved.get(ref) ?? null) : null
      if (e.type.length > LIMITS.storedString || e.path.length > LIMITS.storedString) truncated = true
      const entry: (typeof extResources)[number] = { type: capText(e.type), path: capText(e.path), fileRecordId: id }
      if (e.uid !== undefined && isGodotUid(e.uid)) entry.uid = e.uid
      extResources.push(entry)
    }

    // Settings are looked up apart: from any ext resource, however far down the list, and by their
    // literal names.
    const mapNodes = mapNodesOf(doc)
    const settingsPaths: string[] = []
    const settingsRefs: string[] = []
    const seenSettings = new Set<string>()
    for (const node of mapNodes.nodes) {
      const p = node.settingsPath
      if (up === null || p === undefined || seenSettings.has(p)) continue
      const segments = resSegments(p)
      if (segments.length === 0) continue
      if (settingsPaths.length >= MAX_SETTINGS_LOOKUPS) break
      seenSettings.add(p)
      settingsPaths.push(p)
      settingsRefs.push('../'.repeat(up) + literalRef(segments.join('/')))
    }
    const settings = new Map<string, string | number | null>()
    if (settingsRefs.length > 0) {
      const batch = await resolveBatch(settingsRefs)
      for (let idx = 0; idx < settingsPaths.length; idx++) {
        settings.set(settingsPaths[idx]!, batch[idx]?.id ?? null)
      }
    }
    for (const node of mapNodes.nodes) {
      if (node.settingsPath === undefined) continue
      const id = settings.get(node.settingsPath)
      if (id !== null && id !== undefined) node.settingsFileRecordId = id
    }
    const funcGodot = funcGodotDirs(doc)
    const scriptClassCut = (doc.scriptClass ?? '').length > LIMITS.storedString
    if (mapNodes.cut || funcGodot.cut || scriptClassCut) truncated = true
    const links = referencesOf(doc, file, up)
    if (links.cut) truncated = true

    // A Map: node types are untrusted keys (`constructor`, `__proto__`, ...).
    const counts = new Map<string, number>()
    for (const n of doc.nodes) if (n.type) counts.set(n.type, (counts.get(n.type) ?? 0) + 1)
    const types = new Set(counts.keys())
    const typeEntries = [...counts].slice(0, LIMITS.storedKeys).map(([k, v]) => [capText(k), v] as const)
    if (counts.size > LIMITS.storedKeys || [...counts.keys()].some((k) => k.length > LIMITS.storedString)) truncated = true
    const nodeTypes = Object.fromEntries(typeEntries)
    const resType = doc.resourceType ?? ''
    const allSubTypes = [...new Set(doc.subResources.map((s) => s.type).filter(Boolean))]
    if (allSubTypes.length > LIMITS.storedKeys || allSubTypes.some((s) => s.length > LIMITS.storedString)) truncated = true
    const subTypes = allSubTypes.slice(0, LIMITS.storedKeys).map(capText)

    const material: GodotMaterialData | null = extractGodotMaterial(doc)
    if (doc.resourcePropsTruncated) truncated = true

    const scene3d = doc.kind === 'scene' ? extractGodotScene3d(doc) : null
    if (scene3d?.truncated) truncated = true
    const scene2d = doc.kind === 'scene' ? extractGodotScene2d(doc) : null
    if (scene2d?.truncated) truncated = true
    const primitiveMesh = doc.kind === 'resource' ? extractGodotPrimitiveMesh(doc) : undefined
    const environment = doc.kind === 'resource' ? extractGodotEnvironment(doc) : undefined
    const tileSet = doc.kind === 'resource' ? extractGodotTileSet(doc) : null

    const extIdToFileId = new Map<string, string | number | null>()
    doc.extResources.slice(0, MAX_LISTED).forEach((e, idx) => {
      const stored = extResources[idx]
      if (stored && !extIdToFileId.has(e.id)) extIdToFileId.set(e.id, stored.fileRecordId)
    })
    const rawSf = resType === 'SpriteFrames' ? extractGodotSpriteFrames(doc) : []
    const spriteFrames = rawSf.length
      ? rawSf.map((anim) => ({
          name: capText(anim.name),
          speed: anim.speed,
          loop: anim.loop,
          frames: anim.frames.map((fr) => ({
            fileRecordId: extIdToFileId.get(fr.extId) ?? null,
            ...(Math.abs(fr.duration - 1) > 1e-4 ? { duration: fr.duration } : {}),
            ...(fr.region ? { region: fr.region } : {}),
          })),
        }))
      : undefined

    const metadata: Record<string, unknown> = {
      kind: doc.kind,
      nodeCount: doc.nodes.length,
      rootType: doc.nodes[0]?.type ? capText(doc.nodes[0].type) : null,
      nodeTypes,
      extResources,
      subResourceTypes: subTypes,
      embeddedCodeSkipped: doc.embeddedCodeSkipped,
    }
    if (doc.extResources.length > MAX_LISTED) metadata.extResourcesTotal = doc.extResources.length
    if (doc.nodes[0] && doc.nodes[0].parent === undefined && doc.nodes[0].instance !== undefined) metadata.rootInstancesScene = true
    if (doc.format !== undefined) metadata.format = doc.format
    if (links.rejected) metadata.rejectedReferences = links.rejected
    if (doc.uid) metadata.uid = capText(doc.uid)
    if (doc.resourceType) metadata.resourceType = capText(doc.resourceType)
    if (doc.scriptClass && !scriptClassCut) metadata.scriptClass = doc.scriptClass
    if (material) metadata.material = material
    if (scene3d) metadata.scene3d = scene3d
    if (scene2d) metadata.scene2d = scene2d
    if (primitiveMesh) metadata.primitiveMesh = primitiveMesh
    if (environment) metadata.environment = environment
    if (tileSet) metadata.tileSet = tileSet
    if (spriteFrames) metadata.spriteFrames = spriteFrames
    if (mapNodes.nodes.length) metadata.mapNodes = mapNodes.nodes
    if (Object.keys(funcGodot.dirs).length) metadata.funcGodot = funcGodot.dirs
    const unresolvedRefs = extResources
      .filter((e) => e.fileRecordId === null)
      .map((e) => e.path)
      .slice(0, 16)
    metadata.diagnostics = {
      hasProjectRoot: up !== null,
      unresolvedCount: extResources.filter((e) => e.fileRecordId === null).length,
      ...(unresolvedRefs.length ? { unresolvedRefs } : {}),
    }
    if (truncated || doc.extResources.length > MAX_LISTED || (doc.uid ?? '').length > LIMITS.storedString || (doc.resourceType ?? '').length > LIMITS.storedString) metadata.truncated = true

    const tags = ['godot', doc.kind === 'scene' ? 'godot-scene' : 'godot-resource']
    const hasMesh =
      MESH_NODES.some((t) => types.has(t)) ||
      doc.extResources.some((e) => (e.type === 'PackedScene' || e.type === 'Mesh') && MESH_PATH.test(e.path))
    if (hasMesh) tags.push('has-mesh')
    if (SPRITE_NODES.some((t) => types.has(t)) || resType === 'SpriteFrames') tags.push('has-sprite')
    if (scene2d) tags.push(scene2d.sceneKind === 'ui' ? 'godot-ui' : 'godot-2d')
    if (types.has('TileMapLayer') || types.has('TileMap') || resType === 'TileSet') tags.push('has-tilemap')
    if ([...types].some((t) => CSG_NODE_SET.has(t))) tags.push('has-csg')
    if ([...types].some((t) => COLLIDER_NODE_SET.has(t))) tags.push('has-collider')
    if (types.has('AnimationPlayer') || types.has('AnimatedSprite2D') || types.has('AnimatedSprite3D') || types.has('AnimatedSprite') || resType === 'Animation' || resType === 'SpriteFrames') {
      tags.push('animated')
    }
    if (/Material(2D|3D)?$/.test(resType) || resType === 'VisualShader' || material) {
      tags.push('material')
      if (material) {
        tags.push('godot-material')
        if (material.materialType === 'StandardMaterial3D') tags.push('material:pbr')
        else if (material.materialType === 'ORMMaterial3D') tags.push('material:pbr', 'material:orm')
        else if (material.materialType === 'CanvasItemMaterial') tags.push('material:canvas')
        else if (material.materialType === 'ProceduralSkyMaterial' || material.materialType === 'PanoramaSkyMaterial' || material.materialType === 'PhysicalSkyMaterial') tags.push('material:sky')
        else if (material.materialType === 'ShaderMaterial') tags.push('material:shader-backed')
        else if (material.materialType === 'VisualShader') tags.push('material:visual-shader')

        if (material.materialType === 'StandardMaterial3D' || material.materialType === 'ORMMaterial3D') {
          if (material.shadingMode === 'unshaded') tags.push('material:unlit')
          if (material.transparency === 'alpha' || material.transparency === 'alpha-depth-pre-pass') tags.push('material:alpha-blend')
          else if (material.transparency === 'alpha-scissor' || material.transparency === 'alpha-hash') tags.push('material:alpha-mask')
          if (material.cullMode === 'disabled') tags.push('material:double-sided')
        }
        // Check if any referenced external texture failed to resolve by path (when project.godot exists).
        if (up !== null) {
          const resolvedIds = new Set(extResources.filter((e) => e.fileRecordId !== null).map((e) => e.path))
          const extTex = materialExternalTextures(material)
          if (extTex.some((t) => !resolvedIds.has(t.ref.path))) tags.push('material:missing-textures')
        }
      }
    }
    const scope = up === null ? '' : projectScope(file, up)
    const keys = doc.uid !== undefined && isGodotUid(doc.uid) ? [scope ? { key: doc.uid, scope } : { key: doc.uid }] : []
    return { tags, metadata, references: links.refs, keys }
  },
}
