/**
 * The checks on the exact text of a GitHub write (src/desktop/githubContent.ts;
 * docs/integrations/github-two-way-sync.md, revision 7, \u00A75), and the time-limited worker main runs
 * them in. Hidden characters are built from code points so none sits in this file.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { checkContent } from '@/desktop/githubContent'
import { createWorkerContentCheck } from '@/desktop/githubContentCheck'
import type { WriteRequest } from '@/github/writeOps'

const cp = (...codes: number[]) => String.fromCodePoint(...codes)
const body = (text: string): WriteRequest => ({ accountId: 'a', op: 'issue.update', args: { repoId: 1, number: 2, body: text, labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }, expected: { snapshot: { body: '' } } }) as WriteRequest
const titled = (title: string): WriteRequest => ({ accountId: 'a', op: 'issue.update', args: { repoId: 1, number: 2, title, labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }, expected: { snapshot: { title: 'x' } } }) as WriteRequest
const warningsFor = (text: string) => {
  const out = checkContent(body(text))
  if (!out.ok) throw new Error('refused')
  return out.warnings
}

describe('refused', () => {
  it.each([
    ['an HTML block', '<div>hi</div>'],
    ['inline HTML', 'a <span hidden>secret</span> b'],
    ['an HTML comment', 'text <!-- hidden --> text'],
    ['an image', '![x](https://example.test/a.png)'],
    ['an image by reference', '![x][1]\n\n[1]: https://example.test/a.png'],
    ['a link reference definition nothing uses', 'text\n\n[hidden]: https://example.test/?data=1'],
    ['a javascript link', '[x](javascript:alert(1))'],
    ['a file link', '[x](file:///C:/a.txt)'],
    ['a data link', '[x](data:text/html;base64,aGk=)'],
    ['a relative link', '[x](../secrets)'],
    ['a protocol-relative link', '[x](//example.test/a)'],
    ['a bad link nested in a list in a quote', '> - [x](vbscript:y)'],
    ['a zero-width space written as an entity', 'a&#x200B;b'],
    ['a bidi override written as an entity', 'abc &#8238; def'],
    ['tag characters on their own', `hi${cp(0xe0068, 0xe0069)}`],
    ['tag characters after a flag with no end', `${cp(0x1f3f4, 0xe0067, 0xe0062)} x`],
    ['a supplementary variation selector', `a${cp(0xe0101)}`],
    ['a variation selector after a letter', `a${cp(0xfe0f)}`],
    ['two variation selectors in a row', `${cp(0x2764, 0xfe0f, 0xfe0f)}`],
    ['a soft hyphen', `pass${cp(0xad)}word`],
    ['an invisible operator', `a${cp(0x2063)}b`],
    ['a Hangul filler', `a${cp(0x3164)}b`],
  ])('%s', (_name, text) => {
    expect(checkContent(body(text))).toEqual({ ok: false })
  })

  it('hidden characters in a title, a label and every part of a new issue', () => {
    const hidden = `a${cp(0xe0041)}`
    expect(checkContent(titled(hidden))).toEqual({ ok: false })
    expect(checkContent({ accountId: 'a', op: 'issue.update', args: { repoId: 1, number: 2, labelsAdd: [hidden], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] }, expected: { snapshot: { labels: [] } } } as WriteRequest)).toEqual({ ok: false })
    for (const part of [{ title: hidden }, { body: '<b>x</b>' }, { labels: [hidden] }]) {
      const args = { repoId: 1, title: 't', body: '', labels: [], assignees: [], ...part }
      expect(checkContent({ accountId: 'a', op: 'issue.create', args, expected: null } as WriteRequest)).toEqual({ ok: false })
    }
  })
})

describe('allowed', () => {
  it.each([
    ['ordinary Markdown', '# Title\n\n- [ ] a\n- [x] b\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n> quote\n\n**bold** ~~old~~ `code`'],
    ['HTML shown as code', 'use `<div>` like this:\n\n```html\n<img src=x>\n```'],
    ['emoji with a variation selector, a keycap and a flag', `${cp(0x2764, 0xfe0f)} ${cp(0x31, 0xfe0f, 0x20e3)} ${cp(0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f)}`],
    ['a GitHub link and Windows line endings', 'see [docs](https://github.com/features)\r\n\r\nok'],
    ['an empty body', ''],
  ])('%s, without warnings', (_name, text) => {
    expect(checkContent(body(text))).toEqual({ ok: true, warnings: [] })
  })

  it('a title is plain text: its brackets and angles are not Markdown', () => {
    expect(checkContent(titled('Fix <div> in [a](b)'))).toEqual({ ok: true, warnings: [] })
  })
})

describe('warned about, with Send still allowed', () => {
  it('every mention, a team included, but not one in code or an email address', () => {
    const w = warningsFor('hi @ada and @org-x/art-team, mail bo@example.test, `@nobody`\n\n```\n@also-nobody\n```')
    expect(w).toContain('@ada will be mentioned and notified.')
    expect(w).toContain('@org-x/art-team will be mentioned and notified.')
    expect(w.join(' ')).not.toMatch(/nobody|@example\S* will be mentioned/)
  })

  it('every issue and commit reference, with where it points', () => {
    const w = warningsFor('see #12, GH-3, some-org/other#7, 1a2b3c4d and some-org/other@0f9e8d7c6b')
    expect(w).toContain('#12 will link to issue or pull request 12 in this repository.')
    expect(w).toContain('GH-3 will link to issue or pull request 3 in this repository.')
    expect(w).toContain('some-org/other#7 will link to issue or pull request 7 in some-org/other, and may show there.')
    expect(w).toContain('1a2b3c4d may link to a commit in this repository.')
    expect(w).toContain('some-org/other@0f9e8d7c6b may link to a commit in some-org/other.')
  })

  it('a GitHub address of an issue counts as a reference', () => {
    const where = ['https://github.com', 'some-org', 'other', 'issues', '9'].join('/')
    expect(warningsFor(`see ${where}`)).toContain('A link will reference some-org/other issue or pull request 9, and may show there.')
  })

  it('links to other hosts, a lookalike included, and email links', () => {
    const w = warningsFor('[a](https://example.test/x) https://github.com.example.test/y <mailto:bo@example.test> [b](https://user@evil.example.test/)')
    expect(w).toContain('Links to example.test.')
    expect(w).toContain('Links to github.com.example.test.')
    expect(w).toContain('Links to the email address bo@example.test.')
    expect(w).toContain('Links to evil.example.test.')
  })

  it.each(['C:\\Users\\someone\\notes.txt', 'd:/work/game/level.map', '\\\\server\\share\\file', '/home/someone/project', '/Users/someone/Desktop', '%APPDATA%\\GameGrid'])('text that looks like a local path: %s', (p) => {
    expect(warningsFor(`file at ${p}`)).toContain('Some text looks like a path on your computer.')
    expect(warningsFor(`\`\`\`\n${p}\n\`\`\``)).toContain('Some text looks like a path on your computer.')
    expect(checkContent(titled(`see ${p}`))).toEqual({ ok: true, warnings: ['Some text looks like a path on your computer.'] })
  })

  it('says each thing once, and how many more when there are very many', () => {
    expect(warningsFor('@ada @ada @ada')).toEqual(['@ada will be mentioned and notified.'])
    const many = warningsFor(Array.from({ length: 150 }, (_, i) => `@user${i}`).join(' '))
    expect(many).toHaveLength(101)
    expect(many.at(-1)).toBe('And 50 more warnings of this kind.')
  })
})

describe('in a time-limited worker', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-content-'))
  const worker = path.join(dir, 'github-content.worker.cjs')
  beforeAll(async () => {
    await build({ entryPoints: ['src/jobs/workers/githubContent.worker.ts'], outfile: worker, bundle: true, platform: 'node', format: 'cjs', target: 'node22', logLevel: 'silent' })
  }, 60_000)
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('answers as the check does', async () => {
    const check = createWorkerContentCheck(worker, { timeoutMs: 30_000 })
    expect(await check(body('<b>x</b>'))).toEqual({ ok: false })
    expect(await check(body('hi @ada'))).toEqual({ ok: true, warnings: ['@ada will be mentioned and notified.'] })
  }, 60_000)

  it('refuses when the check does not finish in time', async () => {
    const slow = path.join(dir, 'slow.cjs')
    fs.writeFileSync(slow, 'for (;;) {}')
    expect(await createWorkerContentCheck(slow, { timeoutMs: 300 })(body('x'))).toEqual({ ok: false })
  }, 20_000)

  it.each([
    ['is missing', undefined],
    ['crashes', 'throw new Error("boom")'],
    ['exits without answering', 'process.exit(0)'],
    ['answers something else', 'require("node:worker_threads").parentPort.postMessage({ ok: "yes" })'],
  ])('refuses when the worker %s', async (name, code) => {
    const file = path.join(dir, `${name.replace(/\W+/g, '-')}.cjs`)
    if (code !== undefined) fs.writeFileSync(file, code)
    expect(await createWorkerContentCheck(file, { timeoutMs: 20_000 })(body('x'))).toEqual({ ok: false })
  }, 30_000)

  it('a body built to be slow to parse is answered or refused soon after the limit', async () => {
    const started = Date.now()
    await createWorkerContentCheck(worker, { timeoutMs: 2000 })(body(`${'> '.repeat(2000)}x\n`.repeat(16).slice(0, 65_000)))
    expect(Date.now() - started).toBeLessThan(15_000)
  }, 30_000)
})
