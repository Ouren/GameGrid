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
  DENSITIES,
  FILE_BROWSER_SORT_KEYS as SORT_KEYS,
  LENGTH_UNITS,
  MAX_COLUMN_KEYS,
  MAX_COLUMN_KEY_LENGTH,
  MAX_COLUMNS_PER_KEY,
  MOTIONS,
  cleanAppearancePref,
  cleanAudio,
  cleanColumnMap,
  cleanCurrentProject,
  cleanDensity,
  cleanDiagnostics,
  cleanFileBrowserScalars,
  cleanLayout,
  cleanMotion,
  cleanTaskForm,
  cleanTextPreview,
  cleanUnits,
} from './cleaners'

import {
  DEFAULT_AUDIO_VOLUME,
  DEFAULT_PREFS,
  DEFAULT_TEXT_PREVIEW,
  LAYOUT_BOUNDS,
  LAYOUT_REGIONS,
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

export {
  DENSITIES,
  LENGTH_UNITS,
  MOTIONS,
  SORT_KEYS,
  THEMES,
  TOURNAMENT_PALETTES,
  UI_STYLES,
  type Theme,
  type TournamentPalette,
  type UiStyle,
}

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

function cleanColumns(raw: unknown): Record<string, number[]> {
  return cleanColumnMap(raw)
}

export const prefsSchema = z.object({
  version: z.number().catch(1),
  appearance: z.unknown().optional().transform((v) => cleanAppearancePref(v)),
  density: z.unknown().optional().transform((v) => cleanDensity(v)),
  motion: z.unknown().optional().transform((v) => cleanMotion(v)),
  /** The project the app works in (tasks, assets, versions). null = the first project. Remembered per profile. */
  currentProject: z.unknown().optional().transform((v) => cleanCurrentProject(v)),
  units: z.unknown().optional().transform((v) => cleanUnits(v)),
  diagnostics: z.unknown().optional().transform((v) => cleanDiagnostics(v)),
  naming,
  taskForm: z.unknown().optional().transform((v) => cleanTaskForm(v)),
  /** Widths of the columns the user dragged, per page and table (see the frontend map). Replaced whole on save, so a reset sticks. */
  columns: z.unknown().optional().transform((v) => cleanColumns(v)).catch({}),
  fileBrowser: z.unknown().optional().transform((v) => ({
    ...cleanFileBrowserScalars(v),
    savedViews: cleanViews(v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>).savedViews : undefined),
  })),
  layout: z.unknown().optional().transform((v) => cleanLayout(v)),
  /** Conditional highlights (contract section 8): evaluated in order, the first match wins. */
  highlights: z.unknown().optional().transform((v) => cleanHighlights(v)),
  audio: z.unknown().optional().transform((v) => cleanAudio(v)),
  viewport: z.unknown().optional().transform((v): ViewportPrefs => parseViewport(v)),
  textPreview: z.unknown().optional().transform((v) => cleanTextPreview(v)),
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
