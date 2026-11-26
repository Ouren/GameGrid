/**
 * Safe Markdown through the REAL parser (docs/contracts/tasks-t2.md §6): GitHub Markdown strings,
 * known cases plus a 600-case hostile string fuzz. The output must always pass validateNoteBody,
 * keep only safe links, never hold an image or HTML node, and show raw HTML only as literal text.
 */
import { describe, expect, it } from 'vitest'

import { isSafeHref, validateNoteBody } from '@/model/noteBody'
import type { NoteNode } from '@/model/noteBody'
import { bodyToDocSafe } from '@/tasks/markdownBody'

function walk(n: NoteNode, out: NoteNode[] = []): NoteNode[] {
  out.push(n)
  for (const c of n.content ?? []) walk(c, out)
  return out
}
const textOf = (n: NoteNode | null) => (n ? walk(n).map((x) => x.text ?? '').join('') : '')
const hrefs = (n: NoteNode | null) => (n ? walk(n).flatMap((x) => (x.marks ?? []).filter((m) => m.type === 'link').map((m) => String(m.attrs?.href))) : [])
const types = (n: NoteNode | null) => new Set(n ? walk(n).map((x) => x.type) : [])
const ch = (...c: number[]) => String.fromCharCode(...c)

describe('GitHub Markdown through the real parser', () => {
  it('maps the common GitHub shapes', () => {
    const doc = bodyToDocSafe(['# Title', '', 'Some **bold** and ~~gone~~ and `code`.', '', '- [x] done', '- [ ] todo', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '> quoted', '', '```ts', 'const a = 1', '```'].join('\n'))!
    expect(() => validateNoteBody(doc)).not.toThrow()
    expect([...types(doc)]).toEqual(expect.arrayContaining(['heading', 'paragraph', 'bulletList', 'codeBlock', 'blockquote']))
    expect(textOf(doc)).toContain('☑ done')
    expect(textOf(doc)).toContain('a | b')
  })

  it('turns raw HTML and scripts into literal text, and drops unsafe links', () => {
    const doc = bodyToDocSafe('<script>alert(1)</script>\n\nhi <b onclick="x">there</b> [click](javascript:alert(1)) [ok](https://example.test/x) <https://auto.example.test>')!
    expect(textOf(doc)).toContain('<script>alert(1)</script>')
    expect(textOf(doc)).toContain('<b onclick="x">')
    expect(hrefs(doc)).toEqual(['https://example.test/x', 'https://auto.example.test'])
    expect(types(doc).has('html')).toBe(false)
  })

  it('never loads images, and survives very deep nesting and a huge body', () => {
    const img = bodyToDocSafe('![concept](https://img.example.test/a.png)')
    expect(textOf(img)).toBe('🖼 concept (image on GitHub)')
    expect(types(img).has('image')).toBe(false)
    expect(() => validateNoteBody(bodyToDocSafe('>'.repeat(500) + ' deep'))).not.toThrow()
    expect(() => validateNoteBody(bodyToDocSafe('- '.repeat(300) + 'x'))).not.toThrow()
    expect(() => validateNoteBody(bodyToDocSafe('word '.repeat(40_000)))).not.toThrow()
    expect(bodyToDocSafe('   \n  ')).toBeNull()
  })
})

function rng(seed: number) {
  let s = seed >>> 0
  const next = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
  return { int: (n: number) => Math.floor(next() * n), pick: <T>(a: readonly T[]): T => a[Math.floor(next() * a.length)] }
}

const PIECES = [
  '# ',
  '###### ',
  '> ',
  '- ',
  '1. ',
  '- [ ] ',
  '**',
  '_',
  '~~',
  '`',
  '```\n',
  '\n',
  '\n\n',
  '|a|b|\n|-|-|\n|1|2|\n',
  '[x](javascript:alert(1))',
  '[y](https://ok.example.test)',
  '![z](https://img.example.test/z.png)',
  '<script>x</script>',
  '<img src=x onerror=1>',
  '<!-- c -->',
  '[ref]: https://ref.example.test\n',
  '[ref]',
  '&lt;b&gt;',
  ch(0),
  ch(0x202e),
  ch(0x200f),
  ch(0xd800),
  '🐉',
  'plain words ',
  'https://bare.example.test ',
  '\\',
  '*',
  '[',
  ']',
  '(',
  ')',
]

describe('real-parser fuzz (600 hostile strings)', () => {
  it('always gives a valid, safe document or nothing', () => {
    const r = rng(42)
    for (let i = 0; i < 600; i++) {
      const s = Array.from({ length: 1 + r.int(40) }, () => r.pick(PIECES)).join('')
      const doc = bodyToDocSafe(s)
      if (doc === null) continue
      expect(() => validateNoteBody(doc), `case ${i}: ${JSON.stringify(s).slice(0, 200)}`).not.toThrow()
      for (const h of hrefs(doc)) expect(isSafeHref(h), `case ${i}: ${h}`).toBe(true)
      expect(types(doc).has('image') || types(doc).has('html'), `case ${i}`).toBe(false)
    }
  })
})
