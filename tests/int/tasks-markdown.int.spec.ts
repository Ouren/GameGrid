/**
 * Safe Markdown (docs/contracts/tasks-t2.md §6): the mapping from a parsed tree onto the note
 * allowlist, rule by rule, then a fuzz of random hostile trees (600 cases) where the output must
 * always pass validateNoteBody and keep only safe links. Once the lead installs the parser, a
 * string-level fuzz through markdownParse.ts is added as well.
 */
import { describe, expect, it } from 'vitest'

import { isSafeHref, validateNoteBody } from '@/model/noteBody'
import type { NoteNode } from '@/model/noteBody'
import { markdownToDocWith, mdastToDoc, type MdNode } from '@/tasks/markdown'

const root = (...children: MdNode[]): MdNode => ({ type: 'root', children })
const p = (...children: MdNode[]): MdNode => ({ type: 'paragraph', children })
const t = (value: string): MdNode => ({ type: 'text', value })
const ch = (...codes: number[]) => String.fromCharCode(...codes)

/** Every node in a document, for assertions. */
function walk(n: NoteNode, out: NoteNode[] = []): NoteNode[] {
  out.push(n)
  for (const c of n.content ?? []) walk(c, out)
  return out
}
const textOf = (n: NoteNode | null) => (n ? walk(n).map((x) => x.text ?? '').join('') : '')
const hrefs = (n: NoteNode | null) => (n ? walk(n).flatMap((x) => (x.marks ?? []).filter((m) => m.type === 'link').map((m) => String(m.attrs?.href))) : [])

