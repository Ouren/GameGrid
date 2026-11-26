/**
 * Safe Markdown through the REAL parser (docs/contracts/tasks-t2.md §6): GitHub Markdown strings,
 * known cases plus a 600-case hostile string fuzz. The output must always pass validateNoteBody,
 * keep only safe links, never hold an image or HTML node, and show raw HTML only as literal text.
 */
import { describe, expect, it } from 'vitest'

import { isSafeHref, validateNoteBody } from '@/model/noteBody'
import type { NoteNode } from '@/model/noteBody'
import { bodyToDocSafe } from '@/tasks/markdownBody'
import { markdownToDocWith, type MdNode } from '@/tasks/markdown'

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

// ---- lead S2 review: blockers 7 and 8, finding 9, nit 10 -------------------------------------------

/** Runs fn, and fails when it takes longer than `budget` ms (wall clock). */
function within<T>(budget: number, label: string, fn: () => T): T {
  const started = performance.now()
  const out = fn()
  const ms = performance.now() - started
  expect(ms, `${label}: ${ms.toFixed(0)} ms`).toBeLessThan(budget)
  return out
}
const valid = (doc: NoteNode | null) => {
  expect(doc).not.toBeNull()
  expect(() => validateNoteBody(doc)).not.toThrow()
}
const fill64 = (unit: string) => unit.repeat(Math.ceil(65536 / unit.length)).slice(0, 65536)

describe('deep nesting never crashes and never blocks (blockers 7 and 8)', () => {
  for (const [name, unit] of [
    ['>', '>'],
    ['- ', '- '],
    ['1. ', '1. '],
  ] as const) {
    for (const levels of [2000, 4000, 8000]) {
      it(`${levels} levels of "${name}" give a valid document in under 200 ms`, () => {
        valid(within(200, `${levels} x ${name}`, () => bodyToDocSafe(unit.repeat(levels) + ' x')))
      })
    }
  }
})

describe('64 KB floods stay under 200 ms (blocker 8, finding 9)', () => {
  const floods: Record<string, string> = {
    'star-underscore': '*_'.repeat(16000) + 'x' + '_*'.repeat(16000),
    'tilde-star': fill64('~~**'),
    'open brackets': fill64('['),
    'link openers': fill64('[a]('),
    'image openers': fill64('![a'),
    'mixed emphasis': fill64('**a*b_c__'),
    'intraword underscores': fill64('a_b '),
    'dash list': fill64('- '),
    'nested dash lines': fill64('- - x\n'),
    'flat list lines': fill64('- x\n'),
    'quote lines': fill64('>>>>>>>>> x\n'),
    'indented list': Array.from({ length: 4000 }, (_, i) => ' '.repeat(2 * (i % 40)) + '- x').join('\n').slice(0, 65536),
    'html openers': fill64('<a><b>'),
    backticks: fill64('`a` ``b'),
    'table rows': '| a | b |\n|---|---|\n' + fill64('| x | y |\n'),
    'plain words': fill64('word '),
    'plain lines': fill64('an ordinary line of text\n'),
    'fenced log': '```\n' + fill64('log *line* [x] <y> `z` |\n').slice(0, 65000) + '\n```',
  }
  for (const [name, text] of Object.entries(floods)) {
    it(`${name}`, () => {
      valid(within(200, name, () => bodyToDocSafe(text)))
    })
  }

  it('the costliest text that still gets formatting stays under 200 ms', () => {
    // At the guard's limits (markdownGuard.ts), padded to 64 KB with a fenced block.
    const pad = '\n```\n' + 'log line *a* [b]\n'.repeat(3000)
    const atLimit = (lines: string[]) => (lines.join('\n').slice(0, 19 * 1024) + pad).slice(0, 65530) + '\n```'
    const shapes = {
      lists: atLimit(Array.from({ length: 2000 }, (_, i) => (i < 110 ? '- - - x' : i < 590 ? '- item ' + 'w '.repeat(4) : 'words '.repeat(6)))),
      quotes: atLimit(Array.from({ length: 2000 }, (_, i) => (i < 590 ? '> quoted words' : 'words '.repeat(6)))),
      emphasis: atLimit(Array.from({ length: 40 }, (_, i) => (i % 2 ? '' : '*_'.repeat(120) + 'x' + '_*'.repeat(120)))),
      links: atLimit(Array.from({ length: 40 }, (_, i) => (i % 2 ? '' : '[a](https://x.example.test) '.repeat(60)))),
      table: atLimit(['| a | b | c |', '|---|---|---|', ...Array.from({ length: 590 }, () => '| *x* | y | z |')]),
    }
    for (const [name, text] of Object.entries(shapes)) valid(within(200, name, () => bodyToDocSafe(text)))
  })
})

