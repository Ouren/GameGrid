/**
 * Validation of a note's body, the ProseMirror / Tiptap JSON document. Pure on purpose: Zod only,
 * no Payload, no database, so the editor can run the very same check in the browser before saving
 * and the server can run it again (never trust the client).
 *
 * It REJECTS, it never strips or repairs: a document that is not entirely acceptable is refused,
 * with a message that can be shown to the user.
 *
 *  - only these nodes: doc, paragraph, text, heading (levels 1 to 3), bulletList, orderedList,
 *    listItem, blockquote, codeBlock, hardBreak, horizontalRule; only these marks: bold, italic,
 *    strike, code, link; and every node sits where the content model allows it
 *  - links: an absolute http:, https: or mailto: URL, no whitespace or control characters
 *  - at most 200 KB of JSON, 20 levels deep, 5,000 nodes; each text node 1 to 20,000 characters
 */
import { z } from 'zod'

export const NOTE_LIMITS = {
  maxBytes: 200 * 1024,
  maxDepth: 20,
  maxNodes: 5000,
  maxTextChars: 20_000,
  maxHrefChars: 2048,
} as const

export type NoteBodyErrorCode =
  | 'not-a-document'
  | 'too-large'
  | 'too-deep'
  | 'too-many-nodes'
  | 'node-not-allowed'
  | 'mark-not-allowed'
  | 'bad-structure'
  | 'bad-attrs'
  | 'bad-link'
  | 'bad-text'

/** A note body was refused. `message` is written for the person who typed the note. */
export class NoteBodyError extends Error {
  constructor(
    readonly code: NoteBodyErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'NoteBodyError'
  }
}

export type NoteNode = {
  type: string
  text?: string
  attrs?: Record<string, unknown> | null
  marks?: { type: string; attrs?: Record<string, unknown> | null }[]
  content?: NoteNode[]
}
export type NoteDoc = NoteNode & { type: 'doc' }

const BLOCKS = ['paragraph', 'heading', 'bulletList', 'orderedList', 'blockquote', 'codeBlock', 'horizontalRule']
const INLINE = ['text', 'hardBreak']
/** What each node may contain. `null` = nothing at all. */
const CONTENT: Record<string, readonly string[] | null> = {
  doc: BLOCKS,
  paragraph: INLINE,
  heading: INLINE,
  bulletList: ['listItem'],
  orderedList: ['listItem'],
  listItem: BLOCKS,
  blockquote: BLOCKS,
  codeBlock: ['text'],
  text: null,
  hardBreak: null,
  horizontalRule: null,
}
const MARKS = ['bold', 'italic', 'strike', 'code', 'link'] as const

const ALLOWED_NODE_KEYS = new Set(['type', 'content', 'attrs', 'marks', 'text'])
const ALLOWED_MARK_KEYS = new Set(['type', 'attrs'])
const LABEL: Record<string, string> = {
  paragraph: 'a paragraph',
  heading: 'a heading',
  bulletList: 'a bullet list',
  orderedList: 'a numbered list',
  listItem: 'a list item',
  blockquote: 'a quote',
  codeBlock: 'a code block',
  text: 'text',
  hardBreak: 'a line break',
  horizontalRule: 'a divider',
  doc: 'the note',
}
const label = (t: string) => LABEL[t] ?? `"${t.slice(0, 30)}"`

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

