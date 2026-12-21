/**
 * Zero-Zod preferences core: canonical defaults, bounds, section keys, synchronous section cleaners,
 * and `mergeInitialPrefs` / `setPrefFast`. Never imports `zod` at runtime, keeping SSR and client
 * startup bundles lean and guaranteeing one source of truth shared with `src/prefs/schema.ts`.
 */
import type { HighlightRule } from '@/model/highlightSchema'
import type { NamingSchema } from '@/naming/schema'
import { defaultViewport, parseViewport, type ViewportPrefs } from '@/preview/viewport'
import {
  THEMES,
  TOURNAMENT_PALETTES,
  UI_STYLES,
  isTheme,
  isTournamentPalette,
  isUiStyle,
  type Theme,
  type TournamentPalette,
  type UiStyle,
} from './appearance'
import type { AnyView } from './filterState'

export {
  THEMES,
  TOURNAMENT_PALETTES,
  UI_STYLES,
  type Theme,
  type TournamentPalette,
  type UiStyle,
}

export const PREFS_VERSION = 1
export const MAX_PREFS_BYTES = 64 * 1024
export const MAX_NAMING_PRESETS = 50

export interface NamingPreset {
  name: string
  schema: NamingSchema
}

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
export const SORT_KEYS = FILE_BROWSER_SORT_KEYS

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

/** Text and structured-data preview preferences. */
export const SYNTAX_THEMES = ['auto', 'classic', 'high-contrast', 'monokai', 'solarized'] as const
export type SyntaxTheme = (typeof SYNTAX_THEMES)[number]

export const SYNTAX_THEME_LABELS: Record<SyntaxTheme, string> = {
  auto: 'Auto (match app theme)',
  classic: 'Classic IDE',
  'high-contrast': 'High contrast',
  monokai: 'Monokai',
  solarized: 'Solarized',
}

export const TEXT_FONT_SIZE_MIN = 11
export const TEXT_FONT_SIZE_MAX = 20

export const TEXT_TAB_SIZES = [2, 4] as const
export type TextTabSize = (typeof TEXT_TAB_SIZES)[number]

export interface TextPreviewPrefs {
  syntaxHighlighting: boolean
  theme: SyntaxTheme
  fontSize: number
  lineNumbers: boolean
  wordWrap: boolean
  tabSize: TextTabSize
}

export const DEFAULT_TEXT_PREVIEW: TextPreviewPrefs = {
  syntaxHighlighting: true,
  theme: 'auto',
  fontSize: 13,
  lineNumbers: true,
  wordWrap: false,
  tabSize: 2,
}

export const isSyntaxTheme = (v: unknown): v is SyntaxTheme =>
  typeof v === 'string' && (SYNTAX_THEMES as readonly string[]).includes(v)

export const isTextTabSize = (v: unknown): v is TextTabSize => v === 2 || v === 4

/** Active workbench pins (`prefs.pinnedWork`): up to 6 items with app-relative links only. */
export const MAX_PINNED_WORK = 6
export const PIN_WORK_KINDS = ['file', 'asset', 'version', 'task'] as const
export type PinWorkKind = (typeof PIN_WORK_KINDS)[number]
export interface PinnedWorkItem {
  kind: PinWorkKind
  id: number
  label: string
  href: string
}

/** Command palette Recent (`prefs.paletteRecents`): at most 5 entries for each of at most 20 projects. */
export const PALETTE_RECENTS_PER_PROJECT = 5
export const PALETTE_RECENTS_MAX_PROJECTS = 20
export const PALETTE_RECENT_GROUPS = ['Files', 'Assets', 'Versions', 'Tasks', 'Review queues', 'Milestones'] as const
export type PaletteRecentGroup = (typeof PALETTE_RECENT_GROUPS)[number]
/** One remembered palette entry. No description: for a file it names a folder, and a preference holds no paths. */
export interface PaletteRecentEntry {
  id: string
  group: PaletteRecentGroup
  label: string
  href: string
}
/** Recent entries by project id (as text), newest first. */
export type PaletteRecents = Record<string, PaletteRecentEntry[]>

const PALETTE_ID_MAX = 40
const PALETTE_LABEL_MAX = 80
const PALETTE_HREF_MAX = 100

