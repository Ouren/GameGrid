/**
 * Zero-dependency preference defaults, bounds, and synchronous fallback merger.
 * Keeping these constants isolated lets SSR/client shells render immediately without
 * eagerly pulling Zod (~105 KB) into initial startup bundles.
 */
import type { ViewportPrefs } from '@/preview/viewport'
import { isTheme, isTournamentPalette, isUiStyle } from './appearance'
import {
  DEFAULT_TEXT_PREVIEW,
  SYNTAX_THEMES,
  SYNTAX_THEME_LABELS,
  TEXT_FONT_SIZE_MAX,
  TEXT_FONT_SIZE_MIN,
  TEXT_TAB_SIZES,
  cleanTextPreview,
  isSyntaxTheme,
  isTextTabSize,
  type SyntaxTheme,
  type TextPreviewPrefs,
  type TextTabSize,
} from './textPreview'
import type { Prefs } from './schema'

export {
  DEFAULT_TEXT_PREVIEW,
  SYNTAX_THEMES,
  SYNTAX_THEME_LABELS,
  TEXT_FONT_SIZE_MAX,
  TEXT_FONT_SIZE_MIN,
  TEXT_TAB_SIZES,
  cleanTextPreview,
  isSyntaxTheme,
  isTextTabSize,
  type SyntaxTheme,
  type TextPreviewPrefs,
  type TextTabSize,
}

export const PREFS_VERSION = 1
export const DEFAULT_AUDIO_VOLUME = 0.25

export const LAYOUT_REGIONS = ['sidebar', 'tree', 'meta', 'aside'] as const
export type LayoutRegion = (typeof LAYOUT_REGIONS)[number]
export const LAYOUT_BOUNDS: Record<LayoutRegion, { min: number; max: number; def: number }> = {
  sidebar: { min: 12, max: 30, def: 16 },
  tree: { min: 12, max: 40, def: 22 },
  meta: { min: 20, max: 55, def: 36 },
  aside: { min: 20, max: 55, def: 30 },
}

export const MAX_COLUMN_KEYS = 100
export const MAX_COLUMN_KEY_LENGTH = 200
export const MAX_COLUMNS_PER_KEY = 20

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

/** Command palette Recent (`prefs.paletteRecents`): at most 5 entries for each of at most 20 projects, kept small so the profile stays well under its 64 KB limit. */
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

/** An app-relative link: starts with one `/`, never `//` or `/\`, no control characters. */
export function isSafePaletteHref(href: unknown): href is string {
  if (typeof href !== 'string' || href.length > PALETTE_HREF_MAX || !href.startsWith('/') || href.startsWith('//')) return false
  for (let i = 0; i < href.length; i++) {
    const c = href.charCodeAt(i)
    if (c <= 0x1f || c === 0x7f || c === 0x5c) return false // control characters and backslashes (`/\evil` is read as `//evil`)
  }
  return true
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
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const entries: [string, PaletteRecentEntry[]][] = []
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[1-9]\d{0,9}$/.test(key)) continue
    const list = cleanPaletteRecentList(value)
    if (list.length) entries.push([key, list])
  }
  return Object.fromEntries(entries.slice(-PALETTE_RECENTS_MAX_PROJECTS))
}

export const DEFAULT_VIEWPORT: ViewportPrefs = {
  orbitSpeed: 1,
  panSpeed: 1,
  zoomSpeed: 1,
  invertOrbit: false,
  invertPan: false,
  invertZoom: false,
  grid: true,
  axes: false,
  background: { mode: 'gradient', color: '#2b2f36', color2: '#14161a' },
  viewMode: 'shaded',
  fov: 45,
  toneMapping: 'neutral',
  exposure: 1,
  lighting: { preset: 'neutral', source: 'hdri', rotationDeg: 0, envIntensity: 1, backgroundBlur: 0.15, shadows: 'contact', ground: true, showEnvironment: false },
  fly: { speed: 1, sensitivity: 1, invertY: false, fov: 70 },
}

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

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

