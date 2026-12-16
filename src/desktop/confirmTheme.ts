/**
 * What main's windows take from the app page: whether GameGrid is showing light or dark, and which
 * classic variant style is active. The page isn't trusted, so only known literals count; anything
 * else leaves the system theme / classic look. They choose colours only.
 */
export type ConfirmTheme = 'light' | 'dark' | null
export type ConfirmStyle = 'classic' | 'tournament' | 'modern' | null
export type ConfirmPalette = 'gold' | 'ice' | null

export const themeFrom = (value: unknown): ConfirmTheme => (value === 'light' || value === 'dark' ? value : null)
export const styleFrom = (value: unknown): ConfirmStyle => (value === 'classic' || value === 'tournament' || value === 'modern' ? value : null)
export const paletteFrom = (value: unknown): ConfirmPalette => (value === 'gold' || value === 'ice' ? value : null)
