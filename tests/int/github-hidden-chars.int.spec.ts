/**
 * Review finding: every Unicode default-ignorable and format character shows as nothing, so main
 * refuses each in text it sends (the contract and the content check) and writes each out in its
 * windows. Characters are built from code points.
 */
import { describe, expect, it } from 'vitest'

import { writeModel } from '@/desktop/confirmModel'
import { checkContent } from '@/desktop/githubContent'
import { hidesCharacters, showInvisible } from '@/github/invisibleText'
import { parseWriteRequest, type WriteRequest } from '@/github/writeOps'

const PROPERTY = /\p{Default_Ignorable_Code_Point}|\p{Cf}/u
const all: number[] = []
for (let c = 0; c <= 0x10ffff; c++) if (PROPERTY.test(String.fromCodePoint(c))) all.push(c)
const hex = (c: number) => c.toString(16).toUpperCase().padStart(4, '0')
const titleRequest = (title: string) => ({ accountId: 'a', op: 'issue.setTitle', args: { repoId: 1, number: 2, title }, expected: { title: 'x' } })
const parses = (title: string) => {
  try {
    parseWriteRequest(titleRequest(title))
    return true
  } catch {
    return false
  }
}

describe('every default-ignorable and format character', () => {
  it('is a long list, the shorthand format controls among it', () => {
    expect(all.length).toBeGreaterThan(4000)
    for (const c of [0x1bca0, 0x1bca3, 0x13430, 0x00ad, 0x200b, 0xe0001]) expect(all).toContain(c)
  })

  it('is found by the shared check', () => {
    expect(all.filter((c) => !hidesCharacters(`a${String.fromCodePoint(c)}b`)).map(hex)).toEqual([])
  })

  it('is written out in what the windows show', () => {
    const left = all.filter((c) => showInvisible(`a${String.fromCodePoint(c)}b`) !== `a${String.fromCodePoint(0x27e8)}U+${hex(c)}${String.fromCodePoint(0x27e9)}b`)
    expect(left.map(hex)).toEqual([])
  })

  it('is refused by the contract', () => {
    expect(all.filter((c) => parses(`a${String.fromCodePoint(c)}b`)).map(hex)).toEqual([])
  }, 60_000)

  it('leaves emoji as they are: a variation selector, a keycap and a flag', () => {
    const emoji = String.fromCodePoint(0x2764, 0xfe0f, 0x31, 0xfe0f, 0x20e3, 0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f)
    expect(hidesCharacters(emoji)).toBe(false)
    expect(showInvisible(emoji)).toBe(emoji)
    expect(parses(emoji)).toBe(true)
  })

  it('the content check refuses the characters the review found', () => {
    const body = `hello${String.fromCodePoint(0x1bca0, 0x1bca1, 0x1bca2, 0x1bca3)}world`
    expect(checkContent({ accountId: 'a', op: 'issue.setBody', args: { repoId: 1, number: 2, body }, expected: { body: '' } } as WriteRequest)).toEqual({ ok: false })
  })

  it('the window writes them out even in the new text, as a second layer', () => {
    const body = `a${String.fromCodePoint(0x1bca0)}b`
    const model = writeModel({ accountId: 'a', login: 'u', repo: { id: 1, fullName: 'o/r', visibility: 'public', ownerType: 'User' }, op: 'issue.setBody', args: { repoId: 1, number: 2, body }, issue: { number: 2, title: 't', state: 'open' }, current: { body: '' }, newToGameGrid: false, warnings: [], envelope: '{}' })
    expect(model.blocks[0]!.text).toContain('U+1BCA0')
    expect(model.blocks[0]!.characters).toBe(body.length)
  })
})
