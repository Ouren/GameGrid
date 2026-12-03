/**
 * What main's two GitHub windows show (src/desktop/confirmModel.ts; design revision 7, \u00A75): the
 * repo, issue and operation in GameGrid's own words, the full new text exactly, and GitHub's own
 * text with hidden characters made visible. Hidden characters are built from code points.
 */
import { describe, expect, it } from 'vitest'

import { MIN_WINDOW_HEIGHT, grantModel, windowHeight, writeModel } from '@/desktop/confirmModel'
import { showInvisible } from '@/github/invisibleText'
import type { GrantView, WriteView } from '@/desktop/githubWrites'

const cp = (...codes: number[]) => String.fromCodePoint(...codes)
const mark = (hex: string) => `${cp(0x27e8)}U+${hex}${cp(0x27e9)}`

const view = (over: Partial<WriteView> = {}): WriteView => ({
  accountId: 'a',
  login: 'test-user',
  repo: { id: 1, fullName: 'some-org/game', visibility: 'private', ownerType: 'Organization' },
  op: 'issue.update',
  args: { repoId: 1, number: 12, title: 'New title', labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] },
  issue: { number: 12, title: 'Old title', state: 'open' },
  current: { title: 'Old title' },
  newToGameGrid: false,
  warnings: [],
  envelope: '{}',
  ...over,
})
const of = (op: WriteView['op'], args: Record<string, unknown>, current: WriteView['current'] = null, over: Partial<WriteView> = {}) =>
  writeModel(view({ op, args: { repoId: 1, number: 12, ...(op === 'issue.update' ? { labelsAdd: [], labelsRemove: [], assigneesAdd: [], assigneesRemove: [] } : {}), ...args }, current, ...over }))

describe('hidden characters are shown', () => {
  it.each([
    ['a bidi override', 0x202e, '202E'],
    ['a zero-width space', 0x200b, '200B'],
    ['a tag character', 0xe0041, 'E0041'],
    ['a soft hyphen', 0xad, '00AD'],
    ['a line separator', 0x2028, '2028'],
    ['a lone carriage return', 0x0d, '000D'],
  ])('%s', (_name, code, hex) => {
    expect(showInvisible(`a${cp(code)}b`)).toBe(`a${mark(hex)}b`)
  })

  it('leaves ordinary text, tabs, line ends and emoji as they are', () => {
    const text = `a\tb\nc\r\nd ${cp(0x2764, 0xfe0f)} ${cp(0x1f3f4, 0xe0067, 0xe0062, 0xe0077, 0xe006c, 0xe0073, 0xe007f)}`
    expect(showInvisible(text)).toBe(text.replace('\r\n', '\n'))
  })
})

