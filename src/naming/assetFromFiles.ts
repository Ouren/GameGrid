/**
 * What the Create asset form fills in from the selected files: a name and a type, from index data only (the
 * file's name, its folder, its class) and the project's naming schema. No file is opened. Browser-safe.
 *
 * The schema marks the asset's name with a token called `asset`, a version marker with `version`, and the asset's
 * type with `type`, as in `T_{asset:pascal}_{map:D|N}.png` or `{asset:pascal}_{type:prop|vfx}_v{version:##}.fbx`.
 * It is read with evaluateName, the same function the file page's Naming section uses.
 */
import { classesOf } from './classes'
import { evaluateName } from './evaluate'
import type { NamingSchema } from './schema'

export const ASSET_TYPES = ['character', 'environment', 'prop', 'vfx', 'ui', 'audio', 'animation', 'other'] as const
export type AssetType = (typeof ASSET_TYPES)[number]

export interface FileFact {
  name: string
  relPath: string
  /** The indexer's class: asset, engine-binary or code. */
  class?: string | null
}

export interface AssetSuggestion {
  name: string
  type: AssetType
  /** The schema named the asset (not only the file name). */
  bySchema: boolean
}

const SEPARATORS = '_-. '
const isType = (v: string): v is AssetType => (ASSET_TYPES as readonly string[]).includes(v)
const tokenOf = (parsed: Record<string, string>, name: string): string | undefined => {
  const key = Object.keys(parsed).find((k) => k.toLowerCase() === name)
  return key === undefined ? undefined : parsed[key]
}

/** The file's name without its last extension, otherwise as it is (not tidied, not re-cased). */
export function baseName(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot > 0 ? fileName.slice(0, dot) : fileName
}

const folderName = (relPath: string): string => {
  const parts = relPath.split('/')
  return parts.length > 1 ? parts[parts.length - 2]! : ''
}

interface One {
  name: string
  fromSchema: boolean
  type: AssetType | null
}

function nameAndType(f: FileFact, schema: NamingSchema): One {
  const base = baseName(f.name)
  const result = evaluateName(f.relPath, f.class, schema)
  const parsed = result.status === 'not-covered' ? {} : result.parsed
  const asset = tokenOf(parsed, 'asset')
  const version = tokenOf(parsed, 'version')
  let name = base
  let fromSchema = false
  if (asset) {
    name = asset
    fromSchema = true
  } else if (version) {
    // The schema marks a version but no asset: the name is the file's, without the marker and the separator before it.
    const at = base.lastIndexOf(version)
    if (at > 0) {
      // The marker is its captured number and the "v", "ver" or "version" the pattern writes before it.
      name = (base.slice(0, at).replace(/[_\-. ]+(?:version|ver|v)$/i, '').replace(/[_\-. ]+$/, '') + base.slice(at + version.length)).replace(/[_\-. ]+$/, '')
      fromSchema = true
    }
  }
  const typed = (tokenOf(parsed, 'type') ?? '').toLowerCase()
  let type: AssetType | null = isType(typed) ? typed : null
  if (!type && classesOf(f.relPath, f.class).has('audio')) type = 'audio'
  if (!type) {
    const folder = folderName(f.relPath).toLowerCase()
    if (isType(folder) && folder !== 'other') type = folder
  }
  return { name: name || base || f.name, fromSchema, type }
}

const commonStart = (names: string[]): string => {
  let prefix = names[0] ?? ''
  for (const n of names.slice(1)) {
    let i = 0
    while (i < prefix.length && i < n.length && prefix[i] === n[i]) i++
    prefix = prefix.slice(0, i)
  }
  let end = prefix.length
  while (end > 0 && SEPARATORS.includes(prefix[end - 1]!)) end--
  return prefix.slice(0, end)
}

/** A name and a type for a new asset made of these files. With none selected: an empty name and "other". */
export function suggestAsset(files: readonly FileFact[], schema: NamingSchema): AssetSuggestion {
  if (!files.length) return { name: '', type: 'other', bySchema: false }
  const ones = files.map((f) => nameAndType(f, schema))
  const types = ones.map((o) => o.type)
  const first = types[0]
  const type: AssetType = first && types.every((t) => t === first) ? first : 'other'
  if (ones.length === 1) return { name: ones[0]!.name, type, bySchema: ones[0]!.fromSchema }
  const named = new Set(ones.filter((o) => o.fromSchema).map((o) => o.name))
  if (ones.every((o) => o.fromSchema) && named.size === 1) return { name: [...named][0]!, type, bySchema: true }
  const start = commonStart(ones.map((o) => o.name))
  if (start.length >= 3) return { name: start, type, bySchema: false }
  return { name: ones[0]!.name, type, bySchema: ones[0]!.fromSchema }
}

/** Another asset of the project with this name, ignoring case and surrounding spaces. */
export function sameNamedAsset<T extends { name: string }>(assets: readonly T[], name: string): T | undefined {
  const want = name.trim().toLowerCase()
  return want ? assets.find((a) => a.name.trim().toLowerCase() === want) : undefined
}
