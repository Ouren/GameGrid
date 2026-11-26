/**
 * The one entry point for turning a remote issue body into a task description (contract §6):
 * GitHub Markdown through markdownParse.ts and the mapping in markdown.ts. The result always passes
 * validateNoteBody and never contains HTML. Tests may swap the parser. Server only.
 */
import { validateNoteBody, type NoteDoc } from '../model/noteBody'
import { markdownToDocWith, type MdNode } from './markdown'
import { parseMarkdown } from './markdownParse'
import { bodyToDoc } from './remoteText'

let parser: ((md: string) => MdNode) | null = parseMarkdown

/** Installs the Markdown parser (markdownParse.ts does this on import). */
export function useMarkdownParser(p: ((md: string) => MdNode) | null): void {
  parser = p
}

export function bodyToDocSafe(markdown: string): NoteDoc | null {
  return parser ? markdownToDocWith(parser, markdown) : bodyToDoc(markdown)
}

/**
 * A mirror row's body as a note document: the one stored when the row was written (bodyDoc), checked
 * again cheaply, or, for a row written before bodyDoc existed, made now. Never throws.
 */
export function mirrorBodyDoc(item: object): NoteDoc | null {
  const row = item as { bodyDoc?: unknown; bodyMarkdown?: unknown }
  if (row.bodyDoc && typeof row.bodyDoc === 'object') {
    try {
      return validateNoteBody(row.bodyDoc)
    } catch {
      // Not a valid document (an older or damaged row): made again below.
    }
  }
  const md = String(row.bodyMarkdown ?? '')
  return md.trim() ? bodyToDocSafe(md) : null
}
