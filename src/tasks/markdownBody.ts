/**
 * The one entry point for turning a remote issue body into a task description (contract §6):
 * GitHub Markdown through markdownParse.ts and the mapping in markdown.ts. The result always passes
 * validateNoteBody and never contains HTML. Tests may swap the parser. Server only.
 */
import type { NoteDoc } from '../model/noteBody'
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
