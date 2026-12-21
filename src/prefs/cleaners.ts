/**
 * Zero-Zod preference section cleaners shared by `constants.ts` (startup shell `mergeInitialPrefs`)
 * and `schema.ts` (Zod `parsePrefs`). Never imports `zod`, keeping startup bundles lean per the
 * 2026-12-06 startup decision.
 */
import {
  isTheme,
  isTournamentPalette,
  isUiStyle,
  type Theme,
  type TournamentPalette,
  type UiStyle,
} from './appearance'
import {
  cleanTextPreview,
  type TextPreviewPrefs,
} from './textPreview'

export type Density = 'compact' | 'comfortable' | 'spacious'
export type Motion = 'system' | 'reduce' | 'allow'
export type LengthUnit = 'm' | 'cm' | 'mm' | 'in' | 'ft'
export type FileSizeUnit = 'iec' | 'si'
export type LayoutRegion = 'sidebar' | 'tree' | 'meta' | 'aside'
export type FileBrowserSortKey = 'name' | 'relPath' | 'size' | 'assetType' | 'mtimeMs'

export const DENSITIES = ['compact', 'comfortable', 'spacious'] as const
export const MOTIONS = ['system', 'reduce', 'allow'] as const
export const LENGTH_UNITS = ['m', 'cm', 'mm', 'in', 'ft'] as const
export const FILE_SIZE_UNITS = ['iec', 'si'] as const
export const LAYOUT_REGIONS = ['sidebar', 'tree', 'meta', 'aside'] as const
export const FILE_BROWSER_SORT_KEYS = ['name', 'relPath', 'size', 'assetType', 'mtimeMs'] as const

export const LAYOUT_BOUNDS: Record<LayoutRegion, { min: number; max: number; def: number }> = {
  sidebar: { min: 12, max: 30, def: 16 },
  tree: { min: 12, max: 40, def: 22 },
  meta: { min: 20, max: 55, def: 36 },
  aside: { min: 20, max: 55, def: 30 },
}

export const DEFAULT_AUDIO_VOLUME = 0.25
export const MAX_COLUMN_KEYS = 100
export const MAX_COLUMN_KEY_LENGTH = 200
export const MAX_COLUMNS_PER_KEY = 20

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], def: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : def
const clampInt = (v: unknown, min: number, max: number, def: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : def

export function cleanAppearancePref(raw: unknown): { theme: Theme; style: UiStyle; tournamentPalette: TournamentPalette } {
  const r = isObj(raw) ? raw : {}
  return {
    theme: isTheme(r.theme) ? r.theme : 'system',
    style: isUiStyle(r.style) ? r.style : 'classic',
    tournamentPalette: isTournamentPalette(r.tournamentPalette) ? r.tournamentPalette : 'gold',
  }
}

export const cleanDensity = (v: unknown): Density => oneOf(v, DENSITIES, 'comfortable')
export const cleanMotion = (v: unknown): Motion => oneOf(v, MOTIONS, 'system')

export const cleanCurrentProject = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null

export function cleanUnits(raw: unknown): { length: LengthUnit; fileSize: FileSizeUnit } {
  const r = isObj(raw) ? raw : {}
  return {
    length: oneOf(r.length, LENGTH_UNITS, 'm'),
    fileSize: oneOf(r.fileSize, FILE_SIZE_UNITS, 'iec'),
  }
}

export function cleanDiagnostics(raw: unknown): { debugLogging: boolean } {
  const r = isObj(raw) ? raw : {}
  return { debugLogging: typeof r.debugLogging === 'boolean' ? r.debugLogging : false }
}

export function cleanTaskForm(raw: unknown): { moreOpen: boolean } {
  const r = isObj(raw) ? raw : {}
  return { moreOpen: typeof r.moreOpen === 'boolean' ? r.moreOpen : false }
}

export function cleanAudio(raw: unknown): { volume: number } {
  const r = isObj(raw) ? raw : {}
  const vol = typeof r.volume === 'number' && Number.isFinite(r.volume) && r.volume >= 0 && r.volume <= 1
    ? r.volume
    : DEFAULT_AUDIO_VOLUME
  return { volume: vol }
}

export function cleanLayoutRegion(region: LayoutRegion, raw: unknown): { size: number; collapsed: boolean } {
  const b = LAYOUT_BOUNDS[region]
  const r = isObj(raw) ? raw : {}
  const size =
    typeof r.size === 'number' && Number.isFinite(r.size)
      ? Math.min(b.max, Math.max(b.min, r.size))
      : b.def
  return {
    size,
    collapsed: typeof r.collapsed === 'boolean' ? r.collapsed : false,
  }
}

export function cleanLayout(raw: unknown): Record<LayoutRegion, { size: number; collapsed: boolean }> {
  const r = isObj(raw) ? raw : {}
  return {
    sidebar: cleanLayoutRegion('sidebar', r.sidebar),
    tree: cleanLayoutRegion('tree', r.tree),
    meta: cleanLayoutRegion('meta', r.meta),
    aside: cleanLayoutRegion('aside', r.aside),
  }
}

export function cleanColumnMap(raw: unknown): Record<string, number[]> {
  if (!isObj(raw)) return {}
  const entries: [string, number[]][] = []
  for (const [key, value] of Object.entries(raw)) {
    if (key.length === 0 || key.length > MAX_COLUMN_KEY_LENGTH) continue
    if (!Array.isArray(value) || value.length < 2 || value.length > MAX_COLUMNS_PER_KEY) continue
    const widths: number[] = []
    let valid = true
    for (const n of value) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0 || n > 100_000) {
        valid = false
        break
      }
      widths.push(Math.round(n * 100) / 100)
    }
    if (valid) entries.push([key, widths])
  }
  return Object.fromEntries(entries.slice(-MAX_COLUMN_KEYS))
}

export function cleanFileBrowserScalars(raw: unknown): {
  layout: 'grid' | 'list'
  thumbSize: number
  sortKey: FileBrowserSortKey
  sortDir: 'asc' | 'desc'
  showTree: boolean
  showEngineFiles: boolean
  gmIdeFolders: boolean
  groupSpriteSets: boolean
} {
  const r = isObj(raw) ? raw : {}
  return {
    layout: oneOf(r.layout, ['grid', 'list'] as const, 'list'),
    thumbSize: clampInt(r.thumbSize, 96, 320, 160),
    sortKey: oneOf(r.sortKey, FILE_BROWSER_SORT_KEYS, 'name'),
    sortDir: oneOf(r.sortDir, ['asc', 'desc'] as const, 'asc'),
    showTree: typeof r.showTree === 'boolean' ? r.showTree : true,
    showEngineFiles: typeof r.showEngineFiles === 'boolean' ? r.showEngineFiles : false,
    gmIdeFolders: typeof r.gmIdeFolders === 'boolean' ? r.gmIdeFolders : true,
    groupSpriteSets: typeof r.groupSpriteSets === 'boolean' ? r.groupSpriteSets : true,
  }
}

export { cleanTextPreview, type TextPreviewPrefs }
