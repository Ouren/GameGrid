/**
 * Untrusted remote text turned into safe local values (docs/contracts/tasks-t2.md §6). Pure.
 *
 * `bodyToDoc` is the S1 version: plain paragraphs, one per line, always inside the note allowlist.
 * S2 replaces it with the Markdown mapping (markdownToDoc), keeping the same contract: the output
 * always passes validateNoteBody and never contains HTML; remote text is never refused.
 */
import { NOTE_LIMITS, validateNoteBody } from '../model/noteBody'
import type { NoteDoc } from '../model/noteBody'
import { TASK_LIMITS } from './constants'

// C0 and C1 controls (but not tab/newline in bodies), DEL, bidi embeddings, overrides, isolates and marks.
const LINE_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g
const ONE_LINE_BAD = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g

/** Drops a lone surrogate (half an emoji) so the text is well-formed. */
const wellFormed = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')

/** Cuts to at most `max` UTF-16 units without splitting a surrogate pair (half an emoji). */
export function sliceWhole(s: string, max: number): string {
  const cut = s.slice(0, max)
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}

/** A one-line remote name (title, label, login): controls and bidi characters removed, capped. */
export function cleanOneLine(s: string, max: number): string {
  // Line breaks and tabs become spaces; every other control or bidi character is removed outright.
  const flat = wellFormed(String(s ?? '')).replace(/[\t\n\r\u000b\u000c]/g, ' ').replace(ONE_LINE_BAD, '')
  return sliceWhole(flat.replace(/\s+/g, ' ').trim(), max).trim()
}

/** Several lines of remote plain text: controls and bidi characters removed (not tabs or newlines), capped. */
export function cleanText(s: string, max: number): string {
  return sliceWhole(wellFormed(String(s ?? '')).replace(/\r\n?/g, '\n').replace(LINE_BAD, '').trim(), max).trim()
}

/**
 * Caps text at `maxBytes` of UTF-8 (the mirror's 64 KB body cap, contract §1), cutting on a
 * character boundary so no half-character is ever stored. The result is well-formed.
 */
export function capUtf8(s: string, maxBytes: number): string {
  const text = wellFormed(String(s ?? ''))
  if (text.length * 3 <= maxBytes) return text // cheap: even all-3-byte text fits
  let bytes = 0
  let end = 0
  for (const c of text) {
    const cp = c.codePointAt(0) as number
    const n = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
    if (bytes + n > maxBytes) break
    bytes += n
    end += c.length
  }
  return text.slice(0, end)
}

/** A task title from an issue title. Never empty: an empty remote title becomes "(untitled #n)". */
export function taskTitleFromRemote(title: string, number: number): string {
  return cleanOneLine(title, TASK_LIMITS.titleMax) || `(untitled #${number})`
}

const MAX_PARAGRAPHS = 2000

/** The remote body as a note document: one paragraph per non-empty line. null for an empty body. */
export function bodyToDoc(markdown: string): NoteDoc | null {
  const text = wellFormed(String(markdown ?? '').slice(0, 64 * 1024)).replace(LINE_BAD, '')
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((l) => l.replace(/\t/g, '  ').trim())
    .filter(Boolean)
    .slice(0, MAX_PARAGRAPHS)
    .map((l) => sliceWhole(l, NOTE_LIMITS.maxTextChars))
  if (!lines.length) return null
  const doc: NoteDoc = { type: 'doc', content: lines.map((l) => ({ type: 'paragraph', content: [{ type: 'text', text: l }] })) }
  try {
    return validateNoteBody(doc)
  } catch {
    // Over a size limit: keep what fits rather than refusing remote text.
    const short = sliceWhole(lines.join(' '), NOTE_LIMITS.maxTextChars)
    return validateNoteBody({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: short }] }] })
  }
}
