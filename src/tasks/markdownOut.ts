/**
 * Note document → GitHub Markdown, and the round-trip check that decides whether an issue
 * description may be edited and sent from GameGrid (docs/integrations/github-two-way-sync.md §2.4).
 *
 * The serializer covers the note allowlist only (src/model/noteBody.ts): paragraphs, headings 1–3,
 * lists, quotes, code blocks, rules, hard breaks, and bold, italic, strike, code and link marks. So
 * nothing it writes can carry HTML, images or hidden content. It writes common GitHub style:
 *  - `-` bullets;
 *  - `**bold**`, `*italic*`, `~~strike~~`;
 *  - fenced code;
 *  - `---` rules;
 *  - escaping only where a character would otherwise change the meaning.
 *
 * A description is editable only if BOTH checks pass:
 *  - the text check: Markdown → document → Markdown gives back the same text, after normalising
 *    line endings and spaces on blank lines;
 *  - the meaning check: parsing that output gives the same document again.
 * Anything else (another Markdown style, tables, images, HTML, a lossy mapping) makes it read-only.
 * GameGrid never sends a body it can't reproduce.
 *
 * Pure: the caller passes the parser, so the check runs in the Markdown worker with its time limit.
 */
import type { NoteDoc, NoteNode } from '../model/noteBody'
import { mdastToDoc, type MdNode } from './markdown'
import { sameValue } from './sync/fieldSync'

type Mark = NonNullable<NoteNode['marks']>[number]

/** Marks in the order they nest, outermost first. `code` is innermost and takes no other mark inside it. */
const ORDER = ['link', 'bold', 'italic', 'strike', 'code'] as const
const OPEN: Record<string, string> = { bold: '**', italic: '*', strike: '~~' }

const rank = (m: Mark) => ORDER.indexOf(m.type as (typeof ORDER)[number])
const sortMarks = (ms: readonly Mark[] | undefined) => [...(ms ?? [])].sort((a, b) => rank(a) - rank(b))
const sameMark = (a: Mark, b: Mark) => a.type === b.type && (a.type !== 'link' || a.attrs?.href === b.attrs?.href)

/**
 * Escapes text so the parser reads it as plain text. Minimal on purpose: `file_name` stays as it
 * is, because an underscore inside a word never makes emphasis on GitHub. The meaning check catches
 * anything this misses.
 */
function escapeText(s: string, atLineStart: boolean): string {
  let out = s.replace(/[\\`*[\]<]/g, (c) => `\\${c}`)
  out = out.replace(/~~/g, '\\~\\~')
  // An underscore at a word boundary could open or close emphasis.
  out = out.replace(/(^|[^\p{L}\p{N}])_|_(?=$|[^\p{L}\p{N}])/gu, (m) => m.replace('_', '\\_'))
  if (atLineStart) out = escapeLineStart(out)
  return out
}

/** Characters that start a block when they open a line. */
function escapeLineStart(s: string): string {
  return s
    .replace(/^(#{1,6})(?=\s|$)/, '\\$1')
    .replace(/^([-+])(?=\s|$)/, '\\$1')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
    .replace(/^>/, '\\>')
    .replace(/^(=+|-+)\s*$/, (m) => `\\${m}`)
}

/** The shortest run of backticks that doesn't occur in `s`, for a code span or fence. */
function fenceFor(s: string, min: number): string {
  let n = min
  const runs = s.match(/`+/g) ?? []
  while (runs.some((r) => r.length === n)) n++
  return '`'.repeat(n)
}

function inline(nodes: readonly NoteNode[] | undefined): string {
  let out = ''
  const open: Mark[] = []
  let lineStart = true
  const close = (keep: number) => {
    while (open.length > keep) {
      const m = open.pop()!
      if (m.type === 'link') {
        out += `](${String(m.attrs?.href ?? '')})`
        continue
      }
      // A closing delimiter after a space can't close emphasis: move the space outside it.
      const ws = /[ \t]+$/.exec(out)?.[0] ?? ''
      out = out.slice(0, out.length - ws.length) + (OPEN[m.type] ?? '') + ws
    }
  }
  for (const n of nodes ?? []) {
    if (n.type === 'hardBreak') {
      close(0)
      out += '\\\n'
      lineStart = true
      continue
    }
    const marks = sortMarks(n.marks)
    const code = marks.find((m) => m.type === 'code')
    const outer = marks.filter((m) => m.type !== 'code')
    let keep = 0
    while (keep < open.length && keep < outer.length && sameMark(open[keep], outer[keep])) keep++
    close(keep)
    let text = n.text ?? ''
    const opening = outer.slice(keep)
    // An opening delimiter before a space can't open emphasis: write the space first.
    if (!code && opening.some((m) => m.type !== 'link')) {
      const ws = /^[ \t]+/.exec(text)?.[0] ?? ''
      out += ws
      text = text.slice(ws.length)
    }
    for (const m of opening) {
      out += m.type === 'link' ? '[' : (OPEN[m.type] ?? '')
      open.push(m)
    }
    if (code) {
      const f = fenceFor(text, 1)
      const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
      out += `${f}${pad}${text}${pad}${f}`
    } else {
      out += text
        .split('\n')
        .map((line, i) => escapeText(line, lineStart || i > 0))
        .join('\n')
    }
    lineStart = false
  }
  close(0)
  return out
}

const indent = (s: string, by: string, first: string) =>
  s
    .split('\n')
    .map((line, i) => (i === 0 ? first + line : line ? by + line : line))
    .join('\n')

function block(n: NoteNode): string {
  switch (n.type) {
    case 'paragraph':
      return inline(n.content)
    case 'heading':
      return `${'#'.repeat(Number(n.attrs?.level ?? 1))} ${inline(n.content)}`
    case 'horizontalRule':
      return '---'
    case 'codeBlock': {
      const text = (n.content ?? []).map((t) => t.text ?? '').join('')
      const f = fenceFor(text, 3)
      const lang = typeof n.attrs?.language === 'string' ? n.attrs.language : ''
      return `${f}${lang}\n${text}${text.endsWith('\n') || !text ? '' : '\n'}${f}`
    }
    case 'blockquote':
      return blocks(n.content)
        .split('\n')
        .map((line) => (line ? `> ${line}` : '>'))
        .join('\n')
    case 'bulletList':
    case 'orderedList': {
      const items = n.content ?? []
      // A list is tight when no item holds more than one block that isn't a nested list.
      const isList = (b: NoteNode) => b.type === 'bulletList' || b.type === 'orderedList'
      const tight = items.every((it) => (it.content ?? []).filter((b) => !isList(b)).length <= 1)
      const start = n.type === 'orderedList' ? Number(n.attrs?.start ?? 1) : 0
      return items
        .map((it, i) => {
          const marker = n.type === 'orderedList' ? `${start + i}. ` : '- '
          return indent(blocks(it.content, tight ? '\n' : '\n\n'), ' '.repeat(marker.length), marker)
        })
        .join(tight ? '\n' : '\n\n')
    }
    default:
      return ''
  }
}

function blocks(nodes: readonly NoteNode[] | undefined, sep = '\n\n'): string {
  return (nodes ?? []).map(block).join(sep)
}

/** A note document as GitHub Markdown, with `\n` line endings, or `\r\n` when asked. */
export function docToMarkdown(doc: NoteDoc | null, lineEnding: '\n' | '\r\n' = '\n'): string {
  if (!doc) return ''
  const md = blocks(doc.content)
  return lineEnding === '\n' ? md : md.replace(/\n/g, '\r\n')
}

/**
 * The normalisation both checks use: line endings become `\n`, spaces on blank lines go, and
 * trailing newlines go. Nothing else changes: two-space hard breaks are kept.
 */
export function normaliseMarkdown(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/^[ \t]+$/gm, '')
    .replace(/\n+$/, '')
}

