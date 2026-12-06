/**
 * Zero-dependency preference defaults, bounds, and synchronous fallback merger.
 * Keeping these constants isolated lets SSR/client shells render immediately without
 * eagerly pulling Zod (~105 KB) into initial startup bundles.
 */
import type { ViewportPrefs } from '@/preview/viewport'
import type { Prefs } from './schema'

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
  lighting: { preset: 'neutral', rotationDeg: 0, shadows: 'contact', ground: true, showEnvironment: false },
  fly: { speed: 1, sensitivity: 1, invertY: false, fov: 70 },
}

export const DEFAULT_PREFS: Prefs = {
  version: PREFS_VERSION,
  appearance: { theme: 'system' },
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
    isObj(value.viewport)
  ) {
    return value as Prefs
  }
  const mergeObj = <T extends object>(def: T, cand: unknown): T => (isObj(cand) ? { ...def, ...(cand as Partial<T>) } : { ...def })
  const r = value
  const themeVal = isObj(r.appearance) && (r.appearance.theme === 'light' || r.appearance.theme === 'dark' || r.appearance.theme === 'system')
    ? r.appearance.theme
    : DEFAULT_PREFS.appearance.theme
  const densityVal = r.density === 'compact' || r.density === 'comfortable' || r.density === 'spacious' ? r.density : DEFAULT_PREFS.density
  const motionVal = r.motion === 'system' || r.motion === 'reduce' || r.motion === 'allow' ? r.motion : DEFAULT_PREFS.motion
  const projectVal = typeof r.currentProject === 'number' && Number.isInteger(r.currentProject) && r.currentProject > 0 ? r.currentProject : null
  const layoutCand = isObj(r.layout) ? r.layout : {}
  const vpCand = isObj(r.viewport) ? r.viewport : {}
  return {
    version: PREFS_VERSION,
    appearance: { theme: themeVal },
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
    viewport: {
      ...DEFAULT_VIEWPORT,
      ...(vpCand as Partial<ViewportPrefs>),
      background: mergeObj(DEFAULT_VIEWPORT.background, vpCand.background),
      lighting: mergeObj(DEFAULT_VIEWPORT.lighting, vpCand.lighting),
      fly: mergeObj(DEFAULT_VIEWPORT.fly, vpCand.fly),
    },
  }
}
