/**
 * T1 gate, fuzz part (docs/contracts/tasks-t1.md): hostile task descriptions. A description is a rich-text document
 * checked by `validateNoteBody` (src/model/noteBody.ts), which only accepts or refuses; it never repairs. So for every
 * input it must either throw NoteBodyError, or accept a document that passes the INDEPENDENT safety check below (written
 * from the contract's words, not from the validator's tables). Seeded: case i uses BASE_SEED + i; FUZZ_SEED explores.
 */
import { describe, expect, it } from 'vitest'

import { NOTE_LIMITS, NoteBodyError, validateNoteBody } from '@/model/noteBody'

const BASE_SEED = Number(process.env.FUZZ_SEED ?? 20261125)
const CASES = 1500
const TIME_LIMIT_MS = 500

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type Rng = () => number
const int = (r: Rng, n: number) => Math.floor(r() * n)
const pick = <T>(r: Rng, xs: readonly T[]): T => xs[int(r, xs.length)]!

// ------------------------------------------------------------------ the independent safety check

const SAFE_NODES = new Set(['doc', 'paragraph', 'text', 'heading', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'codeBlock', 'hardBreak', 'horizontalRule'])
const SAFE_MARKS = new Set(['bold', 'italic', 'strike', 'code', 'link'])
/** Every attribute that may exist anywhere, with the values that are harmless to hand to an editor that builds DOM from it. */
const SAFE_ATTRS: Record<string, (v: unknown) => boolean> = {
  level: (v) => v === 1 || v === 2 || v === 3,
  start: (v) => v === undefined || (Number.isInteger(v) && (v as number) >= 1),
  language: (v) => v === null || (typeof v === 'string' && /^[\w+#.-]{0,40}$/.test(v)),
  href: (v) => typeof v === 'string' && !/[\s\u0000-\u001f\u007f]/.test(v) && ['http:', 'https:', 'mailto:'].includes(new URL(v).protocol),
  target: (v) => v === null || v === '_blank',
  rel: (v) => v === null || v === 'noopener noreferrer',
  class: (v) => v === null,
  title: (v) => v === null,
}

/** Throws a plain Error naming the first thing an editor must never be given. */
function assertHarmless(doc: unknown): void {
  const fail = (why: string) => {
    throw new Error(why)
  }
  const attrs = (a: unknown, where: string) => {
    if (a === undefined || a === null) return
    if (typeof a !== 'object' || Array.isArray(a)) fail(`${where}: attrs is not an object`)
    for (const [k, v] of Object.entries(a as object)) {
      if (!Object.hasOwn(SAFE_ATTRS, k) || !SAFE_ATTRS[k]!(v)) fail(`${where}: attribute ${JSON.stringify(k)} = ${JSON.stringify(v)?.slice(0, 80)}`)
    }
  }
  const walk = (n: unknown, depth: number) => {
    if (depth > 20) fail('deeper than 20 levels')
    const node = n as Record<string, unknown>
    if (!SAFE_NODES.has(node.type as string)) fail(`node type ${JSON.stringify(node.type)}`)
    for (const k of Object.keys(node)) if (!['type', 'content', 'attrs', 'marks', 'text'].includes(k)) fail(`node key ${JSON.stringify(k)}`)
    attrs(node.attrs, String(node.type))
    if (node.text !== undefined && typeof node.text !== 'string') fail('text is not a string')
    for (const m of (node.marks as Record<string, unknown>[] | undefined) ?? []) {
      if (!SAFE_MARKS.has(m.type as string)) fail(`mark ${JSON.stringify(m.type)}`)
      for (const k of Object.keys(m)) if (!['type', 'attrs'].includes(k)) fail(`mark key ${JSON.stringify(k)}`)
      attrs(m.attrs, `mark ${String(m.type)}`)
      if (m.type === 'link' && typeof (m.attrs as { href?: unknown } | undefined)?.href !== 'string') fail('a link without an href')
    }
    for (const child of (node.content as unknown[] | undefined) ?? []) walk(child, depth + 1)
  }
  if ((doc as { type?: unknown }).type !== 'doc') fail('not a doc')
  walk(doc, 1)
}

// ------------------------------------------------------------------ generators

const HOSTILE_TEXT = ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '"><svg/onload=1>', 'javascript:alert(1)', '{{constructor}}', '</p><iframe>', '\u0000', '\u202e', '😀', 'plain', 'é'.repeat(10)]

const BAD_HREFS = [
  'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'java\nscript:alert(1)', 'java\u0000script:alert(1)', '\u0001javascript:alert(1)',
  'javascript&colon;alert(1)', 'data:text/html,<script>1</script>', 'DATA:text/html;base64,PHNjcmlwdD4=', 'vbscript:msgbox(1)', 'file:///c:/windows/win.ini', 'file:\\\\server\\share',
  'blob:http://x/1', 'about:blank', 'chrome://settings', 'ms-word:ofe|u|http://x', 'smb://server/share', 'ftp://x/y', 'ws://x', '//evil.example', '/relative', 'relative/path', '#anchor', '?q=1',
  'http:', 'http://', 'https:/one-slash.example', 'http:evil.example', 'https:\\\\evil.example', 'mailto:', 'mailto://x', 'https://exa mple.com', 'https://example.com/\u0007', '', 'x'.repeat(5000), `https://example.com/${'a'.repeat(3000)}`,
]
const GOOD_HREFS = ['https://example.com/a?b=1#c', 'http://localhost:3000/x', 'mailto:someone@example.com', 'HTTPS://EXAMPLE.COM']

const text = (r: Rng, marks?: unknown[]) => ({ type: 'text', text: pick(r, HOSTILE_TEXT), ...(marks ? { marks } : {}) })
const link = (href: unknown, extra: Record<string, unknown> = {}) => ({ type: 'link', attrs: { href, ...extra } })
const paragraph = (r: Rng) => ({
  type: 'paragraph',
  content: Array.from({ length: 1 + int(r, 3) }, () => (r() < 0.2 ? { type: 'hardBreak' } : text(r, r() < 0.3 ? [r() < 0.5 ? { type: pick(r, ['bold', 'italic', 'strike', 'code']) } : link(pick(r, GOOD_HREFS))] : undefined))),
})
function block(r: Rng, depth: number): Record<string, unknown> {
  const k = depth > 3 ? 0 : int(r, 6)
  if (k === 1) return { type: 'heading', attrs: { level: 1 + int(r, 3) }, content: [text(r)] }
  if (k === 2) return { type: pick(r, ['bulletList', 'orderedList']), content: [{ type: 'listItem', content: [block(r, depth + 2)] }] }
  if (k === 3) return { type: 'blockquote', content: [block(r, depth + 1)] }
  if (k === 4) return { type: 'codeBlock', attrs: { language: pick(r, ['js', 'c++', null]) }, content: [{ type: 'text', text: pick(r, HOSTILE_TEXT) }] }
  if (k === 5) return { type: 'horizontalRule' }
  return paragraph(r)
}
const validDoc = (r: Rng) => ({ type: 'doc', content: Array.from({ length: 1 + int(r, 4) }, () => block(r, 2)) })

/** Every node object in a document, to pick one to damage. */
function nodes(doc: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return out // an earlier mutation may have broken the tree
  const n = doc as Record<string, unknown>
  out.push(n)
  if (Array.isArray(n.content)) for (const c of n.content) nodes(c, out)
  return out
}

const BAD_TYPES = ['script', 'html', 'rawHtml', 'iframe', 'image', 'img', 'video', 'embed', 'object', 'style', 'table', 'mention', 'taskList', 'constructor', '__proto__', 'toString', 'DOC', 'Paragraph', 'paragraph ', '']
const BAD_ATTRS = ['onclick', 'onerror', 'onload', 'style', 'class', 'id', 'src', 'srcdoc', 'href', 'data-x', 'xmlns', '__proto__', 'constructor', 'dangerouslySetInnerHTML', 'innerHTML']
const MUTATIONS = ['type', 'node-key', 'attr', 'attr-proto', 'mark-type', 'mark-key', 'bad-link', 'link-extra', 'wrong-value', 'insert-node', 'nested-doc', 'scalar'] as const

/** Sets a key even when it is "__proto__": the way JSON.parse of a request body would. */
const setOwn = (o: object, k: string, v: unknown) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true })

