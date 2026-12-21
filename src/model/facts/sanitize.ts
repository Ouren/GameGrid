/**
 * Shared untrusted-text sanitization and value-checking helpers for all Facts Block formatters.
 * Every analyzer reads user files from disk, so every string is stripped of control characters,
 * line/paragraph separators, zero-width characters, and Unicode bidi overrides, then length-capped.
 */
export type RawRecord = Record<string, unknown>

export const FACT_MAX_TEXT = 200
export const FACT_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g

export const isRawRecord = (v: unknown): v is RawRecord => Boolean(v) && typeof v === 'object' && !Array.isArray(v)
export const factCount = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
export const factFinite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
export const formatFactNum = (n: number): string => n.toLocaleString('en-US')

/** Returns a single-line, bidi-safe, length-capped string, or `null` when empty/non-string. */
export function cleanFactText(value: unknown, maxLen = FACT_MAX_TEXT): string | null {
  if (typeof value !== 'string') return null
  const clean = value.slice(0, maxLen * 2).replace(FACT_CONTROL_RE, '').trim()
  if (!clean) return null
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}...` : clean
}

/** Same as `cleanFactText`, returning `''` instead of `null` for inline interpolation. */
export function cleanFactString(value: unknown, maxLen = FACT_MAX_TEXT): string {
  return cleanFactText(value, maxLen) ?? ''
}
