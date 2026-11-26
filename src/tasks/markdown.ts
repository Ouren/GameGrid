/**
 * Safe Markdown (docs/contracts/tasks-t2.md §6): GitHub's Markdown, an UNTRUSTED input, mapped onto
 * the note allowlist (src/model/noteBody.ts) and nothing else. Pure: it takes the syntax tree that
 * mdast-util-from-markdown (+ GFM) produces, so it can be tested and fuzzed on its own; the parse
 * wrapper is src/tasks/markdownParse.ts.
 *
 *  - Raw HTML becomes literal text. Nothing renders as HTML anywhere.
 *  - Images never load: they become "🖼 alt (image on GitHub)", a link only when the address is safe.
 *  - Links: http, https and mailto only (isSafeHref); anything else is plain text.
 *  - Tables become code blocks; task-list items get ☐ / ☑; headings 4-6 become level 3.
 *  - The output always passes validateNoteBody. If a size limit is hit, the plain-paragraph fallback
 *    (remoteText.bodyToDoc) is used: remote text is never refused, and never raw.
 */
import { NOTE_LIMITS, NoteBodyError, isSafeHref, validateNoteBody } from '../model/noteBody'
import type { NoteDoc, NoteNode } from '../model/noteBody'
import { bodyToDoc } from './remoteText'

/** The parts of an mdast node this module reads (mdast-util-from-markdown + mdast-util-gfm). */
export interface MdNode {
  type: string
  value?: string
  depth?: number
  ordered?: boolean | null
  start?: number | null
  checked?: boolean | null
  lang?: string | null
  url?: string
  alt?: string | null
  children?: MdNode[]
}

type Mark = { type: 'bold' | 'italic' | 'strike' | 'code' | 'link'; attrs?: { href: string } }

/** Deeper blocks are flattened to text, well inside the note limit of 20 levels. */
const MAX_BLOCK_DEPTH = 12
const MAX_BLOCKS = 2000

// Control characters and bidi embeddings/overrides/isolates are dropped from remote text. Built from
// char codes so no such character ever sits in this source file.
const ch = (...codes: number[]) => String.fromCharCode(...codes)
const BAD = new RegExp(`[${ch(0)}-${ch(8)}${ch(11, 12)}${ch(14)}-${ch(31)}${ch(127)}-${ch(159)}${ch(0x202a)}-${ch(0x202e)}${ch(0x2066)}-${ch(0x2069)}${ch(0x200e, 0x200f, 0x061c)}]`, 'g')
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
const clean = (s: string) => s.replace(LONE, '').replace(BAD, '')

/** Text nodes for a string, split so no single text node passes the note limit. Empty text gives nothing. */
function textNodes(s: string, marks: Mark[]): NoteNode[] {
  const t = clean(s)
  if (!t) return []
  const out: NoteNode[] = []
  for (let i = 0; i < t.length; i += NOTE_LIMITS.maxTextChars) {
    const part = t.slice(i, i + NOTE_LIMITS.maxTextChars)
    out.push(marks.length ? { type: 'text', text: part, marks: marks.map((m) => ({ ...m })) } : { type: 'text', text: part })
  }
  return out
}

const withMark = (marks: Mark[], m: Mark): Mark[] => (marks.some((x) => x.type === m.type) ? marks : [...marks, m])

/** Plain text of a subtree (for alt text, table cells, flattened blocks). */
export function plainText(n: MdNode): string {
  if (n.type === 'image') return n.alt ?? ''
  if (n.type === 'break') return '\n'
  if (typeof n.value === 'string' && !n.children) return n.value
  return (n.children ?? []).map(plainText).join('')
}

/** Inline content: text with marks, hard breaks. */
function inline(nodes: MdNode[] | undefined, marks: Mark[]): NoteNode[] {
  const out: NoteNode[] = []
  for (const n of nodes ?? []) {
    switch (n.type) {
      case 'text':
        out.push(...textNodes(n.value ?? '', marks))
        break
      case 'html': // raw HTML: shown as the literal text it is
        out.push(...textNodes(n.value ?? '', marks))
        break
      case 'strong':
        out.push(...inline(n.children, withMark(marks, { type: 'bold' })))
        break
      case 'emphasis':
        out.push(...inline(n.children, withMark(marks, { type: 'italic' })))
        break
      case 'delete':
        out.push(...inline(n.children, withMark(marks, { type: 'strike' })))
        break
      case 'inlineCode':
        // Code takes no other formatting, as in the editor.
        out.push(...textNodes(n.value ?? '', [{ type: 'code' }]))
        break
      case 'break':
        out.push({ type: 'hardBreak' })
        break
      case 'link': {
        const href = n.url ?? ''
        const inner = marks.some((m) => m.type === 'link') ? marks : isSafeHref(href) ? withMark(marks, { type: 'link', attrs: { href } }) : marks
        const kids = inline(n.children, inner)
        out.push(...(kids.length ? kids : textNodes(href, inner)))
        break
      }
      case 'image': {
        const href = n.url ?? ''
        const label = `🖼 ${n.alt?.trim() || 'image'} (image on GitHub)`
        const m = !marks.some((x) => x.type === 'link') && isSafeHref(href) ? withMark(marks, { type: 'link', attrs: { href } }) : marks
        out.push(...textNodes(label, m))
        break
      }
      default:
        // linkReference, imageReference, footnoteReference and anything unknown: their text only.
        out.push(...textNodes(plainText(n), marks))
    }
  }
  return out
}

