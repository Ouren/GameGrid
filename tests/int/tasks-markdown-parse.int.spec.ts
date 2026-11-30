/**
 * Safe Markdown through the REAL parser (docs/contracts/tasks-t2.md §6): GitHub Markdown strings,
 * known cases plus a 600-case hostile string fuzz. The output must always pass validateNoteBody,
 * keep only safe links, never hold an image or HTML node, and show raw HTML only as literal text.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { isSafeHref, validateNoteBody } from '@/model/noteBody'
import type { NoteNode } from '@/model/noteBody'
import { PARSE_TIMEOUT_MS, bodyToDocSafe, closeMarkdownWorker, markdownStats } from '@/tasks/markdownBody'
import { bodyToDoc } from '@/tasks/remoteText'

import { useMarkdownWorker } from '../helpers/markdownWorker'
import { markdownToDocWith, type MdNode } from '@/tasks/markdown'
import { perfBudget } from '../helpers/perfBudget'

function walk(n: NoteNode, out: NoteNode[] = []): NoteNode[] {
  out.push(n)
  for (const c of n.content ?? []) walk(c, out)
  return out
}
const textOf = (n: NoteNode | null) => (n ? walk(n).map((x) => x.text ?? '').join('') : '')
const hrefs = (n: NoteNode | null) => (n ? walk(n).flatMap((x) => (x.marks ?? []).filter((m) => m.type === 'link').map((m) => String(m.attrs?.href))) : [])
const types = (n: NoteNode | null) => new Set(n ? walk(n).map((x) => x.type) : [])
const ch = (...c: number[]) => String.fromCharCode(...c)

// Every parse goes through the real worker, as in the app.
let stopWorker: () => Promise<void>
beforeAll(async () => {
  stopWorker = await useMarkdownWorker()
  await bodyToDocSafe('warm *up*') // the first parse also starts the worker
}, 60_000)
afterAll(async () => {
  await stopWorker?.()
})

describe('GitHub Markdown through the real parser', () => {
  it('maps the common GitHub shapes', async () => {
    const doc = (await bodyToDocSafe(['# Title', '', 'Some **bold** and ~~gone~~ and `code`.', '', '- [x] done', '- [ ] todo', '', '| a | b |', '|---|---|', '| 1 | 2 |', '', '> quoted', '', '```ts', 'const a = 1', '```'].join('\n')))!
    expect(() => validateNoteBody(doc)).not.toThrow()
    expect([...types(doc)]).toEqual(expect.arrayContaining(['heading', 'paragraph', 'bulletList', 'codeBlock', 'blockquote']))
    expect(textOf(doc)).toContain('☑ done')
    expect(textOf(doc)).toContain('a | b')
  })

  it('turns raw HTML and scripts into literal text, and drops unsafe links', async () => {
    const doc = (await bodyToDocSafe('<script>alert(1)</script>\n\nhi <b onclick="x">there</b> [click](javascript:alert(1)) [ok](https://example.test/x) <https://auto.example.test>'))!
    expect(textOf(doc)).toContain('<script>alert(1)</script>')
    expect(textOf(doc)).toContain('<b onclick="x">')
    expect(hrefs(doc)).toEqual(['https://example.test/x', 'https://auto.example.test'])
    expect(types(doc).has('html')).toBe(false)
  })

  it('never loads images, and survives very deep nesting and a huge body', async () => {
    const img = await bodyToDocSafe('![concept](https://img.example.test/a.png)')
    expect(textOf(img)).toBe('🖼 concept (image on GitHub)')
    expect(types(img).has('image')).toBe(false)
    for (const s of ['>'.repeat(500) + ' deep', '- '.repeat(300) + 'x', 'word '.repeat(40_000)]) {
      const doc = await bodyToDocSafe(s)
      expect(() => validateNoteBody(doc)).not.toThrow()
    }
    expect(await bodyToDocSafe('   \n  ')).toBeNull()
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
  it('always gives a valid, safe document or nothing', async () => {
    const r = rng(42)
    for (let i = 0; i < 600; i++) {
      const s = Array.from({ length: 1 + r.int(40) }, () => r.pick(PIECES)).join('')
      const doc = await bodyToDocSafe(s)
      if (doc === null) continue
      expect(() => validateNoteBody(doc), `case ${i}: ${JSON.stringify(s).slice(0, 200)}`).not.toThrow()
      for (const h of hrefs(doc)) expect(isSafeHref(h), `case ${i}: ${h}`).toBe(true)
      expect(types(doc).has('image') || types(doc).has('html'), `case ${i}`).toBe(false)
    }
  })
})

// ---- lead S2 review: blockers 7 and 8, finding 9, nit 10 -------------------------------------------

/** Runs fn, and fails when it takes longer than `budget` ms (wall clock). */
async function within<T>(budget: number, label: string, fn: () => Promise<T>): Promise<T> {
  const started = performance.now()
  const out = await fn()
  const ms = performance.now() - started
  // The target holds in a perf run (GG_PERF=1); a loaded shared CI runner gets perfBudget's headroom.
  expect(ms, `${label}: ${ms.toFixed(0)} ms`).toBeLessThan(perfBudget(budget))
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
      it(`${levels} levels of "${name}" give a valid document in under 300 ms`, async () => {
        valid(await within(300, `${levels} x ${name}`, () => bodyToDocSafe(unit.repeat(levels) + ' x')))
      })
    }
  }
})

