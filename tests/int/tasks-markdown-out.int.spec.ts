/**
 * Note document → GitHub Markdown, and the round-trip check that decides whether an issue
 * description is editable from GameGrid (docs/integrations/github-two-way-sync.md §2.4). The parser
 * runs in-thread here; in the app the check runs in the Markdown worker.
 */
import { describe, expect, it } from 'vitest'

import { mdastToDoc } from '@/tasks/markdown'
import { docToMarkdown, lineEndingOf, normaliseMarkdown, roundTrips, sameDoc } from '@/tasks/markdownOut'
import { parseMarkdown } from '@/tasks/markdownParse'

const rt = (md: string) => roundTrips(md, parseMarkdown)
const docOf = (md: string) => mdastToDoc(parseMarkdown(md), md)

/** Bodies written the way GameGrid writes them: these must be editable. */
const EDITABLE = [
  'The left foot slips on frame 12.',
  'One paragraph.\n\nAnother **bold** and *italic* and ~~gone~~ and `code`.',
  '# Title\n\n## Steps\n\n### Detail',
  '- one\n- two\n- three',
  '1. first\n2. second',
  '3. starts at three\n4. four',
  '- outer\n  - inner\n  - inner two\n- outer two',
  '> quoted\n>\n> two paragraphs',
  '```ts\nconst x = 1\n```',
  '```\nplain\n```',
  'See [the docs](https://example.test/docs) and [**bold link**](https://example.test/b).',
  'snake_case_name and file_name.txt stay as they are',
  'Before\n\n---\n\nAfter',
  'A line\\\nwith a hard break',
  'Escaped \\* star and \\[bracket\\] and 2 \\< 3',
]

/** Bodies GameGrid can't reproduce exactly: these must be read-only. */
const READ_ONLY: [string, string][] = [
  ['a table', '| a | b |\n|---|---|\n| 1 | 2 |'],
  ['an image', '![shot](https://example.test/x.png)'],
  ['raw HTML', '<details><summary>Logs</summary>\n\ntext\n\n</details>'],
  ['asterisk bullets', '* one\n* two'],
  ['underscore bold', '__bold__ text'],
  ['a task list', '- [ ] todo\n- [x] done'],
  ['a level 4 heading', '#### Deep'],
  ['a setext heading', 'Title\n====='],
  ['an indented code block', '    indented code'],
  ['a reference link', '[text][ref]\n\n[ref]: https://example.test'],
  ['a bare autolink', 'see https://example.test now'],
]

describe('roundTrips: editable bodies', () => {
  for (const md of EDITABLE) {
    it(JSON.stringify(md.slice(0, 40)), () => {
      expect(rt(md)).toMatchObject({ ok: true })
    })
  }
})

describe('roundTrips: read-only bodies', () => {
  for (const [name, md] of READ_ONLY) {
    it(name, () => {
      expect(rt(md).ok).toBe(false)
    })
  }
})

describe('line endings and whitespace (lead review: CRLF from github.com)', () => {
  it('a CRLF body with spaces on blank lines round-trips', () => {
    expect(rt('One.\r\n   \r\nTwo **b**.\r\n')).toMatchObject({ ok: true })
  })
  it('the line ending a body mostly uses is kept on the way out', () => {
    const md = 'One.\r\n\r\nTwo.'
    expect(lineEndingOf(md)).toBe('\r\n')
    expect(docToMarkdown(docOf(md), lineEndingOf(md))).toBe(md)
    expect(lineEndingOf('a\nb')).toBe('\n')
  })
  it('normalisation changes only line endings, blank-line spaces and trailing newlines', () => {
    expect(normaliseMarkdown('a  \r\n \t\r\nb\n\n')).toBe('a  \n\nb')
  })
})

describe('the meaning check: what the serializer writes always means what the document says', () => {
  const tricky = [
    'Use `a`b` here',
    'stars * and ** and *** alone',
    'under _ score and _lead and trail_',
    '#hashtag is not a heading',
    '1) not a list',
    '+ plus at start',
    'tilde ~~ pair',
    'a <b> tag-like text',
    '> not a quote',
    '===',
  ]
  for (const text of tricky) {
    it(JSON.stringify(text), () => {
      // A paragraph holding exactly this text, as typed in GameGrid's editor.
      const doc = { type: 'doc' as const, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }
      const md = docToMarkdown(doc)
      expect(sameDoc(docOf(md), doc), md).toBe(true)
    })
  }
  it('nested marks and links come back the same', () => {
    const doc = {
      type: 'doc' as const,
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'plain ' },
            { type: 'text', text: 'bold', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' both', marks: [{ type: 'bold' }, { type: 'italic' }] },
            { type: 'text', text: ' link', marks: [{ type: 'link', attrs: { href: 'https://example.test' } }] },
            { type: 'text', text: 'tick`s', marks: [{ type: 'code' }] },
          ],
        },
      ],
    }
    const md = docToMarkdown(doc)
    expect(sameDoc(docOf(md), doc), md).toBe(true)
  })
  it('a code block holding a fence gets a longer one', () => {
    const doc = { type: 'doc' as const, content: [{ type: 'codeBlock', content: [{ type: 'text', text: '```\ninner\n```' }] }] }
    const md = docToMarkdown(doc)
    expect(md.startsWith('````')).toBe(true)
    expect(sameDoc(docOf(md), doc), md).toBe(true)
  })
  it('an empty document is an empty body', () => {
    expect(docToMarkdown(null)).toBe('')
  })
})
