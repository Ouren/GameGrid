/**
 * Pure engine-native path formatter for 1-click copy buttons (`OpenReveal`):
 * converts repository-relative file paths to Godot `res://`, Unity `Assets/...`,
 * and Unreal `/Game/...` object paths. Zero Node/fs imports.
 */

export type EnginePathHint = 'godot' | 'unity' | 'unreal' | 'gamemaker'

export interface EnginePathCopy {
  id: 'rel' | 'godot' | 'unity' | 'unreal'
  label: string
  value: string
}

const GODOT_EXTS = new Set(['tscn', 'escn', 'tres', 'scn', 'gdshader', 'gdshaderinc', 'import', 'godot'])

function extOf(relPath: string): string {
  const base = relPath.split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : ''
}

function subPathFromSegment(relPath: string, segment: string): string | null {
  const lower = relPath.toLowerCase()
  const segLower = segment.toLowerCase()
  if (lower.startsWith(`${segLower}/`)) return relPath
  const needle = `/${segLower}/`
  const idx = lower.indexOf(needle)
  return idx >= 0 ? relPath.slice(idx + 1) : null
}

/**
 * Builds copyable path targets for a file's indexed relative path.
 * Deduplicates identical targets (for example when `relPath` already starts with `Assets/`).
 */
export function buildEnginePathCopies(
  relPath: string,
  opts?: { engineHint?: EnginePathHint | null },
): EnginePathCopy[] {
  const norm = relPath
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '')
    .trim()
  if (!norm) return []

  const copies: EnginePathCopy[] = [{ id: 'rel', label: 'Copy path', value: norm }]
  const seenValues = new Set<string>([norm])
  const ext = extOf(norm)
  const hint = opts?.engineHint ?? null

  if (hint === 'godot' || GODOT_EXTS.has(ext)) {
    const val = `res://${norm}`
    if (!seenValues.has(val)) {
      copies.push({ id: 'godot', label: 'Copy res://', value: val })
      seenValues.add(val)
    }
  }

  const unitySub = subPathFromSegment(norm, 'Assets')
  if (unitySub && !seenValues.has(unitySub)) {
    copies.push({ id: 'unity', label: 'Copy Assets/…', value: unitySub })
    seenValues.add(unitySub)
  }

  const ueContent = subPathFromSegment(norm, 'Content')
  const isUeAsset = hint === 'unreal' || ext === 'uasset' || ext === 'umap'
  if (ueContent || isUeAsset) {
    const rawInside = ueContent ? ueContent.replace(/^content\//i, '') : norm
    const cleaned = rawInside.replace(/\.(?:uasset|umap)$/i, '')
    if (cleaned) {
      const val = `/Game/${cleaned}`
      if (!seenValues.has(val)) {
        copies.push({ id: 'unreal', label: 'Copy /Game/…', value: val })
        seenValues.add(val)
      }
    }
  }

  return copies
}
