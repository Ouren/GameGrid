/**
 * The Markdown parser for remote issue bodies (docs/contracts/tasks-t2.md §6): GitHub-flavoured
 * Markdown (tables, task lists, strikethrough, autolinks) through mdast-util-from-markdown with the
 * GFM extensions, all MIT. HTML is never interpreted: html nodes reach markdown.ts, which turns
 * them into literal text. Server only.
 */
import { fromMarkdown } from 'mdast-util-from-markdown'
import { gfmFromMarkdown } from 'mdast-util-gfm'
import { gfm } from 'micromark-extension-gfm'

import type { MdNode } from './markdown'

export function parseMarkdown(md: string): MdNode {
  return fromMarkdown(md, { extensions: [gfm()], mdastExtensions: [gfmFromMarkdown()] }) as unknown as MdNode
}
