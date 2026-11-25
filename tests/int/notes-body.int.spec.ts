import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, mkAsset, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-notes-')
let payload: Payload
let model: typeof import('@/model')

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Node = Record<string, unknown>
const text = (t: string, marks?: Node[]): Node => ({ type: 'text', text: t, ...(marks ? { marks } : {}) })
const p = (...content: Node[]): Node => ({ type: 'paragraph', content })
const doc = (...content: Node[]): Node => ({ type: 'doc', content })
const link = (href: unknown, extra: Node = {}): Node => ({ type: 'link', attrs: { href, ...extra } })
const show = (v: unknown) => {
  try {
    return JSON.stringify(v)?.slice(0, 120)
  } catch {
    return '(not JSON)'
  }
}
const pid = (v: unknown) => (v && typeof v === 'object' ? (v as { id: unknown }).id : v)
const refuse = (input: unknown, code?: string) => {
  let err: unknown
  try {
    model.validateNoteBody(input)
  } catch (e) {
    err = e
  }
  expect(err, show(input)).toBeInstanceOf(model.NoteBodyError)
  if (code) expect((err as InstanceType<typeof model.NoteBodyError>).code, show(input)).toBe(code)
  expect((err as Error).message.length).toBeGreaterThan(10) // a sentence a person can read
  return err as InstanceType<typeof model.NoteBodyError>
}
const accept = (input: unknown) => expect(() => model.validateNoteBody(input), show(input)).not.toThrow()

describe('validateNoteBody: what is allowed', () => {
  it('accepts a rich document using every allowed node and mark, and returns the same object untouched', () => {
    const rich = doc(
      { type: 'heading', attrs: { level: 1 }, content: [text('Title')] },
      { type: 'heading', attrs: { level: 3 }, content: [text('Sub')] },
      p(text('plain '), text('bold', [{ type: 'bold' }]), text(' '), text('it', [{ type: 'italic' }]), text(' '), text('s', [{ type: 'strike' }]), text(' '), text('c', [{ type: 'code' }]),
        { type: 'hardBreak' }, text('link', [link('https://example.com/a?b=c#d', { target: '_blank', rel: 'noopener noreferrer', class: null })]), text('both', [{ type: 'bold' }, { type: 'italic' }])),
      { type: 'bulletList', content: [{ type: 'listItem', content: [p(text('one')), { type: 'orderedList', attrs: { start: 3 }, content: [{ type: 'listItem', content: [p(text('nested'))] }] }] }] },
      { type: 'orderedList', content: [{ type: 'listItem', content: [p(text('first'))] }] },
      { type: 'blockquote', content: [p(text('quoted')), { type: 'blockquote', content: [p(text('deeper'))] }] },
      { type: 'codeBlock', attrs: { language: 'ts' }, content: [text('const x = 1')] },
      { type: 'horizontalRule' },
    )
    const copy = JSON.parse(JSON.stringify(rich))
    expect(model.validateNoteBody(rich)).toBe(rich) // the very same object: nothing stripped or rewritten
    expect(rich).toEqual(copy)
  })
  it('accepts empty documents', () => {
    accept({ type: 'doc' })
    accept(doc())
    accept(doc(p()))
    accept(model.EMPTY_NOTE_DOC)
    accept(doc({ type: 'paragraph', attrs: null }))
  })
  it('exports the limits it enforces', () => {
    expect(model.NOTE_LIMITS).toMatchObject({ maxBytes: 204_800, maxDepth: 20, maxNodes: 5000, maxTextChars: 20_000 })
  })
})

