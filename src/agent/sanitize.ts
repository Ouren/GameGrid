/**
 * Normalization and untrusted-data wrapping for agent-facing responses (docs/agents/security.md §4).
 * Strips control characters, Unicode bidi overrides, and zero-width markers, NFKC-normalizes,
 * collapses whitespace, and caps lengths so user/repo text cannot inject control directives.
 */
const CONTROL_AND_BIDI = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g

export function cleanUntrustedText(raw: unknown, maxLen = 500, opts?: { ellipsis?: boolean }): string {
  if (raw === null || raw === undefined) return ''
  let text = String(raw)
  try {
    text = text.normalize('NFKC')
  } catch {
    // keep raw string if normalization fails
  }
  text = text.replace(CONTROL_AND_BIDI, '')
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
  if (text.length > maxLen) {
    if (opts?.ellipsis === false) {
      return text.slice(0, Math.max(0, maxLen)).trimEnd()
    }
    return `${text.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`
  }
  return text
}

/** Extracts plain text from a TipTap/ProseMirror JSON doc without interpreting markup. */
export function extractRichTextPlain(node: unknown, maxLen = 1000): string {
  const parts: string[] = []
  let total = 0
  const walk = (v: unknown) => {
    if (total >= maxLen + 64 || !v || typeof v !== 'object') return
    if (Array.isArray(v)) {
      for (const item of v) walk(item)
      return
    }
    const obj = v as Record<string, unknown>
    if (typeof obj.text === 'string') {
      parts.push(obj.text)
      total += obj.text.length
    }
    if (obj.content) walk(obj.content)
  }
  walk(node)
  return cleanUntrustedText(parts.join(' '), maxLen)
}

export function wrapUntrusted<T extends Record<string, unknown>>(
  fields: T,
  maxLen = 500,
): { [K in keyof T]: string } {
  const out = {} as { [K in keyof T]: string }
  for (const [k, v] of Object.entries(fields)) {
    out[k as keyof T] = cleanUntrustedText(v, maxLen)
  }
  return out
}

export function clampLimit(raw: string | null, fallback = 50, max = 100): number {
  if (!raw || !/^\d+$/.test(raw)) return fallback
  return Math.max(1, Math.min(max, Number(raw)))
}

export function parsePositiveInt(raw: string | null): number | null {
  if (!raw || !/^\d{1,15}$/.test(raw)) return null
  const n = Number(raw)
  return Number.isSafeInteger(n) && n >= 1 ? n : null
}
