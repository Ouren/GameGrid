/**
 * Single source of truth for GameGrid's appearance vocabulary across Web, Splash, and GitHub
 * Confirm windows. Zero imports: safe in server routes, Next layouts, client components (without
 * pulling in Zod), Electron main/preload scripts, and standalone tests.
 */

export const THEMES = ['light', 'dark', 'system'] as const
export type Theme = (typeof THEMES)[number]

export const UI_STYLES = ['classic', 'tournament', 'modern'] as const
export type UiStyle = (typeof UI_STYLES)[number]

export const TOURNAMENT_PALETTES = ['gold', 'ice'] as const
export type TournamentPalette = (typeof TOURNAMENT_PALETTES)[number]

export interface Appearance {
  style: UiStyle
  theme: Theme
  palette: TournamentPalette
}

export const DEFAULT_APPEARANCE: Appearance = {
  style: 'classic',
  theme: 'system',
  palette: 'gold',
}

export const isTheme = (value: unknown): value is Theme => value === 'light' || value === 'dark' || value === 'system'
export const isUiStyle = (value: unknown): value is UiStyle => value === 'classic' || value === 'tournament' || value === 'modern'
export const isTournamentPalette = (value: unknown): value is TournamentPalette => value === 'gold' || value === 'ice'

export type ConfirmTheme = 'light' | 'dark' | null
export type ConfirmStyle = 'classic' | 'tournament' | null
export type ConfirmPalette = TournamentPalette | null

export interface ConfirmAppearance {
  theme: ConfirmTheme
  style: ConfirmStyle
  palette: ConfirmPalette
}

export function parseAppearance(raw: unknown): Appearance {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_APPEARANCE
  const obj = raw as Record<string, unknown>
  const style: UiStyle = Object.hasOwn(obj, 'style') && isUiStyle(obj.style) ? obj.style : 'classic'
  const theme: Theme = Object.hasOwn(obj, 'theme') && isTheme(obj.theme) ? obj.theme : 'system'
  const rawPalette = Object.hasOwn(obj, 'palette') ? obj.palette : Object.hasOwn(obj, 'tournamentPalette') ? obj.tournamentPalette : undefined
  const palette: TournamentPalette = isTournamentPalette(rawPalette) ? rawPalette : 'gold'
  return { style, theme, palette }
}

/**
 * Strict confirmation-window parser: main reads DOM attributes from the renderer window, which is
 * untrusted. Accepts plain own properties only, rejects `'system'` / `'auto'` for `theme`, accepts
 * `'classic' | 'tournament'` for `style` (`'modern'` / anything else -> `null`), and forces
 * `palette` to `null` whenever `style !== 'tournament'`.
 */
export function parseConfirmAppearance(raw: unknown): ConfirmAppearance {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { theme: null, style: null, palette: null }
  }
  const obj = raw as Record<string, unknown>
  const rawTheme = Object.hasOwn(obj, 'theme') ? obj.theme : null
  const rawStyle = Object.hasOwn(obj, 'style') ? obj.style : null
  const rawPalette = Object.hasOwn(obj, 'palette') ? obj.palette : null

  const theme: ConfirmTheme = rawTheme === 'light' || rawTheme === 'dark' ? rawTheme : null
  const style: ConfirmStyle = rawStyle === 'classic' || rawStyle === 'tournament' ? rawStyle : null
  const palette: ConfirmPalette = style === 'tournament' && isTournamentPalette(rawPalette) ? rawPalette : null

  return { theme, style, palette }
}

export function skinBackgroundColor(appearance: Appearance, systemDark: boolean): string {
  const dark = appearance.theme === 'dark' || (appearance.theme === 'system' && systemDark)
  if (appearance.style === 'tournament') {
    if (appearance.palette === 'ice') return dark ? '#0c101a' : '#151b2c'
    return dark ? '#0e120c' : '#1b2217'
  }
  return dark ? '#08162a' : '#091d36'
}

/**
 * Generates an inline script setting unified root DOM attributes (`data-gg-theme`, `data-gg-palette`,
 * `data-mantine-color-scheme`) on `document.documentElement` before first paint. Returns null when
 * defaults suffice (`classic` + `system`).
 */
export function appearanceInitScript(appearance: Appearance): string | null {
  const lines: string[] = []
  if (appearance.style === 'tournament') {
    lines.push("document.documentElement.dataset.ggTheme = 'tournament';")
    if (appearance.palette === 'ice') {
      lines.push("document.documentElement.dataset.ggPalette = 'ice';")
    }
  }
  if (appearance.theme === 'light' || appearance.theme === 'dark') {
    lines.push(`document.documentElement.dataset.mantineColorScheme = '${appearance.theme}';`)
  }
  if (!lines.length) return null
  return `(() => { ${lines.join(' ')} })()`
}
