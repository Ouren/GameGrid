/**
 * Clean-room, bounded streaming line scanner for Unity Force-Text YAML assets
 * (`.unity`, `.prefab`, `.mat`, `.asset`, `.anim`, `.controller`, `.playable`, etc.).
 * Browser-safe and server-safe (no Node `fs`); handles 64-bit YAML fileIDs safely as text and
 * resolves external references strictly by 32-hex GUID (never reads scripts or shaders).
 */

export const UNITY_YAML_MAX_BYTES = 16 * 1024 * 1024
const MAX_LINES = 250_000
const MAX_REFS = 2_000

export const UNITY_YAML_EXTS: ReadonlySet<string> = new Set([
  'unity',
  'prefab',
  'mat',
  'asset',
  'anim',
  'controller',
  'overridecontroller',
  'playable',
  'spriteatlas',
  'rendertexture',
  'physicmaterial',
])

export type UnityRefKind = 'prefab' | 'material' | 'texture' | 'mesh' | 'audio' | 'animation' | 'script' | 'shader' | 'uses'

export interface UnityYamlRef {
  guid: string
  kind: UnityRefKind
}

export type UnityAssetKind =
  | 'scene'
  | 'prefab'
  | 'material'
  | 'asset'
  | 'animation'
  | 'animator-controller'
  | 'playable'
  | 'sprite-atlas'
  | 'render-texture'
  | 'physics-material'

export interface UnityYamlInfo {
  assetKind: UnityAssetKind
  serialized: 'text' | 'binary'
  objectCount: number
  gameObjects?: number
  prefabInstances?: number
  meshRenderers?: number
  skinnedMeshRenderers?: number
  lights?: number
  cameras?: number
  animators?: number
  audioSources?: number
  colliders?: number
  monoBehaviours?: number
  name?: string
  sampleRate?: number
  durationS?: number
  textureSlotCount?: number
  references: UnityYamlRef[]
  truncated?: boolean
}

const ASSET_KIND_BY_EXT: Readonly<Record<string, UnityAssetKind>> = {
  unity: 'scene',
  prefab: 'prefab',
  mat: 'material',
  asset: 'asset',
  anim: 'animation',
  controller: 'animator-controller',
  overridecontroller: 'animator-controller',
  playable: 'playable',
  spriteatlas: 'sprite-atlas',
  rendertexture: 'render-texture',
  physicmaterial: 'physics-material',
}

const COLLIDER_CLASS_IDS = new Set([58, 60, 61, 62, 64, 65, 70, 135, 136])
const BUILTIN_GUID_RE = /^0{16}[ef0]0{15}$/i

export function unityAssetKindForExt(ext: string): UnityAssetKind {
  return ASSET_KIND_BY_EXT[ext.toLowerCase().replace(/^\./, '')] ?? 'asset'
}

/** True when bytes start with optional UTF-8 BOM followed by `%YAML 1.`. */
export function isUnityYamlText(bytes: Uint8Array): boolean {
  let at = 0
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) at = 3
  if (bytes.length - at < 7) return false
  const prefix = String.fromCharCode(
    bytes[at]!,
    bytes[at + 1]!,
    bytes[at + 2]!,
    bytes[at + 3]!,
    bytes[at + 4]!,
    bytes[at + 5]!,
    bytes[at + 6]!,
  )
  return prefix === '%YAML 1'
}

function classifyRefKey(key: string): UnityRefKind {
  if (key === 'm_Shader') return 'shader'
  if (key === 'm_Script') return 'script'
  if (key === 'm_Texture' || key.endsWith('Texture') || key.endsWith('Map') || key === 'm_Sprite') return 'texture'
  if (key === 'm_Mesh' || key === 'm_SharedMesh') return 'mesh'
  if (key === 'm_Materials' || key === 'm_Material') return 'material'
  if (key === 'm_SourcePrefab' || key === 'm_ParentPrefab') return 'prefab'
  if (key === 'm_Controller' || key === 'm_Motion' || key === 'm_Animation') return 'animation'
  if (key === 'm_audioClip' || key === 'm_AudioClip') return 'audio'
  return 'uses'
}

function refPriority(kind: UnityRefKind): number {
  return kind === 'uses' ? 0 : 1
}