describe('markdown mapping rules', () => {
  it('maps paragraphs, marks, headings (4-6 become 3), quotes, code and rules', () => {
    const doc = mdastToDoc(
      root(
        { type: 'heading', depth: 5, children: [t('Deep heading')] },
        p({ type: 'strong', children: [t('bold')] }, t(' '), { type: 'emphasis', children: [{ type: 'delete', children: [t('both')] }] }, t(' '), { type: 'inlineCode', value: 'x()' }),
        { type: 'blockquote', children: [p(t('quoted'))] },
        { type: 'code', lang: 'ts', value: 'const a = 1' },
        { type: 'code', lang: 'bad lang!', value: 'x' },
        { type: 'thematicBreak' },
      ),
      '',
    )!
    expect(doc.content?.[0]).toEqual({ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Deep heading' }] })
    const marks = walk(doc)
      .filter((n) => n.marks)
      .map((n) => [n.text, n.marks!.map((m) => m.type).join('+')])
    expect(marks).toEqual([
      ['bold', 'bold'],
      ['both', 'italic+strike'],
      ['x()', 'code'],
    ])
    expect(doc.content?.map((b) => b.type)).toEqual(['heading', 'paragraph', 'blockquote', 'codeBlock', 'codeBlock', 'horizontalRule'])
    expect(doc.content?.[3].attrs).toEqual({ language: 'ts' })
    expect(doc.content?.[4].attrs).toBeUndefined()
  })

  it('keeps only http, https and mailto links; other links become plain text', () => {
    const doc = mdastToDoc(
      root(
        p(
          { type: 'link', url: 'https://example.test/a', children: [t('ok')] },
          t(' '),
          { type: 'link', url: 'javascript:alert(1)', children: [t('evil')] },
          t(' '),
          { type: 'link', url: 'data:text/html,<b>x</b>', children: [t('data')] },
          t(' '),
          { type: 'link', url: 'mailto:dev@example.test', children: [] },
        ),
      ),
      '',
    )
    expect(hrefs(doc)).toEqual(['https://example.test/a', 'mailto:dev@example.test'])
    expect(textOf(doc)).toContain('evil')
    expect(textOf(doc)).not.toContain('javascript')
  })

  it('never loads images: they become a labelled link, or text when the address is not safe', () => {
    const doc = mdastToDoc(root(p({ type: 'image', url: 'https://img.example.test/x.png', alt: 'concept art' }, { type: 'image', url: 'javascript:x', alt: '' })), '')
    expect(textOf(doc)).toBe('🖼 concept art (image on GitHub)🖼 image (image on GitHub)')
    expect(hrefs(doc)).toEqual(['https://img.example.test/x.png'])
    expect(walk(doc!).some((n) => n.type === 'image')).toBe(false)
  })

  it('turns raw HTML into literal text, never markup', () => {
    const doc = mdastToDoc(root({ type: 'html', value: '<script>alert(1)</script>' }, p(t('a '), { type: 'html', value: '<img src=x onerror=alert(1)>' })), '')!
    expect(textOf(doc)).toBe('<script>alert(1)</script>a <img src=x onerror=alert(1)>')
    expect(walk(doc).every((n) => ['doc', 'paragraph', 'text'].includes(n.type))).toBe(true)
  })

  it('maps lists, task lists (☐/☑) and tables (code blocks)', () => {
    const doc = mdastToDoc(
      root(
        { type: 'list', ordered: true, start: 3, children: [{ type: 'listItem', children: [p(t('three'))] }, { type: 'listItem', children: [] }] },
        { type: 'list', ordered: false, children: [{ type: 'listItem', checked: true, children: [p(t('done'))] }, { type: 'listItem', checked: false, children: [p(t('todo'))] }] },
        {
          type: 'table',
          children: [
            { type: 'tableRow', children: [{ type: 'tableCell', children: [t('a')] }, { type: 'tableCell', children: [t('b')] }] },
            { type: 'tableRow', children: [{ type: 'tableCell', children: [t('1')] }, { type: 'tableCell', children: [t('2')] }] },
          ],
        },
      ),
      '',
    )!
    expect(doc.content?.[0]).toMatchObject({ type: 'orderedList', attrs: { start: 3 } })
    expect(textOf(doc.content?.[1] ?? null)).toBe('☑ done☐ todo')
    expect(doc.content?.[2]).toEqual({ type: 'codeBlock', content: [{ type: 'text', text: 'a | b\n1 | 2' }] })
  })

  it('drops control and bidi characters and half emoji; flattens very deep nesting; empty gives null', () => {
    const dirty = `ok${ch(0)}${ch(0x202e)}live${ch(7)}${ch(0xd83d)}`
    expect(textOf(mdastToDoc(root(p(t(dirty))), ''))).toBe('oklive')
    let deep: MdNode = p(t('bottom'))
    for (let i = 0; i < 60; i++) deep = { type: 'blockquote', children: [deep] }
    const doc = mdastToDoc(root(deep), '')
    expect(() => validateNoteBody(doc)).not.toThrow()
    expect(textOf(doc)).toBe('bottom')
    expect(mdastToDoc(root(p(t(''))), '')).toBeNull()
    expect(mdastToDoc(root({ type: 'definition', url: 'https://x.test' }), '')).toBeNull()
  })

  it('falls back to plain paragraphs past a size limit, and if the parser throws', () => {
    const many = root(...Array.from({ length: 6000 }, (_, i) => p(t(`para ${i}`))))
    const doc = mdastToDoc(many, 'raw text\nsecond line')
    expect(() => validateNoteBody(doc)).not.toThrow()
    const broken = markdownToDocWith(() => {
      throw new Error('parser crashed')
    }, 'line one\nline two')
    expect(textOf(broken)).toBe('line oneline two')
    expect(markdownToDocWith(() => root(), '   ')).toBeNull()
  })
})

/** A seeded random generator, so a failing case can be replayed. */
function rng(seed: number) {
  let s = seed >>> 0
  const next = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(a: readonly T[]): T => a[Math.floor(next() * a.length)] }
}

const HOSTILE = [
  '<script>alert(1)</script>',
  'javascript:alert(1)',
  'JaVaScRiPt:void(0)',
  ' https://ok.example.test',
  'https://ok.example.test/x',
  'mailto:a@example.test',
  'data:text/html;base64,PHNjcmlwdD4=',
  'vbscript:x',
  'file:///etc/passwd',
  '//evil.example.test',
  `https://a.test/${ch(0)}`,
  `x${ch(0x202e)}y`,
  `${ch(0xd800)}`,
  '<img src=x onerror=alert(1)>',
  '"><svg onload=alert(1)>',
  '',
  'x'.repeat(30_000),
]

function randomInline(r: ReturnType<typeof rng>, depth: number): MdNode {
  const kind = r.pick(['text', 'html', 'strong', 'emphasis', 'delete', 'inlineCode', 'break', 'link', 'image', 'linkReference', 'footnoteReference', 'weird'])
  const kids = () => (depth > 4 ? [] : Array.from({ length: r.int(3) }, () => randomInline(r, depth + 1)))
  switch (kind) {
    case 'text':
    case 'html':
    case 'inlineCode':
      return { type: kind, value: r.pick(HOSTILE) }
    case 'link':
      return { type: 'link', url: r.pick(HOSTILE), children: kids() }
    case 'image':
      return { type: 'image', url: r.pick(HOSTILE), alt: r.pick(HOSTILE) }
    case 'break':
      return { type: 'break' }
    default:
      return { type: kind, children: kids(), value: r.pick(HOSTILE) }
  }
}

function randomBlock(r: ReturnType<typeof rng>, depth: number): MdNode {
  const kind = r.pick(['paragraph', 'heading', 'blockquote', 'list', 'code', 'html', 'table', 'thematicBreak', 'definition', 'footnoteDefinition', 'mystery'])
  const inl = () => Array.from({ length: r.int(4) }, () => randomInline(r, 0))
  const sub = () => (depth > 30 ? [] : Array.from({ length: 1 + r.int(2) }, () => randomBlock(r, depth + 1)))
  switch (kind) {
    case 'paragraph':
      return { type: 'paragraph', children: inl() }
    case 'heading':
      return { type: 'heading', depth: r.int(9) - 1, children: inl() }
    case 'blockquote':
      return { type: 'blockquote', children: sub() }
    case 'list':
      return {
        type: 'list',
        ordered: r.next() < 0.5,
        start: r.pick([null, -5, 0, 1, 7, 2e9]),
        children: Array.from({ length: r.int(4) }, () => ({ type: 'listItem', checked: r.pick([null, true, false]), children: sub() })),
      }
    case 'code':
      return { type: 'code', lang: r.pick([null, 'ts', 'x y', '<b>', 'a'.repeat(50)]), value: r.pick(HOSTILE) }
    case 'html':
      return { type: 'html', value: r.pick(HOSTILE) }
    case 'table':
      return { type: 'table', children: Array.from({ length: r.int(4) }, () => ({ type: 'tableRow', children: Array.from({ length: r.int(4) }, () => ({ type: 'tableCell', children: inl() })) })) }
    default:
      return { type: kind, children: inl(), value: r.pick(HOSTILE), url: r.pick(HOSTILE) }
  }
}

describe('markdown fuzz (600 random hostile trees)', () => {
  it('always passes validateNoteBody, keeps only safe links, and never emits an image or HTML node', () => {
    const r = rng(20261126)
    for (let i = 0; i < 600; i++) {
      const tree = root(...Array.from({ length: 1 + r.int(6) }, () => randomBlock(r, 0)))
      const doc = mdastToDoc(tree, r.pick(HOSTILE))
      if (doc === null) continue
      expect(() => validateNoteBody(doc), `case ${i}`).not.toThrow()
      for (const h of hrefs(doc)) expect(isSafeHref(h), `case ${i}: ${h}`).toBe(true)
      expect(walk(doc).some((n) => ['image', 'html'].includes(n.type)), `case ${i}`).toBe(false)
    }
  })
})