describe('the write window', () => {
  it("names the target in fixed words, with GitHub's text kept apart and made visible", () => {
    const m = writeModel(view({ issue: { number: 12, title: `Old ${cp(0x202e)}eltit`, state: 'closed' } }))
    expect(m).toMatchObject({ title: 'Confirm sending to GitHub', repo: 'some-org/game', visibility: 'private', sendsAs: 'Sends as @test-user', operation: 'Update the issue', target: 'Issue #12 (closed)', confirmLabel: 'Send' })
    expect(m.githubTitle).toBe(`Old ${mark('202E')}eltit`)
    expect(m.footnote).toBe("GameGrid checks GitHub just before sending. If someone changes this on GitHub in the same moment, their change can be replaced; GitHub's history keeps it.")
  })

  it.each([
    ['public', 'PUBLIC'],
    ['internal', 'INTERNAL'],
    ['private', 'private'],
  ] as const)('says %s in words', (visibility, words) => {
    expect(writeModel(view({ repo: { id: 1, fullName: 'some-org/game', visibility, ownerType: 'User' } })).visibility).toBe(words)
  })

  it('shows the whole new text exactly, with its size, beside what GitHub holds', () => {
    const body = 'one\ntwo changed\nthree\n'
    const m = of('issue.update', { body }, { body: 'one\r\ntwo\r\nthree\r\n' })
    expect(m.blocks).toHaveLength(1)
    expect(m.blocks[0]).toMatchObject({ label: 'Description', text: body, lines: 4, characters: body.length, current: 'one\ntwo\nthree\n' })
    expect(m.blocks[0]!.diff).toEqual([
      { sign: ' ', text: 'one' },
      { sign: '-', text: 'two' },
      { sign: '+', text: 'two changed' },
      { sign: ' ', text: 'three' },
      { sign: ' ', text: '' },
    ])
  })

  it('leaves out the diff for very long texts, never the text', () => {
    const lines = (word: string) => Array.from({ length: 3000 }, (_, i) => `${word} ${i}`).join('\n')
    const m = of('issue.update', { body: lines('new') }, { body: lines('old') })
    expect(m.blocks[0]!.diff).toBeUndefined()
    expect(m.blocks[0]!.text).toBe(lines('new'))
    expect(m.blocks[0]!.current).toBe(lines('old'))
  })

  it.each([
    [{ state: 'closed', stateReason: 'not_planned' }, 'Closed as not planned'],
    [{ state: 'closed', stateReason: 'completed' }, 'Closed as completed'],
    [{ state: 'open', stateReason: null }, 'Open'],
  ] as const)('an update to %o shows the state in words', (state, words) => {
    const m = of('issue.update', { state })
    expect(m.operation).toBe('Update the issue')
    expect(m.blocks[0]).toMatchObject({ label: 'State', text: words })
  })

  it('says what a set change adds or removes, and which label is new', () => {
    expect(of('issue.update', { labelsAdd: ['art'], labelsRemove: ['old'] }, { labels: ['bug'] }, { newLabels: ['art'] }).blocks[0]).toMatchObject({ label: 'Labels', text: '+ art (new label)\n- old', current: 'bug' })
    expect(of('issue.update', { assigneesRemove: ['bo'] }, { assignees: ['ada', 'bo'] }).blocks[0]).toMatchObject({ label: 'Assignees', text: '- bo', current: 'ada\nbo' })
  })

  it('shows every part of a new issue', () => {
    const m = writeModel(view({ op: 'issue.create', args: { repoId: 1, title: 'T', body: 'B', labels: ['art', 'bug'], assignees: [] }, issue: null, current: null }))
    expect(m).toMatchObject({ operation: 'Create an issue', target: 'New issue' })
    expect(m.githubTitle).toBeUndefined()
    expect(m.blocks.map((b) => [b.label, b.text])).toEqual([
      ['Title', 'T'],
      ['Description', 'B'],
      ['Labels', 'art\nbug'],
      ['Assignees', ''],
    ])
  })

  it('marks an issue new to GameGrid, and shows warnings with hidden characters visible', () => {
    const m = writeModel(view({ newToGameGrid: true, warnings: [`Links to ex${cp(0x200b)}ample.test.`] }))
    expect(m.notes).toEqual(['This issue is new to GameGrid: it has not written to it before. Check the number and title.'])
    expect(m.warnings).toEqual([`Links to ex${mark('200B')}ample.test.`])
  })
})

describe('the window height', () => {
  it.each([
    [400, 'write', 1040, 400],
    [399.2, 'grant', 1040, 400],
    [50, 'write', 1040, MIN_WINDOW_HEIGHT],
    [5000, 'write', 1040, 720],
    [5000, 'grant', 1040, 480],
    [5000, 'write', 700, 620],
    [5000, 'write', 100, MIN_WINDOW_HEIGHT],
    [Number.NaN, 'write', 1040, 720],
    ['900', 'grant', 1040, 480],
  ] as const)('%s for a %s window on a %i screen is %i', (needed, kind, screenHeight, height) => {
    expect(windowHeight(needed, kind, screenHeight)).toBe(height)
  })
})

describe('the grant window', () => {
  it('lists each repository with its owner type and visibility', () => {
    const grant: GrantView = {
      accountId: 'a',
      login: 'test-user',
      repos: [
        { id: 1, fullName: 'some-org/game', visibility: 'public', ownerType: 'Organization' },
        { id: 2, fullName: 'me/tools', visibility: 'private', ownerType: 'User' },
      ],
    }
    expect(grantModel(grant)).toMatchObject({
      title: 'Allow GameGrid to write',
      sendsAs: 'Sends as @test-user',
      confirmLabel: 'Allow',
      repos: [
        { name: 'some-org/game', visibility: 'PUBLIC', owner: 'Organization' },
        { name: 'me/tools', visibility: 'private', owner: 'Personal account' },
      ],
    })
  })
})
