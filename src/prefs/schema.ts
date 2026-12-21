/**
 * Zod-backed rule/view validator layered over the zero-Zod preferences core (`src/prefs/constants.ts`).
 * Only the 3 sections with nested rule/filter schemas (`highlights`, `naming.presets`, and
 * `fileBrowser.savedViews`) require Zod; all other 15 sections are normalized synchronously by
 * `mergeInitialPrefs()` in `constants.ts`.
 */
import { highlightRuleSchema, MAX_HIGHLIGHT_RULES } from '@/model/highlightSchema'
import type { HighlightRule } from '@/model/highlightSchema'
import { parseNamingSchema } from '@/naming/schema'
import { cleanViews } from '@/prefs/filterState'
import type { ViewportPrefs } from '@/preview/viewport'

import {
  DENSITIES,
  DEFAULT_AUDIO_VOLUME,
  DEFAULT_PREFS,
  DEFAULT_TEXT_PREVIEW,
  LAYOUT_BOUNDS,
  LAYOUT_REGIONS,
  LENGTH_UNITS,
  MAX_COLUMN_KEYS,
  MAX_COLUMN_KEY_LENGTH,
  MAX_COLUMNS_PER_KEY,
  MAX_NAMING_PRESETS,
  MAX_PINNED_WORK,
  MAX_PREFS_BYTES,
  MOTIONS,
  PALETTE_RECENTS_MAX_PROJECTS,
  PALETTE_RECENTS_PER_PROJECT,
  PIN_WORK_KINDS,
  PREFS_VERSION,
  SORT_KEYS,
  SYNTAX_THEMES,
  SYNTAX_THEME_LABELS,
  TEXT_FONT_SIZE_MAX,
  TEXT_FONT_SIZE_MIN,
  TEXT_TAB_SIZES,
  THEMES,
  TOURNAMENT_PALETTES,
  UI_STYLES,
  mergeInitialPrefs,
  resetSectionFast,
  type LayoutRegion,
  type NamingPreset,
  type PaletteRecentEntry,
  type PaletteRecents,
  type PinWorkKind,
  type PinnedWorkItem,
  type Prefs,
  type PrefsSection,
  type SyntaxTheme,
  type TextPreviewPrefs,
  type TextTabSize,
  type Theme,
  type TournamentPalette,
  type UiStyle,
} from './constants'

export type { ViewportPrefs }
export {
  DEFAULT_AUDIO_VOLUME,
  DEFAULT_PREFS,
  DEFAULT_TEXT_PREVIEW,
  DENSITIES,
  LAYOUT_BOUNDS,
  LAYOUT_REGIONS,
  LENGTH_UNITS,
  MAX_COLUMN_KEYS,
  MAX_COLUMN_KEY_LENGTH,
  MAX_COLUMNS_PER_KEY,
  MAX_NAMING_PRESETS,
  MAX_PINNED_WORK,
  MAX_PREFS_BYTES,
  MOTIONS,
  PALETTE_RECENTS_MAX_PROJECTS,
  PALETTE_RECENTS_PER_PROJECT,
  PIN_WORK_KINDS,
  PREFS_VERSION,
  SORT_KEYS,
  SYNTAX_THEMES,
  SYNTAX_THEME_LABELS,
  TEXT_FONT_SIZE_MAX,
  TEXT_FONT_SIZE_MIN,
  TEXT_TAB_SIZES,
  THEMES,
  TOURNAMENT_PALETTES,
  UI_STYLES,
  type LayoutRegion,
  type NamingPreset,
  type PaletteRecentEntry,
  type PaletteRecents,
  type PinWorkKind,
  type PinnedWorkItem,
  type Prefs,
  type PrefsSection,
  type SyntaxTheme,
  type TextPreviewPrefs,
  type TextTabSize,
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

/** Never throws. Anything that is not an object (or JSON text of one) gives the defaults. */
export function parsePrefs(raw: unknown): Prefs {
  const base = mergeInitialPrefs(raw)
  if (base === DEFAULT_PREFS) return DEFAULT_PREFS
  return {
    ...base,
    naming: { presets: cleanPresets(base.naming.presets) },
    highlights: cleanHighlights(base.highlights),
    fileBrowser: {
      ...base.fileBrowser,
      savedViews: cleanViews(base.fileBrowser.savedViews),
    },
  }
}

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
export const resetSection = resetSectionFast

/** Sets one top-level value, or shallow-merges into an object section, then re-validates everything. */
export function setPref<K extends PrefsSection>(prefs: Prefs, section: K, value: Prefs[K] extends object ? Partial<Prefs[K]> : Prefs[K]): Prefs {
  const cur = prefs[section]
  const next = typeof cur === 'object' && cur !== null && !Array.isArray(cur) ? { ...cur, ...(value as object) } : value
  return parsePrefs({ ...prefs, [section]: next })
}
