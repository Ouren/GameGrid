/**
 * Clean-room, bounded reader for Unity `.meta` sidecar files.
 * Browser-safe and server-safe (no Node `fs`); stops within 64 KiB and 4,000 lines.
 */

export const UNITY_META_MAX_BYTES = 64 * 1024
const MAX_LINES = 4_000

const TEXTURE_TYPES: Readonly<Record<string, string>> = {
  '0': 'Default',
  '1': 'Normal map',
  '2': 'Editor GUI',
  '4': 'Cookie',
  '6': 'Lightmap',
  '7': 'Single Channel',
  '8': 'Sprite',
  '10': 'Directional Lightmap',
  '11': 'Shadowmask',
}

const SPRITE_MODES: Readonly<Record<string, string>> = {
  '1': 'Single',
  '2': 'Multiple',
  '3': 'Polygon',
}

const MESH_COMPRESSIONS: Readonly<Record<string, string>> = {
  '0': 'Off',
  '1': 'Low',
  '2': 'Medium',
  '3': 'High',
}

const ANIMATION_TYPES: Readonly<Record<string, string>> = {
  '0': 'None',
  '1': 'Legacy',
  '2': 'Generic',
  '3': 'Humanoid',
}

export interface UnityMetaInfo {
  guid: string
  fileFormatVersion?: number
  folderAsset?: boolean
  importer?: string
  textureType?: string
  spriteMode?: string
  maxTextureSize?: number
  crunchCompression?: boolean
  isReadable?: boolean
  meshCompression?: string
  animationType?: string
  truncated?: boolean
}

const positiveInt = (s: string | undefined): number | undefined => {
  if (!s) return undefined
  const n = Number(s)
  return Number.isInteger(n) && n > 0 ? n : undefined
}

/** Parses a Unity `.meta` sidecar; returns null when the text is not a Unity meta file. */
export function parseUnityMeta(text: string): UnityMetaInfo | null {
  const lines = text.split(/\r?\n/)
  const limit = Math.min(lines.length, MAX_LINES)
  let truncated = lines.length > MAX_LINES

  let guid: string | undefined
  let fileFormatVersion: number | undefined
  let folderAsset = false
  let importer: string | undefined
  let textureType: string | undefined
  let spriteMode: string | undefined
  let maxTextureSize: number | undefined
  let crunchCompression: boolean | undefined
  let isReadable: boolean | undefined
  let meshCompression: string | undefined
  let animationType: string | undefined

  for (let i = 0; i < limit; i++) {
    const raw = lines[i]!
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const topImporter = /^([A-Za-z][A-Za-z0-9_]*Importer):(?:\s*\{\s*\})?$/.exec(raw)
    if (topImporter) {
      if (!importer) importer = topImporter[1]!.slice(0, 64)
      continue
    }

    const kv = /^([A-Za-z][A-Za-z0-9_]*):\s*(.*)$/.exec(trimmed)
    if (!kv) continue
    const key = kv[1]!
    const val = kv[2]!.trim()

    if (key === 'guid' && /^[0-9a-fA-F]{32}$/.test(val)) {
      guid = val.toLowerCase()
    } else if (key === 'fileFormatVersion') {
      const n = positiveInt(val)
      if (n !== undefined) fileFormatVersion = n
    } else if (key === 'folderAsset' && val.toLowerCase() === 'yes') {
      folderAsset = true
    } else if (key === 'textureType') {
      textureType = TEXTURE_TYPES[val]
    } else if (key === 'spriteMode') {
      spriteMode = SPRITE_MODES[val]
    } else if (key === 'maxTextureSize') {
      maxTextureSize = positiveInt(val)
    } else if (key === 'crunchedCompression') {
      if (val === '1' || val === 'true') crunchCompression = true
      else if (val === '0' || val === 'false') crunchCompression = false
    } else if (key === 'isReadable' || key === 'm_IsReadable') {
      if (val === '1' || val === 'true') isReadable = true
      else if (val === '0' || val === 'false') isReadable = false
    } else if (key === 'meshCompression') {
      meshCompression = MESH_COMPRESSIONS[val]
    } else if (key === 'animationType') {
      animationType = ANIMATION_TYPES[val]
    }
  }

  if (!guid) return null
  if (text.length >= UNITY_META_MAX_BYTES) truncated = true

  return {
    guid,
    ...(fileFormatVersion !== undefined ? { fileFormatVersion } : {}),
    ...(folderAsset ? { folderAsset: true } : {}),
    ...(importer ? { importer } : {}),
    ...(textureType ? { textureType } : {}),
    ...(spriteMode ? { spriteMode } : {}),
    ...(maxTextureSize !== undefined ? { maxTextureSize } : {}),
    ...(crunchCompression !== undefined ? { crunchCompression } : {}),
    ...(isReadable !== undefined ? { isReadable } : {}),
    ...(meshCompression ? { meshCompression } : {}),
    ...(animationType ? { animationType } : {}),
    ...(truncated ? { truncated: true } : {}),
  }
}
