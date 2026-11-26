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

// C0 and C1 controls (but not tab/newline in bodies), DEL, bidi embeddings, overrides and isolates.
const LINE_BAD = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g
const ONE_LINE_BAD = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g

/** Drops a lone surrogate (half an emoji) so the text is well-formed. */
const wellFormed = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')

/** A one-line remote name (title, label, login): controls and bidi characters removed, capped. */
export function cleanOneLine(s: string, max: number): string {
  return wellFormed(String(s ?? '')).replace(ONE_LINE_BAD, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim()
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
    .map((l) => l.slice(0, NOTE_LIMITS.maxTextChars))
  if (!lines.length) return null
  const doc: NoteDoc = { type: 'doc', content: lines.map((l) => ({ type: 'paragraph', content: [{ type: 'text', text: l }] })) }
  try {
    return validateNoteBody(doc)
  } catch {
    // Over a size limit: keep what fits rather than refusing remote text.
    const short = lines.join(' ').slice(0, NOTE_LIMITS.maxTextChars)
    return validateNoteBody({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: short }] }] })
  }
}