/** Scans a Unity Force-Text YAML asset into structured scene/component/asset metrics and GUID refs. */
export function parseUnityYaml(text: string, ext: string, preSplitLines?: string[]): UnityYamlInfo {
  const assetKind = unityAssetKindForExt(ext)
  const lines = preSplitLines ?? text.split(/\r?\n/)
  const limit = Math.min(lines.length, MAX_LINES)
  let truncated = lines.length > MAX_LINES

  let objectCount = 0
  let gameObjects = 0
  let prefabInstances = 0
  let meshRenderers = 0
  let skinnedMeshRenderers = 0
  let lights = 0
  let cameras = 0
  let animators = 0
  let audioSources = 0
  let colliders = 0
  let monoBehaviours = 0
  let name: string | undefined
  let sampleRate: number | undefined
  let startTime: number | undefined
  let stopTime: number | undefined
  let inTexEnvs = false
  let texEnvsIndent = 0
  let textureSlotCount = 0

  const refMap = new Map<string, UnityRefKind>()
  let activeKey = ''
  let activeKeyIndent = 0

  for (let i = 0; i < limit; i++) {
    const raw = lines[i]!
    const doc = /^---\s+!u!(\d+)\s+&(-?\d+)/.exec(raw)
    if (doc) {
      objectCount++
      const cid = Number(doc[1])
      if (cid === 1) gameObjects++
      else if (cid === 1001) prefabInstances++
      else if (cid === 23) meshRenderers++
      else if (cid === 137) skinnedMeshRenderers++
      else if (cid === 108) lights++
      else if (cid === 20) cameras++
      else if (cid === 95) animators++
      else if (cid === 82) audioSources++
      else if (COLLIDER_CLASS_IDS.has(cid)) colliders++
      else if (cid === 114) monoBehaviours++
      activeKey = ''
      inTexEnvs = false
      continue
    }

    let indent = 0
    while (indent < raw.length && raw.charCodeAt(indent) === 0x20) indent++
    const trimmed = raw.slice(indent).trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const keyMatch = /^(?:-\s*)?([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(trimmed)
    if (keyMatch) {
      const key = keyMatch[1]!
      const val = keyMatch[2]!
      if (key === 'm_TexEnvs' && val !== '[]') {
        inTexEnvs = true
        texEnvsIndent = indent
      } else if (inTexEnvs && !trimmed.startsWith('-') && indent <= texEnvsIndent && key !== 'm_TexEnvs') {
        inTexEnvs = false
      }
      if (!val.includes('guid:') || key !== 'fileID') {
        activeKey = key
        activeKeyIndent = indent
      }
      if (key === 'm_Name' && !name) {
        const clean = val.replace(/^['"]|['"]$/g, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 128)
        if (clean && !trimmed.startsWith('serializedVersion')) name = clean
      } else if (assetKind === 'animation' && key === 'm_SampleRate') {
        const n = Number(val)
        if (Number.isFinite(n) && n > 0 && n <= 1000) sampleRate = Math.round(n * 1000) / 1000
      } else if (assetKind === 'animation' && key === 'm_StartTime') {
        const n = Number(val)
        if (Number.isFinite(n)) startTime = n
      } else if (assetKind === 'animation' && key === 'm_StopTime') {
        const n = Number(val)
        if (Number.isFinite(n)) stopTime = n
      }
    } else if (indent <= activeKeyIndent && !trimmed.startsWith('-')) {
      activeKey = ''
    }

    const guidMatch = /\bguid:\s*([0-9a-fA-F]{32})\b/.exec(trimmed)
    if (guidMatch) {
      const guid = guidMatch[1]!.toLowerCase()
      if (!BUILTIN_GUID_RE.test(guid)) {
        const kind = classifyRefKey(activeKey)
        const prev = refMap.get(guid)
        if (!prev) {
          if (refMap.size < MAX_REFS) refMap.set(guid, kind)
          else truncated = true
        } else if (refPriority(kind) > refPriority(prev)) {
          refMap.set(guid, kind)
        }
        if (inTexEnvs && activeKey === 'm_Texture') textureSlotCount++
      }
    }
  }

  let durationS: number | undefined
  if (assetKind === 'animation' && stopTime !== undefined) {
    const d = stopTime - (startTime ?? 0)
    if (Number.isFinite(d) && d >= 0 && d < 1e6) durationS = Math.round(d * 1000) / 1000
  }

  const references: UnityYamlRef[] = [...refMap.entries()].map(([guid, kind]) => ({ guid, kind }))

  return {
    assetKind,
    serialized: 'text',
    objectCount,
    ...(gameObjects > 0 ? { gameObjects } : {}),
    ...(prefabInstances > 0 ? { prefabInstances } : {}),
    ...(meshRenderers > 0 ? { meshRenderers } : {}),
    ...(skinnedMeshRenderers > 0 ? { skinnedMeshRenderers } : {}),
    ...(lights > 0 ? { lights } : {}),
    ...(cameras > 0 ? { cameras } : {}),
    ...(animators > 0 ? { animators } : {}),
    ...(audioSources > 0 ? { audioSources } : {}),
    ...(colliders > 0 ? { colliders } : {}),
    ...(monoBehaviours > 0 ? { monoBehaviours } : {}),
    ...(name ? { name } : {}),
    ...(sampleRate !== undefined ? { sampleRate } : {}),
    ...(durationS !== undefined ? { durationS } : {}),
    ...(assetKind === 'material' && textureSlotCount > 0 ? { textureSlotCount } : {}),
    references,
    ...(truncated ? { truncated: true } : {}),
  }
}