describe('the mapping never throws (blocker 7)', () => {
  it('a tree 20,000 levels deep, of blocks and of marks, maps without a stack overflow', () => {
    let block: MdNode = { type: 'paragraph', children: [{ type: 'text', value: 'deep' }] }
    for (let i = 0; i < 20000; i++) block = { type: 'blockquote', children: [block] }
    let mark: MdNode = { type: 'text', value: 'marked' }
    for (let i = 0; i < 20000; i++) mark = { type: i % 2 ? 'strong' : 'emphasis', children: [mark] }
    const tree: MdNode = { type: 'root', children: [block, { type: 'paragraph', children: [mark] }] }
    const doc = markdownToDocWith(() => tree, 'deep\n\nmarked')
    valid(doc)
    expect(textOf(doc)).toContain('deep')
    expect(textOf(doc)).toContain('marked')
  })

  it('a parser or mapping failure of any kind gives the plain text', () => {
    const doc = markdownToDocWith(() => {
      throw new RangeError('Maximum call stack size exceeded')
    }, 'line one\nline two')
    expect(textOf(doc)).toBe('line oneline two')
    const broken = markdownToDocWith(
      () => ({
        type: 'root',
        children: [
          {
            type: 'paragraph',
            get children(): MdNode[] {
              throw new TypeError('bad tree')
            },
          },
        ],
      }),
      'still shown',
    )
    expect(textOf(broken)).toBe('still shown')
  })
})

describe('text is split on whole characters (nit 10)', () => {
  it('never leaves half an emoji at the 20,000-unit boundary', () => {
    const doc = bodyToDocSafe('```\n' + 'a'.repeat(19999) + '😀' + 'b'.repeat(100) + '\n```')!
    for (const n of walk(doc)) {
      if (typeof n.text !== 'string') continue
      expect(/[\uD800-\uDBFF]$/.test(n.text), 'ends in a high surrogate').toBe(false)
      expect(/^[\uDC00-\uDFFF]/.test(n.text), 'starts with a low surrogate').toBe(false)
    }
    expect(textOf(doc)).toContain('😀')
  })
})

describe('fuzz with long runs of one piece (finding 9)', () => {
  it('always gives a valid, safe document, fast', () => {
    const r = rng(7)
    for (let i = 0; i < 60; i++) {
      const parts = Array.from({ length: 1 + r.int(12) }, () => r.pick(PIECES).repeat(r.int(4) === 0 ? 500 + r.int(6000) : 1 + r.int(4)))
      const s = parts.join('').slice(0, 65536)
      const doc = within(250, `case ${i}`, () => bodyToDocSafe(s))
      if (doc === null) continue
      expect(() => validateNoteBody(doc), `case ${i}`).not.toThrow()
      for (const h of hrefs(doc)) expect(isSafeHref(h), `case ${i}: ${h}`).toBe(true)
    }
  })
})

describe('every punctuation flood stays under 200 ms (finding 9)', () => {
  // The parser's cost grows fastest on runs of one punctuation character ("]" alone took 67 s at
  // 64 KB before the guard): every ASCII punctuation character, in four shapes, at 16 KB (under the
  // guard's weight limit, so its other limits decide) and at 64 KB.
  const punct = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'
  for (const c of punct) {
    it(`"${c}"`, () => {
      for (const size of [16 * 1024, 64 * 1024])
        for (const unit of [c, c + 'a', c + ' ', c + 'x\n']) valid(within(200, `${JSON.stringify(unit)} ${size}`, () => bodyToDocSafe(fill64(unit).slice(0, size))))
    })
  }
})