/** The line ending a body mostly uses, so a sent edit leaves unchanged lines byte-for-byte. */
export function lineEndingOf(s: string): '\n' | '\r\n' {
  const crlf = (s.match(/\r\n/g) ?? []).length
  const lf = (s.match(/\n/g) ?? []).length - crlf
  return crlf > lf ? '\r\n' : '\n'
}

const EMPHASIS = new Set(['bold', 'italic', 'strike'])

/** Text nodes split so that spaces at the edges stand alone, without emphasis marks. */
function canonicalInline(nodes: readonly NoteNode[]): NoteNode[] {
  const parts: NoteNode[] = []
  for (const n of nodes) {
    if (n.type !== 'text' || (n.marks ?? []).some((m) => m.type === 'code')) {
      parts.push(n)
      continue
    }
    const text = n.text ?? ''
    const m = /^([ \t]*)([\s\S]*?)([ \t]*)$/.exec(text)!
    const plainMarks = (n.marks ?? []).filter((x) => !EMPHASIS.has(x.type))
    const piece = (t: string, marks: NoteNode['marks']) => {
      if (t) parts.push(marks?.length ? { type: 'text', text: t, marks: sortMarks(marks) } : { type: 'text', text: t })
    }
    piece(m[1], plainMarks)
    piece(m[2], n.marks)
    piece(m[3], plainMarks)
  }
  // Join neighbours with the same marks.
  const out: NoteNode[] = []
  for (const p of parts) {
    const last = out[out.length - 1]
    if (last?.type === 'text' && p.type === 'text' && sameValue(sortMarks(last.marks), sortMarks(p.marks))) {
      out[out.length - 1] = { ...last, text: (last.text ?? '') + (p.text ?? '') }
    } else out.push(p)
  }
  return out
}

function canonical(n: NoteNode): NoteNode {
  if (!n.content) return n
  const inlineParent = n.type === 'paragraph' || n.type === 'heading'
  return { ...n, content: inlineParent ? canonicalInline(n.content) : n.content.map(canonical) }
}

/**
 * The same document, ignoring what can't be seen: whether a space at the edge of a bold, italic
 * or struck-through run is itself marked, and how text is split into nodes.
 */
export function sameDoc(a: NoteDoc | null, b: NoteDoc | null): boolean {
  if (!a || !b) return a === b
  return sameValue(canonical(a), canonical(b))
}

export type RoundTrip =
  | { ok: true; doc: NoteDoc | null }
  | { ok: false; reason: 'text-differs' | 'meaning-differs' }

/**
 * Can this issue body be edited and sent from GameGrid? `parse` is the GFM parser
 * (markdownParse.ts), run by the caller in the Markdown worker.
 */
export function roundTrips(markdown: string, parse: (md: string) => MdNode): RoundTrip {
  const doc = mdastToDoc(parse(markdown), markdown)
  const out = docToMarkdown(doc)
  if (normaliseMarkdown(out) !== normaliseMarkdown(markdown)) return { ok: false, reason: 'text-differs' }
  const again = out ? mdastToDoc(parse(out), out) : null
  if (!sameDoc(again, doc)) return { ok: false, reason: 'meaning-differs' }
  return { ok: true, doc }
}
