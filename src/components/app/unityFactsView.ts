/**
 * Pure view model formatting Unity analyzer (`unity`, `unity-meta`, `unity-project`) metadata into
 * readable rows for File Detail pages. No file I/O; caps all text and counts.
 */

export interface UnityFacts {
  title: string
  rows: { label: string; value: string }[]
  listHeading?: string
  items: string[]
  warnings: string[]
}

type Raw = Record<string, unknown>

const MAX_TEXT = 160
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

const text = (v: unknown, max = MAX_TEXT): string | null => {
  if (typeof v !== 'string') return null
  const clean = v.slice(0, max * 2).replace(CONTROL, '').trim()
  return clean ? (clean.length > max ? `${clean.slice(0, max)}...` : clean) : null
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
const num = (n: number) => n.toLocaleString('en-US')

function unityAssetFacts(d: Raw): UnityFacts | null {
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

  const objs = count(d.objectCount)
  if (objs && objs > 0) rows.push({ label: 'Objects', value: num(objs) })
  const gameObjects = count(d.gameObjects)
  if (gameObjects) rows.push({ label: 'GameObjects', value: num(gameObjects) })
  const prefabs = count(d.prefabInstances)
  if (prefabs) rows.push({ label: 'Prefab instances', value: num(prefabs) })
  const meshCount = (count(d.meshRenderers) ?? 0) + (count(d.skinnedMeshRenderers) ?? 0)
  if (meshCount > 0) rows.push({ label: 'Mesh renderers', value: num(meshCount) })
  const lights = count(d.lights)
  if (lights) rows.push({ label: 'Lights', value: num(lights) })
  const cameras = count(d.cameras)
  if (cameras) rows.push({ label: 'Cameras', value: num(cameras) })
  const animators = count(d.animators)
  if (animators) rows.push({ label: 'Animators', value: num(animators) })
  const monos = count(d.monoBehaviours)
  if (monos) rows.push({ label: 'MonoBehaviours', value: num(monos) })
  const slots = count(d.textureSlotCount)
  if (slots) rows.push({ label: 'Texture slots', value: num(slots) })
  const durationS = count(d.durationS)
  if (durationS !== null) rows.push({ label: 'Duration', value: `${durationS.toFixed(2)} s` })
  const fps = count(d.sampleRate)
  if (fps !== null) rows.push({ label: 'Sample rate', value: `${fps} fps` })
  if (d.truncated === true) warnings.push('Large file: scan stopped at the size or line limit.')

  return { title: label[0]!.toUpperCase() + label.slice(1), rows, items: [], warnings }
}

function unityMetaFacts(d: Raw): UnityFacts | null {
  const guid = text(d.guid)
  if (!guid) return null
  const rows: UnityFacts['rows'] = [{ label: 'GUID', value: guid }]
  const importer = text(d.importer)
  if (importer) rows.push({ label: 'Importer', value: importer })
  const texType = text(d.textureType)
  if (texType) rows.push({ label: 'Texture type', value: texType })
  const spriteMode = text(d.spriteMode)
  if (spriteMode) rows.push({ label: 'Sprite mode', value: spriteMode })
  const maxTex = count(d.maxTextureSize)
  if (maxTex) rows.push({ label: 'Max texture size', value: `${maxTex} px` })
  if (d.crunchCompression === true) rows.push({ label: 'Crunch compression', value: 'Enabled' })
  if (d.isReadable === true) rows.push({ label: 'Read/Write enabled', value: 'Yes' })
  const meshComp = text(d.meshCompression)
  if (meshComp) rows.push({ label: 'Mesh compression', value: meshComp })
  const animType = text(d.animationType)
  if (animType) rows.push({ label: 'Rig animation type', value: animType })
  return { title: 'Unity import settings', rows, items: [], warnings: [] }
}

function unityProjectFacts(d: Raw): UnityFacts | null {
  const ver = text(d.editorVersion)
  const pipeline = text(d.renderPipeline)
  if (!ver && !pipeline) return null
  const rows: UnityFacts['rows'] = []
  if (ver) rows.push({ label: 'Unity version', value: ver })
  if (pipeline) rows.push({ label: 'Render pipeline', value: pipeline })
  const pkgCount = count(d.packageCount)
  if (pkgCount !== null) rows.push({ label: 'Packages', value: num(pkgCount) })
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
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const raw = data as Raw
  if (analyzer === 'unity') return unityAssetFacts(raw)
  if (analyzer === 'unity-meta') return unityMetaFacts(raw)
  if (analyzer === 'unity-project') return unityProjectFacts(raw)
  return null
}