describe('64 KB floods stay under 300 ms (blocker 8, finding 9)', () => {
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
    it(`${name}`, async () => {
      valid(await within(300, name, () => bodyToDocSafe(text)))
    })
  }

  it('the costliest text that still gets formatting stays under 300 ms', async () => {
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
    for (const [name, text] of Object.entries(shapes)) valid(await within(300, name, () => bodyToDocSafe(text)))
  })
})

describe('the mapping never throws (blocker 7)', () => {
  it('a tree 20,000 levels deep, of blocks and of marks, maps without a stack overflow', async () => {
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

  it('a parser or mapping failure of any kind gives the plain text', async () => {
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
  it('never leaves half an emoji at the 20,000-unit boundary', async () => {
    const doc = (await bodyToDocSafe('```\n' + 'a'.repeat(19999) + '😀' + 'b'.repeat(100) + '\n```'))!
    for (const n of walk(doc)) {
      if (typeof n.text !== 'string') continue
      expect(/[\uD800-\uDBFF]$/.test(n.text), 'ends in a high surrogate').toBe(false)
      expect(/^[\uDC00-\uDFFF]/.test(n.text), 'starts with a low surrogate').toBe(false)
    }
    expect(textOf(doc)).toContain('😀')
  })
})

describe('fuzz with long runs of one piece (finding 9)', () => {
  it('always gives a valid, safe document, fast', async () => {
    const r = rng(7)
    for (let i = 0; i < 60; i++) {
      const parts = Array.from({ length: 1 + r.int(12) }, () => r.pick(PIECES).repeat(r.int(4) === 0 ? 500 + r.int(6000) : 1 + r.int(4)))
      const s = parts.join('').slice(0, 65536)
      const doc = await within(300, `case ${i}`, () => bodyToDocSafe(s))
      if (doc === null) continue
      expect(() => validateNoteBody(doc), `case ${i}`).not.toThrow()
      for (const h of hrefs(doc)) expect(isSafeHref(h), `case ${i}: ${h}`).toBe(true)
    }
  })
})

describe('every punctuation flood stays under 300 ms (finding 9)', () => {
  // The parser's cost grows fastest on runs of one punctuation character ("]" alone took 67 s at
  // 64 KB before the guard): every ASCII punctuation character, in four shapes, at 16 KB (under the
  // guard's weight limit, so its other limits decide) and at 64 KB.
  const punct = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~'
  for (const c of punct) {
    it(`"${c}"`, async () => {
      for (const size of [16 * 1024, 64 * 1024])
        for (const unit of [c, c + 'a', c + ' ', c + 'x\n']) valid(await within(300, `${JSON.stringify(unit)} ${size}`, () => bodyToDocSafe(fill64(unit).slice(0, size))))
    })
  }
})

// ---- lead S2 review round 3: the guard bypasses, the worker and its time limit ---------------------

const R = (s: string, n: number) => s.repeat(n)

describe('the round-3 probes give the plain fallback in under 300 ms', () => {
  // Ordinary enough to be parsed (fast, and formatted): a > followed by - or 1. with no space opens
  // one container only, and a thousand short lines are a normal body.
  const TAME = new Set(['lone CR + quote-dash', 'lone CR + quote-list', 'CRLF lines', 'CR lines'])
  const D1 = '```\n~~~\n```\n' // a fence the check would follow but the parser does not
  const D2 = '```a`\n' // not a fence opener at all (a backtick in the info string)
  const D3 = '````\n```\n````\n'
  const probes: Record<string, string> = {
    'fence desync + emphasis flood': D1 + R('*_', 15000) + 'x' + R('_*', 15000),
    'false opener + quote flood': D2 + R('>', 60000),
    'lone CR + quotes': 'x\r' + R('>', 20400),
    'lone CR + quote-dash': 'x\r' + R('>-', 10200),
    'lone CR + quote-list': 'x\r' + R('>1.', 6800),
    'lone CR + quotes + emphasis': 'x\r' + R('>', 19000) + R('*a', 240),
    'lone CR + quote lines': 'x' + R('\r' + R('>', 100), 200),
    'lone CR + deep list': 'x' + Array.from({ length: 190 }, (_, i) => '\r' + ' '.repeat(i) + '-').join(''),
    'lone CR + blank quotes': 'x\r' + R('>\r', 10000),
    'CRLF lines': R('a\r\n', 1400),
    'CR lines': R('a\r', 10000),
    'CR short paragraphs': R('*a*\r\r', 4000),
    'pre block + fence + quotes': '<pre>\n```\n</pre>\n\n' + R('>', 8000),
    'comment + fence + brackets': '<!--\n```\n-->\n\n' + R('[a', 4000),
    'fence closer with info': '```\n``` x\n```\n' + R('>', 8000),
    'tilde fence lengths': '~~~~\n~~~\n~~~~\n' + R('[a', 4000),
    'quoted fence': '> ```\n> a\n```\n' + R('>', 8000),
  }
  for (const [pre, p] of Object.entries({ D1, D2, D3 }))
    for (const [name, e] of Object.entries({ quote: R('>', 60000), emph: R('*a', 30000), brackets: R('[', 60000), linkish: R('[a](', 15000), lists: R('- ', 30000), emphNest: R('*_', 15000) + 'x' + R('_*', 15000), strike: R('~a', 30000) })) {
      probes[`${pre} + ${name}`] = (p + e).slice(0, 65000)
    }
  for (const [name, text] of Object.entries(probes)) {
    it(name, async () => {
      const doc = await within(300, name, () => bodyToDocSafe(text))
      valid(doc)
      // The floods the check must stop never reach the parser: they are the plain text.
      if (!TAME.has(name)) expect(doc).toEqual(bodyToDoc(text))
    })
  }
})

describe('the parse runs in a worker with a hard time limit (round 3, part A)', () => {
  it('terminates a parse past the limit, gives the plain text, and the next parse works', async () => {
    // Tame (the pre-check lets it through), so it reaches the worker; any real parse takes over 1 ms.
    const text = Array.from({ length: 400 }, (_, i) => `- item ${i} and more words`).join('\n')
    const before = { ...markdownStats }
    // A limit the parse cannot meet: the worker is terminated and the plain fallback is used.
    const started = performance.now()
    const slow = await bodyToDocSafe(text, 1)
    expect(performance.now() - started).toBeLessThan(perfBudget(PARSE_TIMEOUT_MS))
    expect(slow).toEqual(bodyToDoc(text))
    expect(markdownStats.timeouts).toBe(before.timeouts + 1)
    // The next parse (of another body: this one is now remembered as too slow) uses the fresh
    // worker that started at once, warmed up before it said it was ready, and formats as usual. Its
    // limit is generous: this checks the new worker works, whatever the machine's speed (the timing
    // tests above check speed). A second start would mean this parse failed too.
    const next = await bodyToDocSafe(text + '\n- one more', 60_000)
    expect(markdownStats.workerStarts).toBe(before.workerStarts + 1)
    expect(markdownStats.warmStarts).toBe(before.warmStarts + 1)
    expect(markdownStats.timeouts).toBe(before.timeouts + 1)
    expect(types(next).has('bulletList')).toBe(true)
    expect(JSON.stringify(next)).toContain('item 399')
  }, 30_000)

  it('parses one at a time: many parses at once all finish, none past its own limit', async () => {
    const texts = Array.from({ length: 20 }, (_, i) => `# Heading ${i}\n\nSome **bold** ${i}.`)
    const docs = await Promise.all(texts.map((s) => bodyToDocSafe(s)))
    for (const [i, d] of docs.entries()) expect(JSON.stringify(d)).toContain(`Heading ${i}`)
    expect(docs.every((d) => types(d).has('heading'))).toBe(true)
  })

  it('without a worker it never parses on the calling thread: plain text', async () => {
    const dir = process.env.GG_WORKER_DIR
    await closeMarkdownWorker()
    delete process.env.GG_WORKER_DIR
    try {
      const s = 'Some **bold** text'
      expect(await bodyToDocSafe(s)).toEqual(bodyToDoc(s))
    } finally {
      process.env.GG_WORKER_DIR = dir
    }
    expect(types(await bodyToDocSafe('Some **bold** text')).has('paragraph')).toBe(true)
  })
})
