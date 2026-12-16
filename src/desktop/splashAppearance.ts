/**
 * Thin Splash-window adapter over the shared appearance contract (`src/prefs/appearance.ts`).
 */
import {
  DEFAULT_APPEARANCE,
  appearanceInitScript,
  parseAppearance,
  skinBackgroundColor,
  type Appearance,
  type Theme,
  type TournamentPalette,
  type UiStyle,
} from '../prefs/appearance'

export type SplashStyle = UiStyle
export type SplashTheme = Theme
export type SplashPalette = TournamentPalette
export type SplashAppearance = Appearance

export const DEFAULT_SPLASH_APPEARANCE = DEFAULT_APPEARANCE
export const parseSplashAppearance = parseAppearance
export const splashWindowBg = skinBackgroundColor
export const splashInitScript = appearanceInitScript
