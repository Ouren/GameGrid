/**
 * User preferences (B1). One JSON document per profile. Pure module: no fs, no DOM, safe on the
 * server and the client.
 *
 * Every field has a default and a `.catch`, so a bad or missing value falls back to its default and
 * the rest of the document survives. Unknown keys are stripped. Nothing here may hold a path, token
 * or secret. The `viewport` section is Rendering's (`src/preview/viewport.ts`) and parses itself.
 */
import { z } from 'zod'

import { highlightRuleSchema, MAX_HIGHLIGHT_RULES } from '@/model/highlightSchema'
import { parseNamingSchema } from '@/naming/schema'
import type { NamingSchema } from '@/naming/schema'
import type { HighlightRule } from '@/model/highlightSchema'
import { cleanViews } from '@/prefs/filterState'
import { parseViewport } from '@/preview/viewport'
import type { ViewportPrefs } from '@/preview/viewport'

import {
  THEMES,
  TOURNAMENT_PALETTES,
  UI_STYLES,
  type Theme,
  type TournamentPalette,
  type UiStyle,
} from './appearance'

import {
  DEFAULT_AUDIO_VOLUME,
  DEFAULT_PREFS,
  DEFAULT_TEXT_PREVIEW,
  LAYOUT_BOUNDS,
  LAYOUT_REGIONS,
  MAX_COLUMN_KEYS,
  MAX_COLUMN_KEY_LENGTH,
  MAX_COLUMNS_PER_KEY,
  MAX_PINNED_WORK,
  PALETTE_RECENTS_MAX_PROJECTS,
  PALETTE_RECENTS_PER_PROJECT,
  PIN_WORK_KINDS,
  PREFS_VERSION,
  SYNTAX_THEMES,
  SYNTAX_THEME_LABELS,
  TEXT_FONT_SIZE_MAX,
  TEXT_FONT_SIZE_MIN,
  TEXT_TAB_SIZES,
  cleanPaletteRecents,
  cleanPinnedWork,
  type LayoutRegion,
  type PaletteRecentEntry,
  type PaletteRecents,
  type PinWorkKind,
  type PinnedWorkItem,
  type SyntaxTheme,
  type TextPreviewPrefs,
  type TextTabSize,
} from './constants'

export type { ViewportPrefs } from '@/preview/viewport'
export {
  DEFAULT_AUDIO_VOLUME,
  DEFAULT_PREFS,
  DEFAULT_TEXT_PREVIEW,
  LAYOUT_BOUNDS,
  LAYOUT_REGIONS,
  MAX_COLUMN_KEYS,
  MAX_COLUMN_KEY_LENGTH,
  MAX_COLUMNS_PER_KEY,
  MAX_PINNED_WORK,
  PALETTE_RECENTS_MAX_PROJECTS,
  PALETTE_RECENTS_PER_PROJECT,
  PIN_WORK_KINDS,
  PREFS_VERSION,
  SYNTAX_THEMES,
  SYNTAX_THEME_LABELS,
  TEXT_FONT_SIZE_MAX,
  TEXT_FONT_SIZE_MIN,
  TEXT_TAB_SIZES,
  type LayoutRegion,
  type PaletteRecentEntry,
  type PaletteRecents,
  type PinWorkKind,
  type PinnedWorkItem,
  type SyntaxTheme,
  type TextPreviewPrefs,
  type TextTabSize,
}

export { THEMES, TOURNAMENT_PALETTES, UI_STYLES, type Theme, type TournamentPalette, type UiStyle }
export const DENSITIES = ['compact', 'comfortable', 'spacious'] as const
export const MOTIONS = ['system', 'reduce', 'allow'] as const
export const SORT_KEYS = ['name', 'relPath', 'size', 'assetType', 'mtimeMs'] as const
export const LENGTH_UNITS = ['m', 'cm', 'mm', 'in', 'ft'] as const

const clampInt = (min: number, max: number, def: number) =>
  z
    .number()
    .transform((n) => Math.min(max, Math.max(min, Math.round(n))))
    .catch(def)

const appearance = z
  .object({
    theme: z.enum(THEMES).catch('system'),
    style: z.enum(UI_STYLES).catch('classic'),
    tournamentPalette: z.enum(TOURNAMENT_PALETTES).catch('gold'),
  })
  .catch({ theme: 'system', style: 'classic', tournamentPalette: 'gold' })

const units = z
  .object({
    /** Length unit shown for model bounds. */
    length: z.enum(LENGTH_UNITS).catch('m'),
    /** 'iec' = KiB/MiB (1024), 'si' = kB/MB (1000). */
    fileSize: z.enum(['iec', 'si']).catch('iec'),
  })
  .catch({ length: 'm', fileSize: 'iec' })