const paragraph = (content: NoteNode[]): NoteNode => (content.length ? { type: 'paragraph', content } : { type: 'paragraph' })
const codeBlock = (text: string, lang?: string | null): NoteNode => {
  const language = lang && /^[A-Za-z0-9_+#.-]{1,40}$/.test(lang) ? lang : null
  const kids = textNodes(text, [])
  return { type: 'codeBlock', ...(language ? { attrs: { language } } : {}), ...(kids.length ? { content: kids } : {}) }
}

/** A table as a code block, one row per line, cells separated by " | ". */
function tableText(n: MdNode): string {
  return (n.children ?? []).map((row) => (row.children ?? []).map((cell) => plainText(cell).replace(/\s+/g, ' ').trim()).join(' | ')).join('\n')
}

let blockBudget = 0

/** Block content, depth-limited; too deep becomes a plain paragraph. */
function blocks(nodes: MdNode[] | undefined, depth: number): NoteNode[] {
  const out: NoteNode[] = []
  for (const n of nodes ?? []) {
    if (blockBudget-- <= 0) break
    if (depth >= MAX_BLOCK_DEPTH) {
      const p = paragraph(textNodes(plainText(n), []))
      if (p.content) out.push(p)
      continue
    }
    switch (n.type) {
      case 'paragraph':
        out.push(paragraph(inline(n.children, [])))
        break
      case 'heading': {
        const content = inline(n.children, [])
        out.push(content.length ? { type: 'heading', attrs: { level: Math.min(3, Math.max(1, n.depth ?? 1)) }, content } : paragraph([]))
        break
      }
      case 'thematicBreak':
        out.push({ type: 'horizontalRule' })
        break
      case 'blockquote': {
        const inner = blocks(n.children, depth + 1)
        out.push({ type: 'blockquote', content: inner.length ? inner : [paragraph([])] })
        break
      }
      case 'code':
        out.push(codeBlock(n.value ?? '', n.lang))
        break
      case 'html':
        out.push(paragraph(textNodes(n.value ?? '', [])))
        break
      case 'table':
        out.push(codeBlock(tableText(n)))
        break
      case 'list': {
        const items: NoteNode[] = []
        for (const item of n.children ?? []) {
          let inner = blocks(item.children, depth + 2)
          if (typeof item.checked === 'boolean') {
            const box = item.checked ? '☑ ' : '☐ '
            const first = inner[0]
            if (first?.type === 'paragraph') inner = [{ ...first, content: [...textNodes(box, []), ...(first.content ?? [])] }, ...inner.slice(1)]
            else inner = [paragraph(textNodes(box, [])), ...inner]
          }
          items.push({ type: 'listItem', content: inner.length ? inner : [paragraph([])] })
        }
        if (!items.length) break
        if (n.ordered) {
          const start = Math.min(1_000_000, Math.max(1, Math.floor(n.start ?? 1)))
          out.push({ type: 'orderedList', ...(start !== 1 ? { attrs: { start } } : {}), content: items })
        } else out.push({ type: 'bulletList', content: items })
        break
      }
      case 'definition':
      case 'yaml':
      case 'toml':
        break // link definitions and front matter carry no visible text
      default: {
        // footnoteDefinition and anything unknown: its text as a paragraph.
        const p = paragraph(textNodes(plainText(n), []))
        if (p.content) out.push(p)
      }
    }
  }
  return out
}

/**
 * A parsed Markdown tree as a note document, or null when it has no visible text. The result always
 * passes validateNoteBody; past a size limit, the plain-paragraph fallback of the raw text is used.
 */
export function mdastToDoc(tree: MdNode, raw: string): NoteDoc | null {
  blockBudget = MAX_BLOCKS
  const content = blocks(tree.children, 0).filter((b) => !(b.type === 'paragraph' && !b.content))
  if (!content.length) return null
  try {
    return validateNoteBody({ type: 'doc', content })
  } catch (e) {
    if (e instanceof NoteBodyError) return bodyToDoc(raw)
    throw e
  }
}

export const MARKDOWN_MAX = 64 * 1024

/** GitHub Markdown → a safe note document, with the parser passed in (markdownParse.ts gives the real one). */
export function markdownToDocWith(parse: (md: string) => MdNode, markdown: string): NoteDoc | null {
  const md = String(markdown ?? '').slice(0, MARKDOWN_MAX)
  if (!md.trim()) return null
  let tree: MdNode
  try {
    tree = parse(md)
  } catch {
    return bodyToDoc(md)
  }
  return mdastToDoc(tree, md)
}
