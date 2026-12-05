/**
 * The facts card for Unreal `.uasset`, `.umap`, `.uproject` and `.uplugin` files: turns stored
 * `unreal` or `unreal-project` metadata into plain words. Pure: no file is opened; every value
 * from the database is checked, capped and shown as text only.
 */
import type { FileKind } from '@/lib/fileKind'

export interface UnrealFacts {
  title: 'Unreal asset' | 'Unreal level' | 'Unreal project' | 'Unreal plugin'
  rows: { label: string; value: string }[]
  listHeading?: string
  items: string[]
  warnings: string[]
}

type Raw = Record<string, unknown>

const MAX_TEXT = 200
const MAX_ITEMS = 12
const PKG_FILTER_EDITOR_ONLY = 0x80000000
const PKG_UNVERSIONED_PROPERTIES = 0x00002000
const PKG_CONTAINS_MAP = 0x00020000

const isRaw = (v: unknown): v is Raw => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
const num = (n: number) => n.toLocaleString('en-US')
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

const text = (v: unknown, max = MAX_TEXT): string | null => {
  if (typeof v !== 'string') return null
  const clean = v.slice(0, max * 2).replace(CONTROL, '').trim()
  return clean ? (clean.length > max ? `${clean.slice(0, max)}...` : clean) : null
}

function ue5ReleaseHint(ue5: number): string | null {
  if (ue5 >= 1000 && ue5 <= 1004) return 'UE 5.0'
  if (ue5 >= 1005 && ue5 <= 1008) return 'UE 5.1–5.2'
  if (ue5 === 1009) return 'UE 5.3'
  if (ue5 >= 1010 && ue5 <= 1013) return 'UE 5.4'
  if (ue5 === 1014) return 'UE 5.5'
  if (ue5 >= 1015 && ue5 <= 1016) return 'UE 5.6'
  if (ue5 >= 1017 && ue5 <= 1018) return 'UE 5.7'
  return null
}

function actorClassesOf(v: unknown): string[] {
  if (!isRaw(v)) return []
  const out: { type: string; n: number }[] = []
  let seen = 0
  for (const key of Object.keys(v)) {
    if (++seen > 600) break
    const n = count(v[key])
    const type = text(key)
    if (n && type) out.push({ type, n })
  }
  return out
    .sort((a, b) => b.n - a.n || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0))
    .slice(0, 8)
    .map((t) => `${t.type} x ${num(t.n)}`)
}

function unrealAssetFacts(d: Raw): UnrealFacts | null {
  if (typeof d.supported !== 'boolean') return null
  const isMap = d.isMap === true || d.assetClass === 'World'
  const title: UnrealFacts['title'] = isMap ? 'Unreal level' : 'Unreal asset'
  const rows: UnrealFacts['rows'] = []
  const warnings: string[] = []

  if (!d.supported) {
    const reason = text(d.unsupportedReason)
    const ue4 = typeof d.fileVersionUE4 === 'number' && Number.isFinite(d.fileVersionUE4) ? d.fileVersionUE4 : null
    const ue5 = typeof d.fileVersionUE5 === 'number' && Number.isFinite(d.fileVersionUE5) ? d.fileVersionUE5 : null
    const legacy = typeof d.legacyVersion === 'number' && Number.isFinite(d.legacyVersion) ? d.legacyVersion : null
    if (reason === 'unversioned') {
      rows.push({ label: 'Status', value: 'Unversioned cooked package' })
      warnings.push('Cooked packages with stripped version headers cannot be inspected without a mappings file.')
    } else if (reason === 'legacy-ue4') {
      rows.push({ label: 'Status', value: 'Legacy Unreal Engine 4 package' })
      warnings.push('GameGrid inspects Unreal Engine 5 package headers only.')
    } else {
      rows.push({ label: 'Status', value: 'Unsupported package version' })
      warnings.push('This package uses a version GameGrid does not recognize yet.')
    }
    const verParts: string[] = []
    if (ue5 !== null) verParts.push(`UE5 v${ue5}`)
    if (ue4 !== null) verParts.push(`UE4 v${ue4}`)
    if (legacy !== null) verParts.push(`legacy ${legacy}`)
    if (verParts.length) rows.push({ label: 'Header version', value: verParts.join(', ') })
    return { title, rows, items: [], warnings }
  }

  const assetClass = text(d.assetClass)
  if (assetClass) rows.push({ label: 'Asset class', value: assetClass })
  const assetName = text(d.assetName)
  if (assetName) rows.push({ label: 'Primary export', value: assetName })
  const pkgName = text(d.packageName)
  if (pkgName) rows.push({ label: 'Package path', value: pkgName })

  const ue5 = count(d.fileVersionUE5)
  if (ue5 !== null) {
    const hint = ue5ReleaseHint(ue5)
    rows.push({ label: 'Engine format', value: hint ? `UE5 object v${ue5} (${hint})` : `UE5 object v${ue5}` })
  }

  const flags = typeof d.packageFlags === 'number' && Number.isFinite(d.packageFlags) ? d.packageFlags >>> 0 : 0
  const flagLabels: string[] = []
  if ((flags & PKG_FILTER_EDITOR_ONLY) !== 0) flagLabels.push('Cooked (editor-only stripped)')
  if ((flags & PKG_UNVERSIONED_PROPERTIES) !== 0) flagLabels.push('Unversioned properties')
  if ((flags & PKG_CONTAINS_MAP) !== 0) flagLabels.push('Contains map')
  if (d.hasWorldPartition === true) flagLabels.push('World Partition')
  if (flagLabels.length) rows.push({ label: 'Package flags', value: flagLabels.join(', ') })

  const names = count(d.names)
  const imports = count(d.imports)
  const exports = count(d.exports)
  if (names !== null && imports !== null && exports !== null) {
    rows.push({ label: 'Tables', value: `${num(names)} names, ${num(imports)} imports, ${num(exports)} exports` })
  }

  const actorCount = count(d.actorCount)
  if (isMap && actorCount !== null) {
    rows.push({ label: 'Actors in PersistentLevel', value: num(actorCount) })
  }

  let listHeading: string | undefined
  let items: string[] = []
  if (isMap) {
    items = actorClassesOf(d.actorClasses)
    if (items.length) listHeading = 'Most common actor classes'
  }
  if (items.length === 0 && Array.isArray(d.importClasses)) {
    items = d.importClasses.map((x) => text(x)).filter((x): x is string => x !== null).slice(0, 8)
    if (items.length) listHeading = 'Imported classes'
  }

  if (assetClass === 'ObjectRedirector') {
    warnings.push('This file is an Unreal redirector left behind after a move or rename.')
  }
  if (d.headerTruncated === true) {
    warnings.push('Package header exceeded 8 MB; summary counts are shown without full table details.')
  }
  if (isMap && d.hasWorldPartition === true && actorCount === 0) {
    warnings.push('This level uses World Partition; placed actors are stored in __ExternalActors__.')
  }
  if (d.truncated === true) warnings.push('Some long lists or references were shortened.')
  const rejected = count(d.rejectedReferences)
  if (rejected) {
    warnings.push(`${num(rejected)} ${rejected === 1 ? 'package reference was' : 'package references were'} skipped due to unsafe path characters.`)
  }

  return { title, rows, listHeading, items, warnings }
}