function mutate(r: Rng, doc: Record<string, unknown>, kind: (typeof MUTATIONS)[number]): unknown {
  const all = nodes(doc)
  const node = pick(r, all)
  const withText = all.filter((n) => n.type === 'text' && !all.some((p) => p.type === 'codeBlock' && Array.isArray(p.content) && p.content.includes(n)))
  const target = withText.length ? pick(r, withText) : null
  const evil = pick(r, ['alert(1)', 'javascript:alert(1)', 'position:fixed', '<script>', true, 1, null, { toString: 'x' }])
  switch (kind) {
    case 'type':
      node.type = pick(r, BAD_TYPES)
      return doc
    case 'node-key':
      setOwn(node, pick(r, BAD_ATTRS), evil)
      return doc
    case 'attr': {
      const a = (node.attrs ?? {}) as Record<string, unknown>
      setOwn(a, pick(r, BAD_ATTRS), evil)
      node.attrs = a
      return doc
    }
    case 'attr-proto':
      node.attrs = JSON.parse(`{${node.attrs ? JSON.stringify(node.attrs).slice(1, -1) + (Object.keys(node.attrs as object).length ? ',' : '') : ''}"__proto__":{"onerror":"alert(1)"}}`) as Record<string, unknown>
      return doc
    case 'mark-type':
      if (target) target.marks = [{ type: pick(r, BAD_TYPES.concat('underline', 'textStyle', 'highlight')) }]
      return doc
    case 'mark-key':
      if (target) target.marks = [{ type: 'bold', [pick(r, BAD_ATTRS)]: evil }]
      return doc
    case 'bad-link':
      if (target) target.marks = [link(pick(r, [...BAD_HREFS, undefined, null, 5, ['https://a.example'], { href: 'https://a.example' }]))]
      return doc
    case 'link-extra':
      if (target) target.marks = [link(pick(r, GOOD_HREFS), { [pick(r, BAD_ATTRS.concat('target', 'rel', 'title'))]: evil })]
      return doc
    case 'wrong-value':
      setOwn(node, pick(r, ['type', 'content', 'attrs', 'marks', 'text']), pick(r, [null, 0, 'x', [], {}, [null], [[]], ['text'], true]))
      return doc
    case 'insert-node': {
      const bad = { type: pick(r, BAD_TYPES), attrs: { src: 'x', onerror: 'alert(1)' }, content: [] }
      node.content = [...(Array.isArray(node.content) ? node.content : []), bad]
      return doc
    }
    case 'nested-doc':
      node.content = [validDoc(r)]
      return doc
    case 'scalar':
      return pick(r, [null, undefined, 0, '', 'doc', '<script>', [], [doc], {}, { type: 'paragraph' }, { type: 'doc', content: 'x' }, { type: 'doc', content: [null] }])
  }
}

