/**
 * The one thing main's windows take from the app page: whether GameGrid is showing light or dark.
 * The page isn't trusted, so only these two words count; anything else leaves the system theme.
 * It chooses colours and nothing else.
 */
export type ConfirmTheme = 'light' | 'dark' | null

export const themeFrom = (value: unknown): ConfirmTheme => (value === 'light' || value === 'dark' ? value : null)
