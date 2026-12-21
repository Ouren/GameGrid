/**
 * Pure view model formatting Unity analyzer (`unity`, `unity-meta`, `unity-project`) metadata into
 * readable, sanitized Facts Blocks. No file I/O; uses shared `cleanFactText`.
 */
import { cleanFactText, factCount, formatFactNum, isRawRecord, type RawRecord } from './sanitize'

export interface UnityFacts {
  title: string
  rows: { label: string; value: string }[]
  listHeading?: string
  items: string[]
  warnings: string[]
}

const MAX_TEXT = 160
const text = (v: unknown) => cleanFactText(v, MAX_TEXT)

function unityAssetFacts(d: RawRecord): UnityFacts | null {
  const kind = text(d.assetKind)
  if (!kind) return null
  const rows: UnityFacts['rows'] = []
  const warnings: string[] = []

  const label = kind === 'scene' ? 'Unity scene' : `Unity ${kind.replace(/-/g, ' ')}`
  const name = text(d.name)
  if (name) rows.push({ label: 'Asset name', value: name })
  rows.push({ label: 'Serialization', value: d.serialized === 'binary' ? 'Binary (metadata only)' : 'Force Text (YAML)' })
  if (d.serialized === 'binary') {
    warnings.push('Switch Unity Project Settings > Editor > Asset Serialization to Force Text to inspect scene/prefab contents and links.')
  }

  const objs = factCount(d.objectCount)
  if (objs && objs > 0) rows.push({ label: 'Objects', value: formatFactNum(objs) })
  const gameObjects = factCount(d.gameObjects)
  if (gameObjects) rows.push({ label: 'GameObjects', value: formatFactNum(gameObjects) })
  const prefabs = factCount(d.prefabInstances)
  if (prefabs) rows.push({ label: 'Prefab instances', value: formatFactNum(prefabs) })
  const meshCount = (factCount(d.meshRenderers) ?? 0) + (factCount(d.skinnedMeshRenderers) ?? 0)
  if (meshCount > 0) rows.push({ label: 'Mesh renderers', value: formatFactNum(meshCount) })
  const lights = factCount(d.lights)
  if (lights) rows.push({ label: 'Lights', value: formatFactNum(lights) })
  const cameras = factCount(d.cameras)
  if (cameras) rows.push({ label: 'Cameras', value: formatFactNum(cameras) })
  const animators = factCount(d.animators)
  if (animators) rows.push({ label: 'Animators', value: formatFactNum(animators) })
  const monos = factCount(d.monoBehaviours)
  if (monos) rows.push({ label: 'MonoBehaviours', value: formatFactNum(monos) })
  const slots = factCount(d.textureSlotCount)
  if (slots) rows.push({ label: 'Texture slots', value: formatFactNum(slots) })
  const durationS = factCount(d.durationS)
  if (durationS !== null) rows.push({ label: 'Duration', value: `${durationS.toFixed(2)} s` })
  const fps = factCount(d.sampleRate)
  if (fps !== null) rows.push({ label: 'Sample rate', value: `${fps} fps` })
  if (d.truncated === true) warnings.push('Large file: scan stopped at the size or line limit.')

  return { title: label[0]!.toUpperCase() + label.slice(1), rows, items: [], warnings }
}

function unityMetaFacts(d: RawRecord): UnityFacts | null {
  const guid = text(d.guid)
  if (!guid) return null
  const rows: UnityFacts['rows'] = [{ label: 'GUID', value: guid }]
  const importer = text(d.importer)
  if (importer) rows.push({ label: 'Importer', value: importer })
  const texType = text(d.textureType)
  if (texType) rows.push({ label: 'Texture type', value: texType })
  const spriteMode = text(d.spriteMode)
  if (spriteMode) rows.push({ label: 'Sprite mode', value: spriteMode })
  const maxTex = factCount(d.maxTextureSize)
  if (maxTex) rows.push({ label: 'Max texture size', value: `${maxTex} px` })
  if (d.crunchCompression === true) rows.push({ label: 'Crunch compression', value: 'Enabled' })
  if (d.isReadable === true) rows.push({ label: 'Read/Write enabled', value: 'Yes' })
  const meshComp = text(d.meshCompression)
  if (meshComp) rows.push({ label: 'Mesh compression', value: meshComp })
  const animType = text(d.animationType)
  if (animType) rows.push({ label: 'Rig animation type', value: animType })
  return { title: 'Unity import settings', rows, items: [], warnings: [] }
}

function unityProjectFacts(d: RawRecord): UnityFacts | null {
  const ver = text(d.editorVersion)
  const pipeline = text(d.renderPipeline)
  if (!ver && !pipeline) return null
  const rows: UnityFacts['rows'] = []
  if (ver) rows.push({ label: 'Unity version', value: ver })
  if (pipeline) rows.push({ label: 'Render pipeline', value: pipeline })
  const pkgCount = factCount(d.packageCount)
  if (pkgCount !== null) rows.push({ label: 'Packages', value: formatFactNum(pkgCount) })
  const items = Array.isArray(d.packages) ? d.packages.map((x) => text(x)).filter((x): x is string => Boolean(x)).slice(0, 12) : []
  return {
    title: 'Unity project',
    rows,
    ...(items.length ? { listHeading: 'Packages' } : {}),
    items,
    warnings: [],
  }
}

/** Converts a `file-metadata` row for `unity`, `unity-meta`, or `unity-project` into display facts. */
export function unityFacts(analyzer: string, data: unknown): UnityFacts | null {
  if (!isRawRecord(data)) return null
  if (analyzer === 'unity') return unityAssetFacts(data)
  if (analyzer === 'unity-meta') return unityMetaFacts(data)
  if (analyzer === 'unity-project') return unityProjectFacts(data)
  return null
}
