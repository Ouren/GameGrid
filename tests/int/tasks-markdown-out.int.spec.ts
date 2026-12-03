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
  it('normalisation drops line-ending differences, spaces that mean nothing and trailing newlines', () => {
    expect(normaliseMarkdown('a  \r\n \t\r\nb\n\n')).toBe('a\n\nb')
  })
})

describe('spaces at the end of a line', () => {
  const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })

  it('what GameGrid writes has none at the end of a paragraph, heading or list item', () => {
    const doc = {
      type: 'doc' as const,
      content: [
        para('test '),
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Steps \t' }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [para('one  ')] }, { type: 'listItem', content: [para('two ')] }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'bold ', marks: [{ type: 'bold' }] }] },
      ],
    }
    expect(docToMarkdown(doc)).toBe('test\n\n## Steps\n\n- one\n- two\n\n**bold**')
  })

  it('code keeps its own', () => {
    expect(docToMarkdown({ type: 'doc', content: [{ type: 'codeBlock', content: [{ type: 'text', text: 'x = 1  \n \ny ' }] }] })).toBe('```\nx = 1  \n \ny \n```')
  })

  it('the body GameGrid itself made, with a space at the end of each paragraph, is editable', () => {
    expect(rt('test \n\ntest \n\ntest ')).toMatchObject({ ok: true })
    expect(rt('test \r\n\r\ntest \r\n\r\ntest ')).toMatchObject({ ok: true })
    expect(rt('test\t\n\ntest \t\n\ntest   ')).toMatchObject({ ok: true })
  })

  it.each([
    ['one space before a line ending', 'a \nb', 'a\nb'],
    ['a tab before a line ending', 'a  \t\nb', 'a\nb'],
    ['the end of a heading', '# A  \nb', '# A\nb'],
    ['the end of a list item', '- a  \n- b  ', '- a\n- b'],
    ['the end of an ordered item', '1. a  \n2. b ', '1. a\n2. b'],
    ['the end of a paragraph in a quote', '> a  \n>\n> b', '> a\n>\n> b'],
    ['before a heading', 'a  \n# B', 'a\n# B'],
    ['after a closing fence', '```\nx\n```  \n\na', '```\nx\n```\n\na'],
  ])('%s: ignored, and the same document', (_name, md, want) => {
    expect(normaliseMarkdown(md)).toBe(want)
    expect(sameDoc(docOf(want), docOf(md))).toBe(true)
  })

  it.each([
    ['a hard break', 'a  \nb'],
    ['a longer hard break', 'a    \nb'],
    ['a hard break in a quote', '> a  \n> b'],
    ['a hard break in a list item', '- a  \n  b'],
    ['a hard break before a lazy number', 'a  \n2. b'],
    ['fenced code', '```\na \n  \nb  \n```'],
    ['tilde-fenced code', '~~~\na  \n```\nb \n~~~'],
    ['fenced code in a list', '- x\n\n  ```\n  a  \n  ```'],
    ['indented code', 'x\n\n    a  \n    b \n\ny'],
    ['indented code in a list item', '-     a  '],
    ['a code span over a line ending', '`a \nb`'],
    ['a backslash before the space', 'a\\ \nb'],
  ])('%s: kept as it is', (_name, md) => {
    expect(normaliseMarkdown(md)).toBe(md)
  })

  it('a hard break written with spaces and indented code are still read-only; a fence with spaces stays editable', () => {
    expect(rt('a  \nb').ok).toBe(false)
    expect(rt('    a  ').ok).toBe(false)
    expect(rt('```\na  \n  \nb \n```')).toMatchObject({ ok: true })
    expect(docToMarkdown(docOf('```\na  \n  \nb \n```'))).toBe('```\na  \n  \nb \n```')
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