/**
 * Synchronously produces a complete `Prefs` object without loading Zod.
 * Returns normalized SSR prefs verbatim and shallow-merges partial objects onto `DEFAULT_PREFS`.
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
  if (
    value.version === PREFS_VERSION &&
    isObj(value.appearance) &&
    isTheme(value.appearance.theme) &&
    isUiStyle(value.appearance.style) &&
    isTournamentPalette(value.appearance.tournamentPalette) &&
    typeof value.density === 'string' &&
    typeof value.motion === 'string' &&
    'currentProject' in value &&
    isObj(value.units) &&
    isObj(value.diagnostics) &&
    isObj(value.naming) &&
    isObj(value.taskForm) &&
    isObj(value.columns) &&
    isObj(value.fileBrowser) &&
    isObj(value.layout) &&
    Array.isArray(value.highlights) &&
    isObj(value.audio) &&
    isObj(value.viewport) &&
    isObj(value.textPreview) &&
    typeof value.textPreview.syntaxHighlighting === 'boolean' &&
    isSyntaxTheme(value.textPreview.theme) &&
    typeof value.textPreview.fontSize === 'number' &&
    Number.isInteger(value.textPreview.fontSize) &&
    value.textPreview.fontSize >= TEXT_FONT_SIZE_MIN &&
    value.textPreview.fontSize <= TEXT_FONT_SIZE_MAX &&
    typeof value.textPreview.lineNumbers === 'boolean' &&
    typeof value.textPreview.wordWrap === 'boolean' &&
    isTextTabSize(value.textPreview.tabSize) &&
    isObj(value.paletteRecents) &&
    Array.isArray(value.pinnedWork)
  ) {
    return value as Prefs
  }
  const mergeObj = <T extends object>(def: T, cand: unknown): T => (isObj(cand) ? { ...def, ...(cand as Partial<T>) } : { ...def })
  const r = value
  const themeVal = isObj(r.appearance) && (r.appearance.theme === 'light' || r.appearance.theme === 'dark' || r.appearance.theme === 'system')
    ? r.appearance.theme
    : DEFAULT_PREFS.appearance.theme
  const styleVal =
    isObj(r.appearance) && isUiStyle(r.appearance.style)
      ? r.appearance.style
      : DEFAULT_PREFS.appearance.style
  const paletteVal =
    isObj(r.appearance) && isTournamentPalette(r.appearance.tournamentPalette)
      ? r.appearance.tournamentPalette
      : DEFAULT_PREFS.appearance.tournamentPalette
  const densityVal = r.density === 'compact' || r.density === 'comfortable' || r.density === 'spacious' ? r.density : DEFAULT_PREFS.density
  const motionVal = r.motion === 'system' || r.motion === 'reduce' || r.motion === 'allow' ? r.motion : DEFAULT_PREFS.motion
  const projectVal = typeof r.currentProject === 'number' && Number.isInteger(r.currentProject) && r.currentProject > 0 ? r.currentProject : null
  const layoutCand = isObj(r.layout) ? r.layout : {}
  const vpCand = isObj(r.viewport) ? r.viewport : {}
  return {
    version: PREFS_VERSION,
    appearance: { theme: themeVal, style: styleVal, tournamentPalette: paletteVal },
    density: densityVal,
    motion: motionVal,
    currentProject: projectVal,
    units: mergeObj(DEFAULT_PREFS.units, r.units),
    diagnostics: mergeObj(DEFAULT_PREFS.diagnostics, r.diagnostics),
    naming: mergeObj(DEFAULT_PREFS.naming, r.naming),
    taskForm: mergeObj(DEFAULT_PREFS.taskForm, r.taskForm),
    columns: isObj(r.columns) ? { ...(r.columns as Record<string, number[]>) } : {},
    fileBrowser: mergeObj(DEFAULT_PREFS.fileBrowser, r.fileBrowser),
    layout: {
      sidebar: mergeObj(DEFAULT_PREFS.layout.sidebar, layoutCand.sidebar),
      tree: mergeObj(DEFAULT_PREFS.layout.tree, layoutCand.tree),
      meta: mergeObj(DEFAULT_PREFS.layout.meta, layoutCand.meta),
      aside: mergeObj(DEFAULT_PREFS.layout.aside, layoutCand.aside),
    },
    highlights: Array.isArray(r.highlights) ? (r.highlights as Prefs['highlights']) : [],
    audio: mergeObj(DEFAULT_PREFS.audio, r.audio),
    paletteRecents: cleanPaletteRecents(r.paletteRecents),
    pinnedWork: cleanPinnedWork(r.pinnedWork),
    viewport: {
      ...DEFAULT_VIEWPORT,
      ...(vpCand as Partial<ViewportPrefs>),
      background: mergeObj(DEFAULT_VIEWPORT.background, vpCand.background),
      lighting: mergeObj(DEFAULT_VIEWPORT.lighting, vpCand.lighting),
      fly: mergeObj(DEFAULT_VIEWPORT.fly, vpCand.fly),
    },
    textPreview: cleanTextPreview(r.textPreview),
  }
}