const fileBrowser = z
  .object({
    layout: z.enum(['grid', 'list']).catch('list'),
    thumbSize: clampInt(96, 320, 160),
    sortKey: z.enum(SORT_KEYS).catch('name'),
    sortDir: z.enum(['asc', 'desc']).catch('asc'),
    showTree: z.boolean().catch(true),
    /** Files the engine writes by itself (.import, .uid, Unity .meta ...) are left out unless this is on. Hidden, not removed. */
    showEngineFiles: z.boolean().catch(false),
    /** GameMaker resources are listed in the folders of GameMaker's own IDE (on), or in the folders on disk (off). */
    gmIdeFolders: z.boolean().catch(true),
    /** Loose numbered image sequences (hero_run_01..08.png) and named strips/sheets are grouped into expandable sprite sets (view-only). */
    groupSpriteSets: z.boolean().catch(true),
    /** Named browser views (contract §3): at most 50, names 1-60 characters, unique per profile. Invalid ones are dropped. */
    savedViews: z.unknown().optional().transform((v) => cleanViews(v)),
  })
  .catch({ layout: 'list', thumbSize: 160, sortKey: 'name', sortDir: 'asc', showTree: true, showEngineFiles: false, gmIdeFolders: true, groupSpriteSets: true, savedViews: [] })

/** Keeps the valid rules with unique ids, at most 20 (the settings editor refuses a 21st; File IO refuses an over-limit save). */
function cleanHighlights(raw: unknown): HighlightRule[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: HighlightRule[] = []
  for (const item of raw) {
    const p = highlightRuleSchema.safeParse(item)
    if (!p.success || seen.has(p.data.id)) continue
    seen.add(p.data.id)
    out.push(p.data)
    if (out.length >= MAX_HIGHLIGHT_RULES) break
  }
  return out
}

/**
 * Panel layout (resizable, collapsible side panels), per profile. `size` is the side panel's share of its
 * split in percent; `collapsed` is whether it is folded to its rail. Bad values fall back to the defaults.
 */
const region = (r: LayoutRegion) =>
  z
    .object({
      size: z
        .number()
        .transform((n) => Math.min(LAYOUT_BOUNDS[r].max, Math.max(LAYOUT_BOUNDS[r].min, n)))
        .catch(LAYOUT_BOUNDS[r].def),
      collapsed: z.boolean().catch(false),
    })
    .catch({ size: LAYOUT_BOUNDS[r].def, collapsed: false })
const layout = z
  .object({ sidebar: region('sidebar'), tree: region('tree'), meta: region('meta'), aside: region('aside') })
  .catch({
    sidebar: { size: LAYOUT_BOUNDS.sidebar.def, collapsed: false },
    tree: { size: LAYOUT_BOUNDS.tree.def, collapsed: false },
    meta: { size: LAYOUT_BOUNDS.meta.def, collapsed: false },
    aside: { size: LAYOUT_BOUNDS.aside.def, collapsed: false },
  })

/** Diagnostics (top5 contract §1): whether the app logs at debug level for this profile. */
const diagnostics = z.object({ debugLogging: z.boolean().catch(false) }).catch({ debugLogging: false })

/**
 * Audio player (docs/areas/audio.md §5): the volume every player starts at, 0 to 1. 25% on first use;
 * a value out of range falls back to that, never up to full volume.
 */
const audio = z
  .object({ volume: z.number().min(0).max(1).catch(DEFAULT_AUDIO_VOLUME) })
  .catch({ volume: DEFAULT_AUDIO_VOLUME })

const textPreview = z
  .object({
    syntaxHighlighting: z.boolean().catch(DEFAULT_TEXT_PREVIEW.syntaxHighlighting),
    theme: z.enum(SYNTAX_THEMES).catch(DEFAULT_TEXT_PREVIEW.theme),
    fontSize: clampInt(TEXT_FONT_SIZE_MIN, TEXT_FONT_SIZE_MAX, DEFAULT_TEXT_PREVIEW.fontSize),
    lineNumbers: z.boolean().catch(DEFAULT_TEXT_PREVIEW.lineNumbers),
    wordWrap: z.boolean().catch(DEFAULT_TEXT_PREVIEW.wordWrap),
    tabSize: z.union([z.literal(2), z.literal(4)]).catch(DEFAULT_TEXT_PREVIEW.tabSize),
  })
  .catch(DEFAULT_TEXT_PREVIEW)

export const MAX_NAMING_PRESETS = 50
export interface NamingPreset {
  name: string
  schema: NamingSchema
}