function unrealProjectFacts(d: Raw): UnrealFacts | null {
  if (d.kind !== 'uproject' && d.kind !== 'uplugin') return null
  const isPlugin = d.kind === 'uplugin'
  const rows: UnrealFacts['rows'] = []
  const friendlyName = text(d.friendlyName)
  if (friendlyName) rows.push({ label: 'Name', value: friendlyName })
  const engine = text(d.engineAssociation)
  if (engine) rows.push({ label: 'Engine version', value: engine })
  const versionName = text(d.versionName)
  if (versionName) rows.push({ label: 'Plugin version', value: versionName })
  const category = text(d.category)
  if (category) rows.push({ label: 'Category', value: category })
  const description = text(d.description)
  if (description) rows.push({ label: 'Description', value: description })
  if (isPlugin && typeof d.canContainContent === 'boolean') {
    rows.push({ label: 'Contains content', value: d.canContainContent ? 'Yes' : 'No' })
  }

  const modules = Array.isArray(d.modules) ? d.modules.filter(isRaw) : []
  const plugins = Array.isArray(d.plugins) ? d.plugins.filter(isRaw) : []
  const enabledPlugins = plugins
    .filter((p) => p.enabled !== false)
    .map((p) => text(p.name))
    .filter((n): n is string => n !== null)
  if (modules.length) rows.push({ label: 'Modules', value: num(modules.length) })
  if (plugins.length) {
    rows.push({ label: 'Plugins', value: `${num(enabledPlugins.length)} enabled of ${num(plugins.length)} listed` })
  }

  let listHeading: string | undefined
  let items: string[] = []
  if (enabledPlugins.length) {
    listHeading = 'Enabled plugins'
    items = enabledPlugins.slice(0, MAX_ITEMS)
  } else if (modules.length) {
    listHeading = 'Modules'
    items = modules
      .map((m) => {
        const n = text(m.name)
        const t = text(m.type)
        return n ? (t ? `${n} (${t})` : n) : null
      })
      .filter((x): x is string => x !== null)
      .slice(0, MAX_ITEMS)
  }

  const warnings: string[] = []
  if (d.isBetaVersion === true) warnings.push('Marked as a beta plugin.')
  if (d.truncated === true) warnings.push('Some long lists or text were shortened.')

  return { title: isPlugin ? 'Unreal plugin' : 'Unreal project', rows, listHeading, items, warnings }
}

/** The card for an Unreal analyzer's stored result, or null to show it as raw data. */
export function unrealFacts(analyzer: string, data: unknown): UnrealFacts | null {
  if (!isRaw(data)) return null
  if (analyzer === 'unreal') return unrealAssetFacts(data)
  if (analyzer === 'unreal-project') return unrealProjectFacts(data)
  return null
}

/** Subtype label and FileKind icon hint for an Unreal `file-metadata` row on the file detail page. */
export function unrealSubtypeAndKind(data: unknown): { subtypeLabel: string | null; kindHint: FileKind | undefined } {
  if (!isRaw(data) || data.supported !== true) return { subtypeLabel: null, kindHint: undefined }
  const cls = text(data.assetClass, 64)
  const isMap = data.isMap === true || cls === 'World'
  if (isMap) return { subtypeLabel: cls ?? 'World', kindHint: 'scene' }
  if (!cls) return { subtypeLabel: null, kindHint: undefined }
  if (cls === 'StaticMesh' || cls === 'SkeletalMesh') return { subtypeLabel: cls, kindHint: 'model3d' }
  if (cls.startsWith('Texture')) return { subtypeLabel: cls, kindHint: 'image' }
  if (cls.startsWith('Material')) return { subtypeLabel: cls, kindHint: 'material' }
  if (cls.startsWith('Anim') || cls.startsWith('BlendSpace') || cls.startsWith('AimOffset') || cls === 'PoseAsset' || cls.startsWith('ControlRig')) {
    return { subtypeLabel: cls, kindHint: 'animation' }
  }
  if (cls.startsWith('Sound') || cls.startsWith('MetaSound')) return { subtypeLabel: cls, kindHint: 'audio' }
  return { subtypeLabel: cls, kindHint: undefined }
}