const headingAttrs = z.strictObject({ level: z.number().int().min(1).max(3) })
const orderedListAttrs = z.strictObject({ start: z.number().int().min(1).max(1_000_000).optional() })
const codeBlockAttrs = z.strictObject({ language: z.string().max(40).regex(/^[A-Za-z0-9_+#.-]*$/).nullable().optional() })
const noAttrs = z.strictObject({})
// target / rel are what the editor adds to links: only the exact safe values are accepted.
const linkAttrs = z.strictObject({
  href: z.string(),
  target: z.literal('_blank').nullable().optional(),
  rel: z.literal('noopener noreferrer').nullable().optional(),
  class: z.null().optional(),
  // Tiptap's Link always writes `title: null`. Only null is accepted: a real title is still refused.
  title: z.null().optional(),
})

function checkAttrs(type: string, attrs: unknown): Record<string, unknown> | null {
  if (attrs === undefined || attrs === null) {
    if (type === 'heading') throw new NoteBodyError('bad-attrs', 'A heading needs a level from 1 to 3.')
    if (type === 'link') throw new NoteBodyError('bad-link', 'A link needs a web address.')
    return null
  }
  const schema =
    type === 'heading' ? headingAttrs : type === 'orderedList' ? orderedListAttrs : type === 'codeBlock' ? codeBlockAttrs : type === 'link' ? linkAttrs : noAttrs
  const r = schema.safeParse(attrs)
  if (!r.success) {
    if (type === 'link') throw new NoteBodyError('bad-link', 'A link has settings that are not allowed.')
    throw new NoteBodyError('bad-attrs', type === 'heading' ? 'Headings can be level 1, 2 or 3.' : `${label(type)} has settings that are not allowed.`)
  }
  return r.data as Record<string, unknown>
}

/** An absolute http:, https: or mailto: URL with no whitespace or control characters. */
export function isSafeHref(href: unknown): href is string {
  if (typeof href !== 'string' || href.length === 0 || href.length > NOTE_LIMITS.maxHrefChars) return false
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(href)) return false
  if (!/^(https?|mailto):/i.test(href)) return false
  let u: URL
  try {
    u = new URL(href)
  } catch {
    return false
  }
  if (u.protocol === 'mailto:') return u.pathname.length > 0 && !u.pathname.startsWith('/')
  return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname.length > 0 && /^https?:\/\/[^/?#]/i.test(href)
}

function checkMarks(node: Record<string, unknown>, type: string): void {
  const marks = node.marks
  if (marks === undefined) return
  if (!Array.isArray(marks)) throw new NoteBodyError('bad-structure', 'The note is not formatted correctly.')
  if (type !== 'text' && marks.length > 0) throw new NoteBodyError('mark-not-allowed', `Formatting cannot be applied to ${label(type)}.`)
  const seen = new Set<string>()
  for (const m of marks) {
    if (!isObject(m) || typeof m.type !== 'string') throw new NoteBodyError('bad-structure', 'The note is not formatted correctly.')
    for (const k of Object.keys(m)) if (!ALLOWED_MARK_KEYS.has(k)) throw new NoteBodyError('mark-not-allowed', 'The note has formatting that is not allowed.')
    if (!(MARKS as readonly string[]).includes(m.type)) {
      throw new NoteBodyError('mark-not-allowed', `Formatting "${m.type.slice(0, 30)}" is not allowed in a note. Allowed: bold, italic, strikethrough, code and links.`)
    }
    if (seen.has(m.type)) throw new NoteBodyError('bad-structure', 'The same formatting is applied twice to one piece of text.')
    seen.add(m.type)
    const attrs = checkAttrs(m.type, m.attrs)
    if (m.type === 'link' && !isSafeHref(attrs?.href)) {
      throw new NoteBodyError('bad-link', 'Links must be complete web addresses starting with http://, https:// or mailto: (no spaces, no other kinds of link).')
    }
  }
}

/**
 * Checks a note body and returns it unchanged if (and only if) it is entirely acceptable.
 * Throws NoteBodyError, with a message to show to the user, for anything else.
 */
export function validateNoteBody(input: unknown): NoteDoc {
  if (!isObject(input) || input.type !== 'doc') throw new NoteBodyError('not-a-document', 'A note must be a document: { "type": "doc", "content": [...] }.')
  let json: string
  try {
    json = JSON.stringify(input)
  } catch {
    throw new NoteBodyError('not-a-document', 'The note cannot be saved because it is not plain data.')
  }
  const bytes = new TextEncoder().encode(json).length
  if (bytes > NOTE_LIMITS.maxBytes) {
    throw new NoteBodyError('too-large', `This note is too large (${Math.ceil(bytes / 1024)} KB). A note can be at most ${NOTE_LIMITS.maxBytes / 1024} KB.`)
  }

  let nodes = 0
  const visit = (node: unknown, depth: number, parent: string | null): void => {
    if (depth > NOTE_LIMITS.maxDepth) throw new NoteBodyError('too-deep', `This note is nested too deeply (more than ${NOTE_LIMITS.maxDepth} levels).`)
    if (++nodes > NOTE_LIMITS.maxNodes) throw new NoteBodyError('too-many-nodes', `This note has too many parts (more than ${NOTE_LIMITS.maxNodes}).`)
    if (!isObject(node) || typeof node.type !== 'string') throw new NoteBodyError('bad-structure', 'The note is not formatted correctly.')
    const type = node.type
    if (!Object.hasOwn(CONTENT, type) || (type === 'doc' && parent !== null)) {
      throw new NoteBodyError(
        'node-not-allowed',
        `${type === 'doc' ? 'A document inside a document' : `"${type.slice(0, 30)}"`} is not allowed in a note. Allowed: paragraphs, headings, lists, quotes, code blocks, line breaks and dividers.`,
      )
    }
    for (const k of Object.keys(node)) if (!ALLOWED_NODE_KEYS.has(k)) throw new NoteBodyError('bad-structure', 'The note has parts that are not allowed.')
    if (parent !== null && !(CONTENT[parent] ?? []).includes(type)) {
      throw new NoteBodyError('bad-structure', `${label(type)} cannot go inside ${label(parent)}.`)
    }
    checkAttrs(type, node.attrs)
    if (type === 'text') {
      const t = node.text
      if (typeof t !== 'string' || t.length === 0) throw new NoteBodyError('bad-text', 'The note has an empty piece of text.')
      if (t.length > NOTE_LIMITS.maxTextChars) {
        throw new NoteBodyError('bad-text', `A single piece of text can be at most ${NOTE_LIMITS.maxTextChars.toLocaleString('en-US')} characters (this one has ${t.length.toLocaleString('en-US')}).`)
      }
      if (node.content !== undefined) throw new NoteBodyError('bad-structure', 'Text cannot contain other parts.')
      if (parent === 'codeBlock' && Array.isArray(node.marks) && node.marks.length > 0) {
        throw new NoteBodyError('mark-not-allowed', 'Formatting cannot be applied inside a code block.')
      }
      checkMarks(node, type)
      return
    }
    if (node.text !== undefined) throw new NoteBodyError('bad-structure', `${label(type)} cannot hold text directly.`)
    checkMarks(node, type)
    const content = node.content
    if (content === undefined) return
    if (!Array.isArray(content)) throw new NoteBodyError('bad-structure', 'The note is not formatted correctly.')
    if (CONTENT[type] === null && content.length > 0) throw new NoteBodyError('bad-structure', `${label(type)} cannot contain anything.`)
    for (const child of content) visit(child, depth + 1, type)
  }
  visit(input, 1, null)
  return input as NoteDoc
}

/** An empty document: what a deleted note's body is blanked to. */
export const EMPTY_NOTE_DOC: NoteDoc = { type: 'doc', content: [{ type: 'paragraph' }] }

/** Extracts clean plain text from a ProseMirror/Tiptap `NoteDoc` JSON value. */
export function noteDocToPlainText(doc: unknown): string {
  if (!doc || typeof doc !== 'object') return ''
  const parts: string[] = []
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    const n = node as { type?: unknown; text?: unknown; content?: unknown }
    if (n.type === 'text' && typeof n.text === 'string') {
      parts.push(n.text)
    } else if (n.type === 'hardBreak') {
      parts.push('\n')
    } else if (Array.isArray(n.content)) {
      const before = parts.length
      for (const child of n.content) visit(child)
      if (
        (n.type === 'paragraph' || n.type === 'heading' || n.type === 'listItem' || n.type === 'blockquote' || n.type === 'codeBlock') &&
        parts.length > before
      ) {
        parts.push('\n')
      }
    }
  }
  visit(doc)
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim()
}

/** Converts plain reviewer text into a valid `validateNoteBody`-compatible `NoteDoc`. */
export function plainTextToNoteDoc(input: string): NoteDoc {
  const normalized = String(input ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n?/g, '\n')
    .slice(0, NOTE_LIMITS.maxTextChars)
  const lines = normalized.split('\n')
  const content: NoteDoc['content'] = []
  for (const line of lines) {
    if (line.length === 0) {
      content.push({ type: 'paragraph' })
    } else {
      content.push({ type: 'paragraph', content: [{ type: 'text', text: line }] })
    }
  }
  return content.length ? { type: 'doc', content } : EMPTY_NOTE_DOC
}