/** Keeps the valid presets with unique names (ignoring case), at most 50. */
function cleanPresets(raw: unknown): NamingPreset[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: NamingPreset[] = []
  for (const item of raw) {
    const name = typeof (item as { name?: unknown } | null)?.name === 'string' ? (item as { name: string }).name.trim() : ''
    if (!name || name.length > 60 || seen.has(name.toLowerCase())) continue
    const parsed = parseNamingSchema((item as { schema?: unknown }).schema)
    if (!parsed.ok) continue
    seen.add(name.toLowerCase())
    out.push({ name, schema: parsed.schema })
    if (out.length >= MAX_NAMING_PRESETS) break
  }
  return out
}

/** Naming presets (naming contract §4): the user's own, kept with the profile. The project's schema is not stored here. */
const naming = z.object({ presets: z.unknown().optional().transform((v) => cleanPresets(v)) }).catch({ presets: [] })

/** The New task form: whether its extra fields (asset, version, custom fields) are open. Folded away until opened. */
const taskForm = z.object({ moreOpen: z.boolean().catch(false) }).catch({ moreOpen: false })

/** Column widths the user dragged: a table or list name (at most 200 characters) to at most 20 positive numbers. */
const columnWidths = z.number().positive().finite().max(100_000).transform((n) => Math.round(n * 100) / 100)
/** Keeps the valid entries, and of those the last 100 (the most recently saved), so the profile stays small. */
function cleanColumns(raw: unknown): Record<string, number[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const entries: [string, number[]][] = []
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (key.length === 0 || key.length > MAX_COLUMN_KEY_LENGTH) continue
    const p = z.array(columnWidths).min(2).max(MAX_COLUMNS_PER_KEY).safeParse(value)
    if (p.success) entries.push([key, p.data])
  }
  return Object.fromEntries(entries.slice(-MAX_COLUMN_KEYS))
}

export const prefsSchema = z.object({
  version: z.number().catch(1),
  appearance,
  density: z.enum(DENSITIES).catch('comfortable'),
  motion: z.enum(MOTIONS).catch('system'),
  /** The project the app works in (tasks, assets, versions). null = the first project. Remembered per profile. */
  currentProject: z.number().int().positive().nullable().catch(null),
  units,
  diagnostics,
  naming,
  taskForm,
  /** Widths of the columns the user dragged, per page and table (see the frontend map). Replaced whole on save, so a reset sticks. */
  columns: z.unknown().optional().transform((v) => cleanColumns(v)).catch({}),
  fileBrowser,
  layout,
  /** Conditional highlights (contract section 8): evaluated in order, the first match wins. */
  highlights: z.unknown().optional().transform((v) => cleanHighlights(v)),
  audio,
  viewport: z.unknown().optional().transform((v): ViewportPrefs => parseViewport(v)),
  textPreview,
  /** Command palette Recent, per project id: at most 5 entries for 20 projects, app-relative links only. Missing in older profiles (then none). */
  paletteRecents: z.unknown().optional().transform((v): PaletteRecents => cleanPaletteRecents(v)),
  /** Active focus workbench pins (up to 6 items with app-relative links). */
  pinnedWork: z.unknown().optional().transform((v): PinnedWorkItem[] => cleanPinnedWork(v)),
})

export type Prefs = z.infer<typeof prefsSchema>
export type PrefsSection = Exclude<keyof Prefs, 'version'>

/** Never throws. Anything that is not an object (or JSON text of one) gives the defaults. */
export function parsePrefs(raw: unknown): Prefs {
  let value: unknown = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return DEFAULT_PREFS
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_PREFS
  return { ...prefsSchema.parse(value), version: PREFS_VERSION }
}

/** Same schema, exported under the name File IO's profiles hook uses. */
export const preferencesSchema = prefsSchema

export const MAX_PREFS_BYTES = 64 * 1024

/**
 * For the `profiles` collection hook. Throws on input that cannot be a preferences document (not a
 * plain object, or over 64 KB). Otherwise returns the normalized document: defaults filled in,
 * invalid fields reset to their default, unknown keys dropped.
 */
export function validatePreferences(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('preferences must be a JSON object')
  if (JSON.stringify(input).length > MAX_PREFS_BYTES) throw new Error('preferences are too large (64 KB limit)')
  return parsePrefs(input) as unknown as Record<string, unknown>
}

/** Replaces one section with its default. */
export function resetSection(prefs: Prefs, section: PrefsSection): Prefs {
  return { ...prefs, [section]: DEFAULT_PREFS[section] }
}

/** Sets one top-level value, or shallow-merges into an object section, then re-validates everything. */
export function setPref<K extends PrefsSection>(prefs: Prefs, section: K, value: Prefs[K] extends object ? Partial<Prefs[K]> : Prefs[K]): Prefs {
  const cur = prefs[section]
  const next = typeof cur === 'object' && cur !== null && !Array.isArray(cur) ? { ...cur, ...(value as object) } : value
  return parsePrefs({ ...prefs, [section]: next })
}