/** Returns what happened; throws only if the validator misbehaves. */
function check(input: unknown, where: string): 'accepted' | 'refused' {
  const outcome = checkOnce(input, where)
  // Fast: the best of up to three timings must be under the limit. A real slow path (quadratic work,
  // deep recursion) is slow every time; a pause of the machine (garbage collection, a busy runner) is
  // not. The limit itself is not raised.
  let best = Infinity
  for (let i = 0; i < 3 && best > TIME_LIMIT_MS; i++) {
    const t0 = performance.now()
    checkOnce(input, where)
    best = Math.min(best, performance.now() - t0)
  }
  if (best > TIME_LIMIT_MS) throw new Error(`${where}: took ${Math.round(best)} ms (best of 3)`)
  return outcome
}

function checkOnce(input: unknown, where: string): 'accepted' | 'refused' {
  let outcome: 'accepted' | 'refused'
  try {
    const out = validateNoteBody(input)
    assertHarmless(out)
    outcome = 'accepted'
  } catch (e) {
    if (!(e instanceof NoteBodyError)) throw new Error(`${where}: ${(e as Error).name}: ${(e as Error).message.slice(0, 200)}`)
    expect(e.message.length, `${where}: a message for the person`).toBeGreaterThan(0)
    outcome = 'refused'
  }
  return outcome
}

