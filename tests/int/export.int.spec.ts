import type { Client } from '@libsql/client'
import { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { boot, countFinds, mkAsset, mkFile, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-export-')
let payload: Payload
let model: typeof import('@/model')

beforeAll(async () => {
  payload = await boot()
  model = await import('@/model')
})
afterAll(async () => {
  await payload?.destroy?.()
})

const NOW = new Date('2026-11-24T10:30:00.000Z')
const summary = (ids: (string | number)[], o: { includeHistory?: boolean; includeNotes?: boolean } = {}) =>
  model.buildReviewSummary(payload, ids, { includeHistory: true, includeNotes: true, ...o, now: NOW })

describe('escapeMarkdown', () => {
  const e = (s: string) => model.escapeMarkdown(s)

  it('leaves ordinary text alone', () => {
    expect(e('Hero body v2')).toBe('Hero body v2')
    expect(e('Café 日本語 ünï')).toBe('Café 日本語 ünï')
  })
  it('turns HTML into text: no < or > survives', () => {
    expect(e('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(e('<img src=x onerror=alert(1)>')).not.toMatch(/[<>]/)
    expect(e('a & b')).toBe('a &amp; b')
    expect(e('&lt;b&gt;')).toBe('&amp;lt;b&amp;gt;') // an entity typed by the user stays literal
  })
  it('escapes pipes, backticks and the characters Markdown acts on', () => {
    expect(e('a | b')).toBe('a \\| b')
    expect(e('use `code` here')).toBe('use \\`code\\` here')
    expect(e('*bold* _it_ [link](http://x) ~~s~~ \\')).toBe('\\*bold\\* \\_it\\_ \\[link\\](http://x) \\~\\~s\\~\\~ \\\\')
  })
  it('escapes a leading # or - (and other line starters) so text cannot become a heading or a list', () => {
    expect(e('# Title')).toBe('\\# Title')
    expect(e('## Deeper')).toBe('\\## Deeper')
    expect(e('- item')).toBe('\\- item')
    expect(e('+ item')).toBe('\\+ item')
    expect(e('1. item')).toBe('1\\. item')
    expect(e('2) item')).toBe('2\\) item')
    expect(e('--- rule')).toBe('\\--- rule')
    expect(e('=== setext')).toBe('\\=== setext')
  })
  it('makes one line: newlines cannot start a new Markdown block, control characters are removed', () => {
    const out = e('first\n# Heading\n- bullet\r\n\tindented\u0000\u0007 end')
    expect(out).not.toMatch(/[\n\r\t\u0000\u0007]/)
    expect(out).toBe('first # Heading - bullet indented end')
  })
  it('copes with non-strings and empty values', () => {
    expect(e(undefined as never)).toBe('')
    expect(e(null as never)).toBe('')
    expect(e(42 as never)).toBe('42')
  })
})

describe('buildReviewSummary content', () => {
  async function library() {
    const hero = await mkAsset(payload, 'Hero')
    const barrel = await mkAsset(payload, 'barrel')
    const heroBody = await mkFile(payload, { name: 'hero_body.glb', relPath: 'chars/hero/hero_body.glb' })
    const heroOld = await mkFile(payload, { name: 'hero_old.glb', relPath: 'chars/hero/hero_old.glb' })
    const barrelFile = await mkFile(payload, { name: 'barrel.glb', relPath: 'props/barrel.glb' })
    const alice = await payload.create({ collection: 'profiles', data: { name: `Alice ${Math.random()}` } })
    const v1 = await mkVersion(payload, hero.id, [heroOld.id], { description: 'First pass' })
    const v2 = await mkVersion(payload, hero.id, [heroBody.id])
    const b1 = await mkVersion(payload, barrel.id, [barrelFile.id])
    await model.setReviewStatus(payload, v1.id, 'needs-changes', { note: 'Too many polys', profileId: alice.id })
    await model.setReviewStatus(payload, v1.id, 'approved', { note: 'Fixed, thanks', profileId: alice.id })
    await model.setReviewStatus(payload, v2.id, 'needs-changes', { note: 'Shoulders are too wide' })
    await model.publishFile(payload, { versionId: v1.id, fileId: heroOld.id })
    await model.publishFile(payload, { versionId: v2.id, fileId: heroBody.id })
    await payload.update({ collection: 'files', id: heroBody.id, data: { checksum: `sha256:${'e'.repeat(64)}` } }) // changed since publish
    return { hero, barrel, v1, v2, b1, alice, heroBody }
  }

  it('lists assets A to Z (case-insensitive) and versions newest first, with the status as a word', async () => {
    const { v1, v2, b1 } = await library()
    const md = await summary([v1.id, v2.id, b1.id])
    expect(md.startsWith('# Review summary\n')).toBe(true)
    expect(md).toContain('Generated 2026-11-24 10:30 UTC for 3 versions.')
    const lines = md.split('\n')
    const heads = lines.filter((l) => /^#{2,3} /.test(l))
    expect(heads).toEqual(['## barrel (character)', '### Version 1: Pending', '## Hero (character)', '### Version 2: Needs changes', '### Version 1: Approved'])
  })

  it('includes the latest note, the dated history with profile names, and published outputs with the changed flag', async () => {
    const { v1, v2, alice } = await library()
    const md = await summary([v1.id, v2.id])
    expect(md).toContain('Description: First pass')
    expect(md).toContain('Latest note: Fixed, thanks')
    expect(md).toContain('Latest note: Shoulders are too wide')
    // newest first, dated, by whom, with the note
    const history = md.slice(md.lastIndexOf('History (newest first):')) // version 1's block (it comes last: newest version first)
    expect(history.indexOf('Approved')).toBeLessThan(history.indexOf('Needs changes'))
    expect(md).toMatch(/- \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC, Approved by Alice[^\n]*: Fixed, thanks/)
    expect(md).toContain(`by ${model.escapeMarkdown(alice.name)}`)
    // published outputs: unchanged and changed
    expect(md).toMatch(/Published outputs:\n- hero\\_old\.glb \(chars\/hero\/hero\\_old\.glb\)\n/)
    expect(md).toMatch(/- hero\\_body\.glb \(chars\/hero\/hero\\_body\.glb\) \*\*changed since publish\*\*/)
    expect(md).not.toMatch(/hero\\_old\.glb[^\n]*changed since publish/)
  })

  it('leaves out history and notes when they are not asked for', async () => {
    const { v1, v2 } = await library()
    const bare = await summary([v1.id, v2.id], { includeHistory: false, includeNotes: false })
    expect(bare).not.toContain('History')
    expect(bare).not.toContain('Latest note')
    expect(bare).not.toContain('Too many polys')
    expect(bare).toContain('### Version 1: Approved') // status still there
    const notesOnly = await summary([v1.id, v2.id], { includeHistory: false, includeNotes: true })
    expect(notesOnly).toContain('Latest note: Fixed, thanks')
    expect(notesOnly).not.toContain('History')
    const historyOnly = await summary([v1.id, v2.id], { includeHistory: true, includeNotes: false })
    expect(historyOnly).toContain('History (newest first):')
    expect(historyOnly).not.toContain('Fixed, thanks')
  })

  it('an empty selection, unknown ids, duplicates and junk are handled', async () => {
    const { v1 } = await library()
    expect(await summary([])).toContain('for 0 versions.')
    const md = await summary([v1.id, String(v1.id), 999999, 'abc', '1e3'])
    expect(md).toContain('for 1 version.')
    expect(md).toContain('1 requested version was not found.')
  })
})

describe('buildReviewSummary escaping and paths', () => {
  const NASTY_NOTE = '# Big heading <script>alert(1)</script> | col `tick` [x](javascript:alert(1))\n- bullet\n<img src=x onerror=alert(1)>'
  async function nasty() {
    const asset = await mkAsset(payload, '<b>Evil</b> # asset | name `x`')
    const file = await mkFile(payload, { name: '- strange | <name>`.glb', relPath: 'dir/- strange | <name>`.glb' })
    const profile = await payload.create({ collection: 'profiles', data: { name: `<i>Mallory</i> | ${Math.random()}` } })
    const v = await mkVersion(payload, asset.id, [file.id], { description: '# <script>desc</script>' })
    await model.setReviewStatus(payload, v.id, 'needs-changes', { note: NASTY_NOTE, profileId: profile.id })
    await model.publishFile(payload, { versionId: v.id, fileId: file.id, note: '<u>published</u>' })
    return { v, asset, file, profile }
  }

  it('no raw HTML anywhere, pipes and backticks are escaped, and a leading # or - cannot start a block', async () => {
    const { v } = await nasty()
    const md = await summary([v.id])
    expect(md).not.toMatch(/[<>]/) // not one raw angle bracket
    expect(md).not.toContain('<script')
    expect(md).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    // every pipe and backtick that came from the user is escaped
    for (const m of md.matchAll(/[|`]/g)) expect(md[m.index! - 1], `unescaped ${m[0]} at ${m.index}`).toBe('\\')
    // the note's own "# Big heading" and "- bullet" are text inside one line, not structure
    expect(md).toContain('Latest note: \\# Big heading')
    const lines = md.split('\n')
    expect(lines.filter((l) => l.startsWith('#')).length).toBe(3) // title, one asset, one version: nothing else
    expect(lines.some((l) => /^- bullet/.test(l))).toBe(false)
    expect(lines.some((l) => /^[#]{1,6}\s*Big/.test(l))).toBe(false)
    // a file name that starts with "- " cannot make a fake bullet
    expect(lines.some((l) => l.startsWith('- \\- strange'))).toBe(true)
    expect(lines.filter((l) => l.startsWith('- ')).length).toBe(2) // the published output and the one history row
  })

  it('shows only root-relative paths, never an absolute one', async () => {
    const asset = await mkAsset(payload, 'Paths')
    const rel = await mkFile(payload, { name: 'ok.glb', relPath: 'chars/ok.glb' })
    const abs1 = await mkFile(payload, { name: 'abs1.glb', relPath: 'C:/Users/me/secret/abs1.glb' })
    const abs2 = await mkFile(payload, { name: 'abs2.glb', relPath: '/home/me/secret/abs2.glb' })
    const abs3 = await mkFile(payload, { name: 'abs3.glb', relPath: '\\\\server\\share\\abs3.glb' })
    const v = await mkVersion(payload, asset.id, [rel.id, abs1.id, abs2.id, abs3.id])
    for (const f of [rel, abs1, abs2, abs3]) await model.publishFile(payload, { versionId: v.id, fileId: f.id })
    const md = await summary([v.id])
    expect(md).toContain('ok.glb (chars/ok.glb)')
    for (const name of ['abs1.glb', 'abs2.glb', 'abs3.glb']) expect(md).toContain(`- ${name}`)
    for (const bad of ['C:/', 'Users/me', 'secret', '/home', '\\\\server', 'share']) expect(md.includes(bad), bad).toBe(false)
  })
})

describe('buildReviewSummary limits and batching', () => {
  it('refuses more than 2,000 versions with a typed error, and asks the database nothing', async () => {
    const ids = Array.from({ length: 2001 }, (_, i) => i + 1)
    const { result, finds } = await countFinds(payload, async () => {
      try {
        await model.buildReviewSummary(payload, ids, {})
        return null
      } catch (e) {
        return e
      }
    })
    expect(result).toBeInstanceOf(model.ExportLimitError)
    expect((result as InstanceType<typeof model.ExportLimitError>).code).toBe('too-many-versions')
    expect((result as Error).message).toMatch(/at most 2000/)
    expect(finds).toEqual({})
  })

  it('accepts exactly 2,000, counting distinct ids only', async () => {
    const ids = Array.from({ length: 2000 }, (_, i) => 900000 + i)
    expect(await model.buildReviewSummary(payload, ids, { now: NOW })).toContain('2000 requested versions were not found.')
    const dup = [...ids, ...ids, ...ids] // 6,000 entries, 2,000 distinct
    expect(await model.buildReviewSummary(payload, dup, { now: NOW })).toContain('for 0 versions.')
    expect(model.MAX_EXPORT_VERSIONS).toBe(2000)
  })

  it('does a fixed number of queries per 400 versions, and handles 2,000 real versions quickly', async () => {
    const client = (payload.db as unknown as { client: Client }).client
    const asset = await mkAsset(payload, 'Bulk')
    const file = await mkFile(payload)
    const now = new Date().toISOString()
    const N = 2000
    const stmts = Array.from({ length: N }, (_, i) => ({
      sql: 'insert into versions (asset_id, number, review_status, updated_at, created_at) values (?,?,?,?,?)',
      args: [asset.id as number, 1000 + i, i % 3 === 0 ? 'approved' : 'pending', now, now] as never,
    }))
    for (let i = 0; i < N; i += 500) await client.batch(stmts.slice(i, i + 500), 'write')
    const ids = (await client.execute({ sql: 'select id from versions where asset_id = ? order by id', args: [asset.id as number] })).rows.map((r) => Number(r.id))
    expect(ids).toHaveLength(N)
    const reviews = ids.flatMap((id) => [
      { sql: 'insert into version_reviews (version_id, status, note, at, updated_at, created_at) values (?,?,?,?,?,?)', args: [id, 'needs-changes', `note ${id}`, now, now, now] as never },
      { sql: 'insert into version_reviews (version_id, status, note, at, updated_at, created_at) values (?,?,?,?,?,?)', args: [id, 'approved', `fixed ${id}`, now, now, now] as never },
    ])
    for (let i = 0; i < reviews.length; i += 500) await client.batch(reviews.slice(i, i + 500), 'write')
    void file

    const t = performance.now()
    const { result: md, finds } = await countFinds(payload, () => model.buildReviewSummary(payload, ids, { includeHistory: true, includeNotes: true, now: NOW }))
    const ms = performance.now() - t
    const chunks = Math.ceil(N / 400) // 5
    expect(finds.versions).toBe(chunks)
    expect(finds['version-reviews']).toBe(chunks)
    expect(finds.publishes).toBe(chunks)
    expect(finds.notes).toBe(chunks)
    expect(finds.assets).toBe(1)
    expect(Object.values(finds).reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(chunks * 4 + 2)
    expect(md).toContain(`for ${N} versions.`)
    expect((md.match(/^### Version /gm) ?? []).length).toBe(N)
    expect(ms).toBeLessThan(5000)
  }, 120_000)
})
