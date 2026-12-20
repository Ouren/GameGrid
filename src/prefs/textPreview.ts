/**
 * Zero-dependency preferences for text and structured-data preview (syntax highlighting, color theme, font size,
 * line numbers, word wrap, tab size). Imported by `constants.ts` (startup shell) and `schema.ts` (Zod validation).
 */

export const SYNTAX_THEMES = ['auto', 'classic', 'high-contrast', 'monokai', 'solarized'] as const
export type SyntaxTheme = (typeof SYNTAX_THEMES)[number]

export const SYNTAX_THEME_LABELS: Record<SyntaxTheme, string> = {
  auto: 'Auto (match app theme)',
  classic: 'Classic IDE',
  'high-contrast': 'High contrast',
  monokai: 'Monokai',
  solarized: 'Solarized',
}

export const TEXT_FONT_SIZE_MIN = 11
export const TEXT_FONT_SIZE_MAX = 20

export const TEXT_TAB_SIZES = [2, 4] as const
export type TextTabSize = (typeof TEXT_TAB_SIZES)[number]

export interface TextPreviewPrefs {
  syntaxHighlighting: boolean
  theme: SyntaxTheme
  fontSize: number
  lineNumbers: boolean
  wordWrap: boolean
  tabSize: TextTabSize
}

export const DEFAULT_TEXT_PREVIEW: TextPreviewPrefs = {
  syntaxHighlighting: true,
  theme: 'auto',
  fontSize: 13,
  lineNumbers: true,
  wordWrap: false,
  tabSize: 2,
}

export const isSyntaxTheme = (v: unknown): v is SyntaxTheme =>
  typeof v === 'string' && (SYNTAX_THEMES as readonly string[]).includes(v)

export const isTextTabSize = (v: unknown): v is TextTabSize => v === 2 || v === 4

/** Normalizes partial or malformed text-preview preferences to valid bounded defaults without throwing. */
export function cleanTextPreview(raw: unknown): TextPreviewPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_TEXT_PREVIEW }
  const r = raw as Record<string, unknown>
  const fontSizeRaw = typeof r.fontSize === 'number' && Number.isFinite(r.fontSize) ? Math.round(r.fontSize) : DEFAULT_TEXT_PREVIEW.fontSize
  const fontSize = Math.min(TEXT_FONT_SIZE_MAX, Math.max(TEXT_FONT_SIZE_MIN, fontSizeRaw))
  return {
    syntaxHighlighting: typeof r.syntaxHighlighting === 'boolean' ? r.syntaxHighlighting : DEFAULT_TEXT_PREVIEW.syntaxHighlighting,
    theme: isSyntaxTheme(r.theme) ? r.theme : DEFAULT_TEXT_PREVIEW.theme,
    fontSize,
    lineNumbers: typeof r.lineNumbers === 'boolean' ? r.lineNumbers : DEFAULT_TEXT_PREVIEW.lineNumbers,
    wordWrap: typeof r.wordWrap === 'boolean' ? r.wordWrap : DEFAULT_TEXT_PREVIEW.wordWrap,
    tabSize: isTextTabSize(r.tabSize) ? r.tabSize : DEFAULT_TEXT_PREVIEW.tabSize,
  }
}