describe('validateNoteBody: what is refused (never repaired)', () => {
  it('anything that is not a document', () => {
    for (const bad of [null, undefined, 'doc', 5, [], {}, { type: 'paragraph' }, { type: 'doc', content: 'x' }, { type: 'Doc' }]) {
      expect(() => model.validateNoteBody(bad), JSON.stringify(bad)).toThrow(model.NoteBodyError)
    }
    refuse({ type: 'paragraph' }, 'not-a-document')
  })
  it('node types outside the allowlist: images, iframes, tables, unknown, and look-alikes', () => {
    for (const type of ['image', 'iframe', 'table', 'tableRow', 'taskList', 'mention', 'embed', 'script', 'video', 'Paragraph', 'paragraph ', '', '__proto__', 'constructor', 'toString']) {
      refuse(doc({ type, content: [] }), 'node-not-allowed')
    }
    refuse(doc(p(text('x'), { type: 'image', attrs: { src: 'https://x/y.png' } })), 'node-not-allowed')
    refuse(doc({ type: 'doc', content: [] }), 'node-not-allowed')
  })
  it('headings must be level 1, 2 or 3', () => {
    for (const level of [1, 2, 3]) accept(doc({ type: 'heading', attrs: { level }, content: [text('x')] }))
    for (const attrs of [{ level: 0 }, { level: 4 }, { level: 6 }, { level: '2' }, { level: 1.5 }, {}, null, undefined, { level: 1, id: 'x' }]) {
      refuse(doc({ type: 'heading', ...(attrs === undefined ? {} : { attrs }), content: [text('x')] }))
    }
  })
  it('marks outside the allowlist, on the wrong node, doubled, or with extra keys', () => {
    for (const type of ['underline', 'highlight', 'textStyle', 'subscript', 'superscript', 'color', 'bold ']) refuse(doc(p(text('x', [{ type }]))), 'mark-not-allowed')
    refuse(doc({ type: 'paragraph', marks: [{ type: 'bold' }], content: [text('x')] }), 'mark-not-allowed')
    refuse(doc(p(text('x', [{ type: 'bold' }, { type: 'bold' }]))), 'bad-structure')
    refuse(doc(p(text('x', [{ type: 'bold', onclick: 'x' } as never]))), 'mark-not-allowed')
    refuse(doc(p(text('x', [{ type: 'bold', attrs: { style: 'x' } }])))) // bold takes no settings
    refuse(doc(p(text('x', 'bold' as never))))
  })
  it('keys and shapes that do not belong', () => {
    refuse(doc({ ...p(text('x')), style: 'color:red' }), 'bad-structure')
    refuse(doc({ ...p(text('x')), onclick: 'x' }), 'bad-structure')
    refuse(doc(p({ ...text('x'), extra: 1 })), 'bad-structure')
    refuse(JSON.parse('{"type":"doc","content":[{"type":"paragraph","__proto__":{"polluted":true}}]}'), 'bad-structure')
    refuse(doc({ type: 'paragraph', content: 'x' }), 'bad-structure')
    refuse(doc(null as never), 'bad-structure')
    refuse(doc('text' as never), 'bad-structure')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
  it('content model: nodes only where they belong', () => {
    refuse(doc(text('loose text')), 'bad-structure') // text straight in the document
    refuse(doc({ type: 'listItem', content: [p(text('x'))] }), 'bad-structure') // a list item outside a list
    refuse(doc({ type: 'bulletList', content: [p(text('x'))] }), 'bad-structure') // a list holds list items
    refuse(doc(p(p(text('x')))), 'bad-structure') // no paragraph in a paragraph
    refuse(doc(p({ type: 'horizontalRule' })), 'bad-structure')
    refuse(doc({ type: 'heading', attrs: { level: 1 }, content: [p()] }), 'bad-structure')
    refuse(doc({ type: 'horizontalRule', content: [text('x')] }), 'bad-structure')
    refuse(doc(p({ type: 'hardBreak', content: [text('x')] })), 'bad-structure')
    refuse(doc({ type: 'paragraph', text: 'x' }), 'bad-structure')
    refuse(doc(p({ type: 'text', text: 'x', content: [] })), 'bad-structure')
    refuse(doc({ type: 'codeBlock', content: [p(text('x'))] }), 'bad-structure')
    refuse(doc({ type: 'codeBlock', content: [text('x', [{ type: 'bold' }])] })) // formatting inside code is refused too
  })
  it('list and code block settings', () => {
    accept(doc({ type: 'orderedList', attrs: { start: 1 }, content: [{ type: 'listItem', content: [p()] }] }))
    for (const start of [0, -1, 1.5, '1', 1_000_001]) refuse(doc({ type: 'orderedList', attrs: { start }, content: [{ type: 'listItem', content: [p()] }] }))
    refuse(doc({ type: 'bulletList', attrs: { start: 1 }, content: [{ type: 'listItem', content: [p()] }] }))
    accept(doc({ type: 'codeBlock', attrs: { language: null }, content: [text('x')] }))
    accept(doc({ type: 'codeBlock', attrs: { language: 'c++' }, content: [text('x')] }))
    for (const language of ['has space', '<script>', 'x'.repeat(41), 5]) refuse(doc({ type: 'codeBlock', attrs: { language }, content: [text('x')] }))
  })
})

describe('validateNoteBody: links', () => {
  const linkDoc = (href: unknown, extra?: Node) => doc(p(text('click', [link(href, extra)])))

  it('accepts absolute http, https and mailto links', () => {
    for (const href of ['https://example.com', 'http://localhost:3000/a/b?c=d#e', 'HTTPS://EXAMPLE.COM/x', 'https://sub.example.co.uk/path%20with%20escapes', 'mailto:someone@example.com', 'mailto:a@b.co?subject=Hi%20there', 'https://example.com/ünï/日本語']) {
      accept(linkDoc(href))
    }
  })
  it('refuses javascript:, data:, vbscript:, relative links, whitespace and control characters', () => {
    const bad = [
      'javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'java\nscript:alert(1)', 'java\tscript:alert(1)', 'jav&#x09;ascript:alert(1)',
      'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'file:///etc/passwd', 'ftp://example.com/x', 'blob:https://example.com/x', 'tel:+123456',
      '//evil.example/x', '/relative/path', 'relative.html', './x', '../x', '#anchor', '?q=1', '', ' ', 'https://', 'https:///x', 'http://', 'https:example.com',
      'https://exa mple.com', 'https://example.com/a b', 'https://example.com/\u0000', 'https://example.com/\u0007x', 'https://example.com/\n', 'https://example.com/\r\nHost: x',
      'https://example.com/ x', 'https://example.com/ x', 'https://example.com/\u007f', 'mailto:', 'mailto:/x', 'mailto: a@b.co', 'https://' + 'a'.repeat(2100),
    ]
    for (const href of bad) refuse(linkDoc(href), 'bad-link')
    for (const href of [undefined, null, 5, {}, [], true]) refuse(linkDoc(href), 'bad-link')
    refuse(doc(p(text('x', [{ type: 'link' }]))), 'bad-link')
    refuse(doc(p(text('x', [{ type: 'link', attrs: null }]))), 'bad-link')
  })
  it('link settings: target and rel only with the exact safe values; nothing else', () => {
    accept(linkDoc('https://example.com', { target: '_blank', rel: 'noopener noreferrer' }))
    accept(linkDoc('https://example.com', { target: null, rel: null, class: null }))
    // exactly what Tiptap's Link mark writes: href, target, rel, class and title (null)
    accept(linkDoc('https://example.com', { target: '_blank', rel: 'noopener noreferrer', class: null, title: null }))
    accept(linkDoc('https://example.com', { title: null }))
    for (const title of ['A title', '', 5, true, {}]) refuse(linkDoc('https://example.com', { title }), 'bad-link') // a real title is still refused
    for (const extra of [{ target: '_self' }, { target: '_top' }, { target: 'frame' }, { rel: 'noreferrer' }, { rel: 'opener' }, { rel: 'noopener' }, { onclick: 'x' }, { class: 'x' }, { style: 'x' }, { download: true }]) {
      refuse(linkDoc('https://example.com', extra), 'bad-link')
    }
  })
  it('isSafeHref agrees', () => {
    expect(model.isSafeHref('https://example.com')).toBe(true)
    expect(model.isSafeHref('javascript:alert(1)')).toBe(false)
    expect(model.isSafeHref(undefined)).toBe(false)
  })
})

describe('validateNoteBody: size, depth, node count and text length', () => {
  const nested = (levels: number): Node => {
    // doc(1) > blockquote x (levels-3) > paragraph > text: `levels` levels in total
    let inner: Node = p(text('x'))
    for (let i = 0; i < levels - 3; i++) inner = { type: 'blockquote', content: [inner] }
    return doc(inner)
  }
  it('20 levels deep is fine, 21 is refused', () => {
    accept(nested(20))
    refuse(nested(21), 'too-deep')
    refuse(nested(60), 'too-deep')
  })
  it('a hostile 100,000-level document is refused without blowing the stack', () => {
    let inner: Node = p(text('x'))
    for (let i = 0; i < 100_000; i++) inner = { type: 'blockquote', content: [inner] }
    const hostile = doc(inner)
    // JSON.stringify of such a thing may itself fail; either way it is refused cleanly.
    expect(() => model.validateNoteBody(hostile)).toThrow(model.NoteBodyError)
  })
  it('5,000 nodes is fine, 5,001 is refused', () => {
    const paragraphs = (n: number) => Array.from({ length: n }, () => p(text('x')))
    accept(doc(...paragraphs(2499), p())) // 1 doc + 2499 x 2 + 1 = 5000
    refuse(doc(...paragraphs(2499), p(), p()), 'too-many-nodes') // 5001
    refuse(doc(...paragraphs(3000)), 'too-many-nodes') // 6,001 nodes, still under 200 KB
  })
  it('text up to 20,000 characters is fine; longer, empty or non-string text is refused', () => {
    accept(doc(p(text('x'.repeat(20_000)))))
    refuse(doc(p(text('x'.repeat(20_001)))), 'bad-text')
    refuse(doc(p(text(''))), 'bad-text')
    refuse(doc(p({ type: 'text' })), 'bad-text')
    refuse(doc(p({ type: 'text', text: 5 })), 'bad-text')
    refuse(doc(p({ type: 'text', text: null })), 'bad-text')
    refuse(doc({ type: 'codeBlock', content: [text('y'.repeat(20_001))] }), 'bad-text')
    const e = refuse(doc(p(text('x'.repeat(20_001)))))
    expect(e.message).toContain('20,000')
  })
  it('200 KB of JSON is fine, more is refused (counted in bytes, not characters)', () => {
    // Each paragraph holds 19,000 characters, so 10 of them is about 190 KB.
    const big = (n: number, ch = 'x') => doc(...Array.from({ length: n }, () => p(text(ch.repeat(19_000)))))
    accept(big(10)) // ~190 KB
    refuse(big(11), 'too-large') // ~209 KB
    // 3-byte characters: 19,000 of them is 57 KB, so 4 paragraphs are over the limit although there are only 76,000 characters.
    refuse(big(4, '日'), 'too-large')
    const e = refuse(big(11), 'too-large')
    expect(e.message).toMatch(/200 KB/)
  })
  it('data that cannot be JSON is refused, not crashed on', () => {
    const cyclic: Node = { type: 'doc', content: [] }
    ;(cyclic.content as Node[]).push(cyclic)
    refuse(cyclic)
    refuse({ type: 'doc', content: [p({ type: 'text', text: 'x', marks: [{ type: 'bold', attrs: { n: 10n } }] })] })
  })
})

describe('the notes collection (server side)', () => {
  let counter = 0
  async function setup() {
    const asset = await mkAsset(payload, `Notes asset ${++counter}`)
    const alice = await payload.create({ collection: 'profiles', data: { name: `Alice ${Math.random()}` } })
    const bob = await payload.create({ collection: 'profiles', data: { name: `Bob ${Math.random()}` } })
    return { asset, alice, bob }
  }
  const good = () => doc(p(text('A fine note')))
  const as = (profileId: number | string) => ({ headers: new Headers({ cookie: `theme=dark; gg_profile=${profileId}` }) }) as never
  const reason = (e: unknown) => ({ code: (e as InstanceType<typeof model.NoteValidationError>).code, message: (e as Error).message })
  async function failure(fn: () => Promise<unknown>) {
    try {
      await fn()
    } catch (e) {
      return e
    }
    return null
  }

  it('stores a good note, and the fields are named profile and deleted', async () => {
    const { asset, alice } = await setup()
    const n = await payload.create({ collection: 'notes', data: { body: good(), target: { relationTo: 'assets', value: asset.id }, profile: alice.id } })
    expect(n.body).toEqual(good())
    expect(pid(n.profile)).toBe(alice.id)
    expect(n.deleted).toBe(false)
  })

  it('refuses a bad body with a typed error whose message can be shown, and stores nothing', async () => {
    const { asset } = await setup()
    const target = { relationTo: 'assets' as const, value: asset.id }
    const before = (await payload.count({ collection: 'notes' })).totalDocs
    const cases: [unknown, string][] = [
      [doc({ type: 'image', attrs: { src: 'https://x/y.png' } }), 'node-not-allowed'],
      [doc(p(text('x', [link('javascript:alert(1)')]))), 'bad-link'],
      [doc(p(text('x', [{ type: 'underline' }]))), 'mark-not-allowed'],
      [doc(p(text('x'.repeat(20_001)))), 'bad-text'],
      [{ type: 'paragraph' }, 'not-a-document'],
    ]
    for (const [body, code] of cases) {
      const e = await failure(() => payload.create({ collection: 'notes', data: { body, target } as never }))
      expect(e, code).toBeInstanceOf(model.NoteValidationError)
      expect(reason(e).code).toBe(code)
      expect(reason(e).message.length).toBeGreaterThan(10)
      expect((e as { data: { errors: { path: string; message: string }[] } }).data.errors[0]).toMatchObject({ path: 'body', message: reason(e).message })
    }
    expect((await payload.count({ collection: 'notes' })).totalDocs).toBe(before)
  })

  it('an update that sends a bad body is refused and the stored note is unchanged; one without a body is fine', async () => {
    const { asset } = await setup()
    const n = await payload.create({ collection: 'notes', data: { body: good(), target: { relationTo: 'assets', value: asset.id } } })
    const e = await failure(() => payload.update({ collection: 'notes', id: n.id, data: { body: doc({ type: 'iframe' }) } as never }))
    expect(e).toBeInstanceOf(model.NoteValidationError)
    expect((await payload.findByID({ collection: 'notes', id: n.id, depth: 0 })).body).toEqual(good())
    const edited = await payload.update({ collection: 'notes', id: n.id, data: { body: doc(p(text('edited'))) } })
    expect(edited.body).toEqual(doc(p(text('edited'))))
    await payload.update({ collection: 'notes', id: n.id, data: { target: { relationTo: 'assets', value: asset.id } } }) // no body in the update
  })

  it('the author is set on create (from the caller, else the cookie) and never changes', async () => {
    const { asset, alice, bob } = await setup()
    const target = { relationTo: 'assets' as const, value: asset.id }
    const byCaller = await payload.create({ collection: 'notes', data: { body: good(), target, profile: alice.id } })
    expect(pid(byCaller.profile)).toBe(alice.id)
    const byCookie = await payload.create({ collection: 'notes', data: { body: good(), target }, req: as(bob.id) })
    expect(pid(byCookie.profile)).toBe(bob.id)
    const anonymous = await payload.create({ collection: 'notes', data: { body: good(), target } })
    expect(pid(anonymous.profile) ?? null).toBeNull()
    // never changed afterwards, even by the author, even to null
    for (const profile of [bob.id, null]) {
      const e = await failure(() => payload.update({ collection: 'notes', id: byCaller.id, data: { profile } as never }))
      expect(e).toBeInstanceOf(model.NoteValidationError)
      expect(reason(e).code).toBe('author-fixed')
    }
    await payload.update({ collection: 'notes', id: byCaller.id, data: { profile: alice.id, body: doc(p(text('same author'))) } as never }) // sending the same author is fine
    expect((await payload.findByID({ collection: 'notes', id: byCaller.id, depth: 0 })).profile).toBe(alice.id)
  })

  it('when the request carries a profile cookie, only the author may edit or remove the note', async () => {
    const { asset, alice, bob } = await setup()
    const n = await payload.create({ collection: 'notes', data: { body: good(), target: { relationTo: 'assets', value: asset.id }, profile: alice.id } })
    const edit = (profile: number | string) => payload.update({ collection: 'notes', id: n.id, data: { body: doc(p(text('hijack'))) }, req: as(profile) })
    const e = await failure(() => edit(bob.id))
    expect(reason(e).code).toBe('not-author')
    expect(((await payload.findByID({ collection: 'notes', id: n.id, depth: 0 })).body as Node).content).toEqual(good().content)
    expect(((await edit(alice.id)).body as Node).content).toEqual(doc(p(text('hijack'))).content)
    const d = await failure(() => payload.delete({ collection: 'notes', id: n.id, req: as(bob.id) }))
    expect(reason(d).code).toBe('not-author')
    await payload.update({ collection: 'notes', id: n.id, data: { body: good() } }) // no cookie (a server action): not checked here
    await payload.delete({ collection: 'notes', id: n.id, req: as(alice.id) })
    expect((await payload.count({ collection: 'notes', where: { id: { equals: n.id } } })).totalDocs).toBe(0)
  })

  it('deleted:true is a tombstone: the body is blanked, the replies stay, it cannot be restored', async () => {
    const { asset, alice } = await setup()
    const root = await payload.create({ collection: 'notes', data: { body: doc(p(text('secret words'))), target: { relationTo: 'assets', value: asset.id }, profile: alice.id } })
    const reply = await payload.create({ collection: 'notes', data: { body: good(), parent: root.id, profile: alice.id } })
    const t = await payload.update({ collection: 'notes', id: root.id, data: { deleted: true } })
    expect(t.deleted).toBe(true)
    expect(t.body).toEqual(model.EMPTY_NOTE_DOC)
    expect(JSON.stringify(await payload.findByID({ collection: 'notes', id: root.id, depth: 0 }))).not.toContain('secret words')
    expect((await payload.findByID({ collection: 'notes', id: reply.id, depth: 0 })).parent).toBe(root.id)
    // a deleted note stays blank whatever is sent, and cannot come back
    const again = await payload.update({ collection: 'notes', id: root.id, data: { body: doc(p(text('back again'))) } })
    expect(again.body).toEqual(model.EMPTY_NOTE_DOC)
    expect(again.deleted).toBe(true)
    const e = await failure(() => payload.update({ collection: 'notes', id: root.id, data: { deleted: false } }))
    expect(reason(e).code).toBe('cannot-restore')
    expect((await payload.findByID({ collection: 'notes', id: root.id, depth: 0 })).deleted).toBe(true)
    // a note cannot be born deleted
    const born = await failure(() => payload.create({ collection: 'notes', data: { body: good(), deleted: true, target: { relationTo: 'assets', value: asset.id } } }))
    expect(reason(born).code).toBe('born-deleted')
  })

  it('a note with replies is never removed from the database; a leaf can be', async () => {
    const { asset } = await setup()
    const root = await payload.create({ collection: 'notes', data: { body: good(), target: { relationTo: 'assets', value: asset.id } } })
    const reply = await payload.create({ collection: 'notes', data: { body: good(), parent: root.id } })
    const e = await failure(() => payload.delete({ collection: 'notes', id: root.id }))
    expect(e).toBeInstanceOf(model.NoteValidationError)
    expect(reason(e).code).toBe('has-replies')
    expect(reason(e).message).toMatch(/Mark it as deleted/)
    expect((await payload.count({ collection: 'notes', where: { id: { equals: root.id } } })).totalDocs).toBe(1)
    await payload.delete({ collection: 'notes', id: reply.id })
    await payload.delete({ collection: 'notes', id: root.id }) // now it has no replies
    expect((await payload.count({ collection: 'notes', where: { id: { equals: root.id } } })).totalDocs).toBe(0)
  })

  it("replies still take their thread's target, and a root note still needs one", async () => {
    const { asset } = await setup()
    const root = await payload.create({ collection: 'notes', data: { body: good(), target: { relationTo: 'assets', value: asset.id } } })
    const reply = await payload.create({ collection: 'notes', data: { body: good(), parent: root.id } })
    expect(reply.target).toEqual(root.target)
    const e = await failure(() => payload.create({ collection: 'notes', data: { body: good() } as never }))
    expect(reason(e).code).toBe('needs-target')
  })
})