export interface FileBrowserPrefs {
  layout: 'grid' | 'list'
  thumbSize: number
  sortKey: FileBrowserSortKey
  sortDir: 'asc' | 'desc'
  showTree: boolean
  showEngineFiles: boolean
  gmIdeFolders: boolean
  groupSpriteSets: boolean
  savedViews: AnyView[]
}

export interface Prefs {
  version: number
  appearance: { theme: Theme; style: UiStyle; tournamentPalette: TournamentPalette }
  density: Density
  motion: Motion
  /** The project the app works in (tasks, assets, versions). null = the first project. Remembered per profile. */
  currentProject: number | null
  units: { length: LengthUnit; fileSize: FileSizeUnit }
  diagnostics: { debugLogging: boolean }
  /** Naming presets (naming contract §4): the user's own, kept with the profile. */
  naming: { presets: NamingPreset[] }
  taskForm: { moreOpen: boolean }
  /** Widths of the columns the user dragged, per page and table. Replaced whole on save, so a reset sticks. */
  columns: Record<string, number[]>
  fileBrowser: FileBrowserPrefs
  layout: Record<LayoutRegion, { size: number; collapsed: boolean }>
  /** Conditional highlights (contract section 8): evaluated in order, the first match wins. */
  highlights: HighlightRule[]
  audio: { volume: number }
  viewport: ViewportPrefs
  textPreview: TextPreviewPrefs
  /** Command palette Recent, per project id: at most 5 entries for 20 projects, app-relative links only. */
  paletteRecents: PaletteRecents
  /** Active focus workbench pins (up to 6 items with app-relative links). */
  pinnedWork: PinnedWorkItem[]
}

export type PrefsSection = Exclude<keyof Prefs, 'version'>

/** Canonical list of all non-`version` preference sections. */
export const PREFS_SECTION_KEYS: readonly PrefsSection[] = [
  'appearance',
  'density',
  'motion',
  'currentProject',
  'units',
  'diagnostics',
  'naming',
  'taskForm',
  'columns',
  'fileBrowser',
  'layout',
  'highlights',
  'audio',
  'viewport',
  'textPreview',
  'paletteRecents',
  'pinnedWork',
] as const

/** Sections whose rule/filter payloads require Zod validation from `src/prefs/schema.ts`. */
export const ZOD_PREFS_SECTIONS: ReadonlySet<PrefsSection> = new Set<PrefsSection>(['highlights', 'naming'])

