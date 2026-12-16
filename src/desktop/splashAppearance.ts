/**
 * Pure appearance helper for the boot splash window: persists only allowlisted UI style/theme words
 * (`userData/splash-appearance.json`) so the splash matches Classic or Tournament before the server boots.
 */
export type SplashStyle = 'classic' | 'tournament' | 'modern'
export type SplashTheme = 'light' | 'dark' | 'system'
export type SplashPalette = 'gold' | 'ice'

export interface SplashAppearance {
  style: SplashStyle
  theme: SplashTheme
  palette: SplashPalette
}

export const DEFAULT_SPLASH_APPEARANCE: SplashAppearance = {
  style: 'classic',
  theme: 'system',
  palette: 'gold',
}

export function parseSplashAppearance(raw: unknown): SplashAppearance {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_SPLASH_APPEARANCE
  const obj = raw as Record<string, unknown>
  const style: SplashStyle = obj.style === 'classic' || obj.style === 'tournament' || obj.style === 'modern' ? obj.style : 'classic'
  const theme: SplashTheme = obj.theme === 'light' || obj.theme === 'dark' || obj.theme === 'system' ? obj.theme : 'system'
  const palette: SplashPalette = obj.palette === 'ice' ? 'ice' : 'gold'
  return { style, theme, palette }
}

export function splashWindowBg(appearance: SplashAppearance, systemDark: boolean): string {
  const dark = appearance.theme === 'dark' || (appearance.theme === 'system' && systemDark)
  if (appearance.style === 'tournament') {
    if (appearance.palette === 'ice') return dark ? '#0c101a' : '#151b2c'
    return dark ? '#0e120c' : '#1b2217'
  }
  return dark ? '#08162a' : '#091d36'
}

export function splashInitScript(appearance: SplashAppearance): string | null {
  const lines: string[] = []
  if (appearance.style === 'tournament') {
    lines.push("document.documentElement.dataset.style = 'tournament';")
    if (appearance.palette === 'ice') {
      lines.push("document.documentElement.dataset.palette = 'ice';")
    }
  }
  if (appearance.theme === 'light' || appearance.theme === 'dark') {
    lines.push(`document.documentElement.dataset.theme = '${appearance.theme}';`)
  }
  if (!lines.length) return null
  return `(() => { ${lines.join(' ')} })()`
}