describe('the safety check itself notices what it must', () => {
  const p = (content: unknown) => ({ type: 'doc', content: [{ type: 'paragraph', content }] })
  it.each([
    { type: 'doc', content: [{ type: 'script' }] },
    { type: 'doc', content: [{ type: 'paragraph', attrs: { onclick: 'x' } }] },
    p([{ type: 'text', text: 'x', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }]),
    p([{ type: 'text', text: 'x', marks: [{ type: 'textStyle' }] }]),
  ])('flags %j', (doc) => {
    expect(() => assertHarmless(doc)).toThrow()
  })
})

describe(`hostile description fuzz: ${CASES} seeded documents`, () => {
  it('generated safe documents (hostile text is only text) are accepted', () => {
    for (let i = 0; i < 300; i++) {
      const r = mulberry32(BASE_SEED + 500_000 + i)
      const doc = validDoc(r)
      expect(check(doc, `valid ${i} ${JSON.stringify(doc).slice(0, 300)}`)).toBe('accepted')
      // What is accepted is returned as it was: text stays text, nothing is rewritten into markup.
      expect(JSON.stringify(validateNoteBody(doc))).toBe(JSON.stringify(doc))
    }
  })

  it('every damaged document is refused or harmless: only NoteBodyError, and fast', () => {
    const failures: string[] = []
    const stats = { accepted: 0, refused: 0 }
    for (let i = 0; i < CASES; i++) {
      const seed = BASE_SEED + i
      const r = mulberry32(seed)
      const kind = MUTATIONS[i % MUTATIONS.length]!
      let input: unknown = mutate(r, validDoc(r), kind)
      if (r() < 0.2 && input && typeof input === 'object' && Array.isArray((input as { content?: unknown }).content)) input = mutate(r, input as Record<string, unknown>, pick(r, MUTATIONS))
      // As it would arrive in a request body.
      const body = input === undefined ? input : (JSON.parse(JSON.stringify(input)) as unknown)
      try {
        stats[check(body, `case ${i} (seed ${seed}, ${kind}) ${JSON.stringify(body)?.slice(0, 250)}`)]++
      } catch (e) {
        failures.push((e as Error).message)
      }
    }
    expect(failures.slice(0, 8)).toEqual([])
    expect(stats.refused, 'the mutations really produce hostile documents').toBeGreaterThan(CASES / 2)
  }, 120_000)

  it.each(BAD_HREFS.map((h, i) => [i, h] as const))('bad link %i is refused', (_i, href) => {
    const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x', marks: [link(href)] }] }] }
    expect(() => validateNoteBody(doc)).toThrow(NoteBodyError)
  })

  it.each([25, 1000, 10_000, 100_000])('%i levels of nesting are refused without a stack overflow', (depth) => {
    let node: Record<string, unknown> = { type: 'paragraph' }
    for (let i = 0; i < depth; i++) node = { type: 'blockquote', content: [node] }
    expect(check({ type: 'doc', content: [node] }, `depth ${depth}`)).toBe('refused')
  })

  it('too many nodes, too much text, a huge document and a cycle are refused', () => {
    const paragraphs = (n: number) => ({ type: 'doc', content: Array.from({ length: n }, () => ({ type: 'paragraph' })) })
    expect(check(paragraphs(NOTE_LIMITS.maxNodes + 1), 'nodes')).toBe('refused')
    expect(check(paragraphs(200_000), '200k nodes')).toBe('refused')
    const long = (n: number) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(n) }] }] })
    expect(check(long(NOTE_LIMITS.maxTextChars + 1), 'long text')).toBe('refused')
    expect(check(long(5_000_000), '5 MB')).toBe('refused')
    const loop: Record<string, unknown> = { type: 'blockquote' }
    loop.content = [loop]
    expect(check({ type: 'doc', content: [loop] }, 'cycle')).toBe('refused')
  })
})