/** True when writing `value` into `section` touches one of the 3 Zod-backed rule/view sections. */
export function needsZodValidation(section: PrefsSection, value: unknown): boolean {
  if (ZOD_PREFS_SECTIONS.has(section)) return true
  return section === 'fileBrowser' && isObj(value) && 'savedViews' in value
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], def: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : def
const clampInt = (v: unknown, min: number, max: number, def: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : def

/** An app-relative link: starts with one `/`, never `//` or `/\`, no control characters. */
export function isSafePaletteHref(href: unknown): href is string {
  if (typeof href !== 'string' || href.length > PALETTE_HREF_MAX || !href.startsWith('/') || href.startsWith('//')) return false
  for (let i = 0; i < href.length; i++) {
    const c = href.charCodeAt(i)
    if (c <= 0x1f || c === 0x7f || c === 0x5c) return false // control characters and backslashes (`/\evil` is read as `//evil`)
  }
  return true
}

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

export function cleanFileBrowserScalars(raw: unknown): Omit<FileBrowserPrefs, 'savedViews'> {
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

/** Normalizes partial or malformed text-preview preferences to valid bounded defaults without throwing. */
export function cleanTextPreview(raw: unknown): TextPreviewPrefs {
  if (!isObj(raw)) return { ...DEFAULT_TEXT_PREVIEW }
  const fontSizeRaw = typeof raw.fontSize === 'number' && Number.isFinite(raw.fontSize) ? Math.round(raw.fontSize) : DEFAULT_TEXT_PREVIEW.fontSize
  const fontSize = Math.min(TEXT_FONT_SIZE_MAX, Math.max(TEXT_FONT_SIZE_MIN, fontSizeRaw))
  return {
    syntaxHighlighting: typeof raw.syntaxHighlighting === 'boolean' ? raw.syntaxHighlighting : DEFAULT_TEXT_PREVIEW.syntaxHighlighting,
    theme: isSyntaxTheme(raw.theme) ? raw.theme : DEFAULT_TEXT_PREVIEW.theme,
    fontSize,
    lineNumbers: typeof raw.lineNumbers === 'boolean' ? raw.lineNumbers : DEFAULT_TEXT_PREVIEW.lineNumbers,
    wordWrap: typeof raw.wordWrap === 'boolean' ? raw.wordWrap : DEFAULT_TEXT_PREVIEW.wordWrap,
    tabSize: isTextTabSize(raw.tabSize) ? raw.tabSize : DEFAULT_TEXT_PREVIEW.tabSize,
  }
}

/** Validates and deduplicates `pinnedWork` entries, never throwing and never keeping unsafe URLs. */
export function cleanPinnedWork(raw: unknown): PinnedWorkItem[] {
  if (!Array.isArray(raw)) return []
  const out: PinnedWorkItem[] = []
  const seen = new Set<string>()
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue
    const item = v as Record<string, unknown>
    if (!(PIN_WORK_KINDS as readonly unknown[]).includes(item.kind)) continue
    if (typeof item.id !== 'number' || !Number.isInteger(item.id) || item.id <= 0) continue
    if (typeof item.label !== 'string') continue
    const label = item.label.trim().slice(0, 80)
    if (!label || !isSafePaletteHref(item.href)) continue
    const key = `${item.kind}:${item.id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ kind: item.kind as PinWorkKind, id: item.id, label, href: item.href })
    if (out.length >= MAX_PINNED_WORK) break
  }
  return out
}

/** The valid entries of one project's list: at most 5, unique ids, safe links; a long label is cut. Never throws. */
export function cleanPaletteRecentList(raw: unknown): PaletteRecentEntry[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: PaletteRecentEntry[] = []
  for (const v of raw) {
    if (!v || typeof v !== 'object') continue
    const h = v as Record<string, unknown>
    if (typeof h.id !== 'string' || h.id.length === 0 || h.id.length > PALETTE_ID_MAX || seen.has(h.id)) continue
    if (typeof h.label !== 'string' || h.label.length === 0 || !(PALETTE_RECENT_GROUPS as readonly unknown[]).includes(h.group) || !isSafePaletteHref(h.href)) continue
    seen.add(h.id)
    out.push({ id: h.id, group: h.group as PaletteRecentGroup, label: h.label.slice(0, PALETTE_LABEL_MAX), href: h.href })
    if (out.length >= PALETTE_RECENTS_PER_PROJECT) break
  }
  return out
}

/**
 * Keeps the valid lists of at most 20 projects (keys are positive whole numbers). JavaScript orders such keys by number, so of more than
 * 20 projects the ones with the highest ids stay; a lower id's list is then not kept (a bound on size, not a recency order). Never throws.
 */
export function cleanPaletteRecents(raw: unknown): PaletteRecents {
  if (!isObj(raw)) return {}
  const entries: [string, PaletteRecentEntry[]][] = []
  for (const [key, value] of Object.entries(raw)) {
    if (!/^[1-9]\d{0,9}$/.test(key)) continue
    const list = cleanPaletteRecentList(value)
    if (list.length) entries.push([key, list])
  }
  return Object.fromEntries(entries.slice(-PALETTE_RECENTS_MAX_PROJECTS))
}

export const DEFAULT_VIEWPORT: ViewportPrefs = defaultViewport()

export const DEFAULT_PREFS: Prefs = {
  version: PREFS_VERSION,
  appearance: { theme: 'system', style: 'classic', tournamentPalette: 'gold' },
  density: 'comfortable',
  motion: 'system',
  currentProject: null,
  units: { length: 'm', fileSize: 'iec' },
  diagnostics: { debugLogging: false },
  naming: { presets: [] },
  taskForm: { moreOpen: false },
  columns: {},
  fileBrowser: {
    layout: 'list',
    thumbSize: 160,
    sortKey: 'name',
    sortDir: 'asc',
    showTree: true,
    showEngineFiles: false,
    gmIdeFolders: true,
    groupSpriteSets: true,
    savedViews: [],
  },
  layout: {
    sidebar: { size: LAYOUT_BOUNDS.sidebar.def, collapsed: false },
    tree: { size: LAYOUT_BOUNDS.tree.def, collapsed: false },
    meta: { size: LAYOUT_BOUNDS.meta.def, collapsed: false },
    aside: { size: LAYOUT_BOUNDS.aside.def, collapsed: false },
  },
  highlights: [],
  audio: { volume: DEFAULT_AUDIO_VOLUME },
  viewport: DEFAULT_VIEWPORT,
  textPreview: DEFAULT_TEXT_PREVIEW,
  paletteRecents: {},
  pinnedWork: [],
}

/** Single canonical table of zero-Zod section cleaners (all 15 non-rule sections, including `viewport` and `fileBrowser` scalars). */
const SECTION_CLEANERS: { [K in PrefsSection]: (raw: unknown) => Prefs[K] } = {
  appearance: cleanAppearancePref,
  density: cleanDensity,
  motion: cleanMotion,
  currentProject: cleanCurrentProject,
  units: cleanUnits,
  diagnostics: cleanDiagnostics,
  naming: (raw) => ({ presets: isObj(raw) && Array.isArray(raw.presets) ? (raw.presets as NamingPreset[]) : [] }),
  taskForm: cleanTaskForm,
  columns: cleanColumnMap,
  fileBrowser: (raw) => {
    const r = isObj(raw) ? raw : {}
    return {
      ...cleanFileBrowserScalars(r),
      savedViews: Array.isArray(r.savedViews) ? (r.savedViews as AnyView[]) : [],
    }
  },
  layout: cleanLayout,
  highlights: (raw) => (Array.isArray(raw) ? (raw as HighlightRule[]) : []),
  audio: cleanAudio,
  viewport: parseViewport,
  textPreview: cleanTextPreview,
  paletteRecents: cleanPaletteRecents,
  pinnedWork: cleanPinnedWork,
}

/** Cleans one preference section synchronously using the canonical zero-Zod section table. */
export function cleanPrefsSection<K extends PrefsSection>(section: K, raw: unknown): Prefs[K] {
  return SECTION_CLEANERS[section](raw)
}

/**
 * Synchronously normalizes all 15 zero-Zod sections of a raw preferences document without loading Zod.
 * The 3 Zod-backed rule/view fields (`naming.presets`, `highlights`, `fileBrowser.savedViews`) are kept
 * as arrays until `parsePrefs()` in `src/prefs/schema.ts` validates them.
 */
export function mergeInitialPrefs(raw: unknown): Prefs {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return DEFAULT_PREFS
    }
  }
  if (!isObj(value)) return DEFAULT_PREFS
  return {
    version: PREFS_VERSION,
    appearance: SECTION_CLEANERS.appearance(value.appearance),
    density: SECTION_CLEANERS.density(value.density),
    motion: SECTION_CLEANERS.motion(value.motion),
    currentProject: SECTION_CLEANERS.currentProject(value.currentProject),
    units: SECTION_CLEANERS.units(value.units),
    diagnostics: SECTION_CLEANERS.diagnostics(value.diagnostics),
    naming: SECTION_CLEANERS.naming(value.naming),
    taskForm: SECTION_CLEANERS.taskForm(value.taskForm),
    columns: SECTION_CLEANERS.columns(value.columns),
    fileBrowser: SECTION_CLEANERS.fileBrowser(value.fileBrowser),
    layout: SECTION_CLEANERS.layout(value.layout),
    highlights: SECTION_CLEANERS.highlights(value.highlights),
    audio: SECTION_CLEANERS.audio(value.audio),
    viewport: SECTION_CLEANERS.viewport(value.viewport),
    textPreview: SECTION_CLEANERS.textPreview(value.textPreview),
    paletteRecents: SECTION_CLEANERS.paletteRecents(value.paletteRecents),
    pinnedWork: SECTION_CLEANERS.pinnedWork(value.pinnedWork),
  }
}

/** Synchronously updates and normalizes one zero-Zod section without loading Zod. */
export function setPrefFast<K extends PrefsSection>(
  prefs: Prefs,
  section: K,
  value: Prefs[K] extends object ? Partial<Prefs[K]> : Prefs[K],
): Prefs {
  const cur = prefs[section]
  const next = isObj(cur) && isObj(value) ? { ...(cur as Record<string, unknown>), ...(value as Record<string, unknown>) } : value
  return { ...prefs, [section]: cleanPrefsSection(section, next) }
}

/** Replaces one section with its default without loading Zod. */
export function resetSectionFast(prefs: Prefs, section: PrefsSection): Prefs {
  return { ...prefs, [section]: DEFAULT_PREFS[section] }
}
