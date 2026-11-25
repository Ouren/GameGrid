/**
 * The task filter (docs/contracts/tasks-t1.md §2, decision F): the schema, and the SQL compile
 * against the reference evaluator on a random corpus (300+ random filters), plus keyset paging and
 * group counts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { boot, mkAsset, mkFiles, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-tasks-filter-')
let payload: Payload
let F: typeof import('@/tasks/taskFilter')
let Q: typeof import('@/tasks/query')
beforeAll(async () => {
  payload = await boot()
  F = await import('@/tasks/taskFilter')
  Q = await import('@/tasks/query')
})
afterAll(async () => {
  await payload?.destroy?.()
})

/** A small seeded random generator, so a failure can be replayed. */
function rng(seed: number) {
  let s = seed >>> 0
  const next = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
  return { next, int: (n: number) => Math.floor(next() * n), pick: <T>(a: readonly T[]): T => a[Math.floor(next() * a.length)] }
}

describe('taskFilterSchema', () => {
  it('accepts every field with valid values and refuses the rest', () => {
    const ok = (field: string, op: string, value: string) => F.taskFilterGroupSchema.safeParse({ mode: 'all', clauses: [{ field, op, value }] }).success
    expect(ok('status', 'is', 'blocked')).toBe(true)
    expect(ok('status', 'is', 'later')).toBe(false)
    expect(ok('status', 'contains', 'prog')).toBe(true)
    expect(ok('priority', 'is-not', 'urgent')).toBe(true)
    expect(ok('assignee', 'is', 'me')).toBe(true)
    expect(ok('assignee', 'is', '12')).toBe(true)
    expect(ok('assignee', 'contains', '12')).toBe(false)
    expect(ok('assignee', 'is', 'bob')).toBe(false)
    expect(ok('label', 'is', 'none')).toBe(true)
    expect(ok('milestone', 'is', '0')).toBe(false)
    expect(ok('due', 'is', 'overdue')).toBe(true)
    expect(ok('due', 'is', '2026-02-29')).toBe(false)
    expect(ok('due', 'is', '2028-02-29')).toBe(true)
    expect(ok('linked', 'is', 'file:3')).toBe(true)
    expect(ok('linked', 'is', 'task:3')).toBe(false)
    expect(ok('text', 'contains', 'rig')).toBe(true)
    expect(ok('owner', 'is', 'x')).toBe(false)
    // Half an emoji is not text: JS and SQLite would compare it differently.
    expect(ok('text', 'contains', '\ud83d')).toBe(false)
    expect(ok('text', 'contains', '\ude00x')).toBe(false)
    expect(ok('text', 'contains', '😀')).toBe(true)
    expect(F.taskFilterGroupSchema.safeParse({ mode: 'all', clauses: [{ field: 'text', op: 'contains', value: 'x', extra: 1 }] }).success).toBe(false)
    expect(() => F.parseTaskFilter({ mode: 'all', clauses: Array.from({ length: 21 }, () => ({ field: 'text', op: 'contains', value: 'a' })) })).toThrow(F.TaskFilterLimitError)
  })
})

describe('SQL compile vs reference evaluator', () => {
  const TODAY = '2026-06-15'
  let project: number
  const profiles: number[] = []
  const labels: number[] = []
  const milestones: number[] = []
  const assets: number[] = []
  const versions: number[] = []
  let files: number[] = []
  const WORDS = ['Rig', 'rig', 'Shader', 'ÉCLAIR', 'éclair', 'Walk cycle', 'UV', 'normal map', 'lod', 'Boss']

  beforeAll(async () => {
    const r = rng(7)
    const p = (await payload.create({ collection: 'projects', data: { name: `filter-corpus-${Date.now()}` } })) as unknown as { id: number }
    project = p.id
    for (let i = 0; i < 4; i++) profiles.push(Number((await payload.create({ collection: 'profiles', data: { name: `fp ${i} ${Date.now()}` } })).id))
    for (let i = 0; i < 4; i++) labels.push(Number((await payload.create({ collection: 'task-labels', data: { project, name: `L${i}`, color: '#112233' } } as never)).id))
    for (let i = 0; i < 3; i++) milestones.push(Number((await payload.create({ collection: 'milestones', data: { project, title: `M${i}` } } as never)).id))
    // Assets in the corpus project (mkAsset makes its own project; the link filter does not care).
    for (let i = 0; i < 2; i++) {
      const a = await mkAsset(payload, `fa${i}`)
      assets.push(Number(a.id))
      const f = await mkFiles(payload, 1)
      versions.push(Number((await mkVersion(payload, a.id, [f[0].id])).id))
    }
    files = (await mkFiles(payload, 3)).map((f) => Number(f.id))
    const days = [null, '2026-06-13', '2026-06-14', TODAY, '2026-06-16', '2026-06-21', '2026-06-22', '2026-07-01']
    for (let i = 0; i < 140; i++) {
      const some = <T>(a: T[], max: number) => a.filter(() => r.next() < max / a.length).slice(0, max)
      const text = `${r.pick(WORDS)} ${r.pick(WORDS)} ${i}`
      await payload.create({
        collection: 'tasks',
        data: {
          project,
          title: text,
          status: r.pick(['todo', 'in-progress', 'blocked', 'done']),
          priority: r.pick(['none', 'low', 'medium', 'high', 'urgent']),
          dueDate: r.pick(days),
          milestone: r.next() < 0.3 ? null : r.pick(milestones),
          assignees: some(profiles, 2),
          labels: some(labels, 2),
          files: some(files, 2),
          asset: r.next() < 0.5 ? null : r.pick(assets),
          version: r.next() < 0.6 ? null : r.pick(versions),
          ...(r.next() < 0.5 ? { description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${r.pick(WORDS)} notes` }] }] } } : {}),
        } as never,
      })
    }
  }, 120_000)

  const randomClause = (r: ReturnType<typeof rng>) => {
    const field = r.pick(F.TASK_FILTER_FIELDS)
    const exactOnly = ['assignee', 'label', 'milestone', 'due', 'linked'].includes(field)
    const op = exactOnly ? r.pick(['is', 'is-not'] as const) : r.pick(['is', 'is-not', 'contains', 'not-contains'] as const)
    const exact = op === 'is' || op === 'is-not'
    let value: string
    switch (field) {
      case 'status':
        value = exact ? r.pick(['todo', 'in-progress', 'blocked', 'done']) : r.pick(['o', 'PROG', 'ne', 'x'])
        break
      case 'priority':
        value = exact ? r.pick(['none', 'low', 'medium', 'high', 'urgent']) : r.pick(['i', 'URG', 'w'])
        break
      case 'assignee':
        value = r.pick(['me', 'none', String(r.pick(profiles)), '999999'])
        break
      case 'label':
        value = r.pick(['none', String(r.pick(labels))])
        break
      case 'milestone':
        value = r.pick(['none', String(r.pick(milestones))])
        break
      case 'due':
        value = r.pick(['overdue', 'this-week', 'none', TODAY, '2026-06-21', '2026-06-22'])
        break
      case 'linked':
        value = r.pick([`asset:${r.pick(assets)}`, `version:${r.pick(versions)}`, `file:${r.pick(files)}`])
        break
      default:
        value = exact ? r.pick(['rig rig 3', 'Boss UV 12']) : r.pick(['rig', 'RIG', 'éclair', 'ÉCLAIR', 'notes', 'map', 'zz'])
    }
    return { field, op, value }
  }

  async function sqlIds(filter: import('@/tasks/taskFilter').TaskFilterGroup, me: number | null): Promise<number[]> {
    const out: number[] = []
    let cursor: import('@/tasks/query').TaskCursor | null = null
    for (;;) {
      const page = await Q.queryTasks(payload, { project, filter, ctx: { today: TODAY, me }, sort: 'id', limit: 200, cursor })
      out.push(...page.rows.map((x) => x.id))
      if (!page.nextCursor) return out.sort((a, b) => a - b)
      cursor = Q.decodeCursor(page.nextCursor)
    }
  }

  it('agrees with the reference on 320 random filters', async () => {
    const facts = await Q.loadTaskFacts(payload, project)
    expect(facts).toHaveLength(140)
    const r = rng(42)
    for (let i = 0; i < 320; i++) {
      const group = F.parseTaskFilter({ mode: r.pick(['all', 'any']), clauses: Array.from({ length: r.int(4) }, () => randomClause(r)) })
      const me = r.next() < 0.8 ? r.pick(profiles) : null
      const want = facts.filter((t) => F.matchesTask(group, t, { today: TODAY, me })).map((t) => t.id)
      const got = await sqlIds(group, me)
      expect(got, `filter #${i}: ${JSON.stringify(group)} me=${me}`).toEqual(want)
    }
  }, 120_000)

  it('counts groups exactly like the reference', async () => {
    const facts = await Q.loadTaskFacts(payload, project)
    const r = rng(9)
    for (let i = 0; i < 25; i++) {
      const group = F.parseTaskFilter({ mode: 'all', clauses: Array.from({ length: r.int(3) }, () => randomClause(r)) })
      const ctx = { today: TODAY, me: profiles[0] }
      const shown = facts.filter((t) => F.matchesTask(group, t, ctx))
      for (const by of Q.TASK_GROUPS) {
        const want = new Map<string | number | null, number>()
        const bump = (k: string | number | null) => want.set(k, (want.get(k) ?? 0) + 1)
        for (const t of shown) {
          if (by === 'status') bump(t.status)
          else if (by === 'priority') bump(t.priority)
          else if (by === 'milestone') bump(t.milestone)
          else {
            const list = by === 'assignee' ? t.assignees : t.labels
            if (!list.length) bump(null)
            for (const k of list) bump(k)
          }
        }
        const got = await Q.groupCounts(payload, { project, filter: group, ctx }, by)
        expect(new Map(got.map((g) => [g.key, g.count])), `${by} for ${JSON.stringify(group)}`).toEqual(want)
        // queryTasks counts the same groups from its one scan, in the same order.
        const page = await Q.queryTasks(payload, { project, filter: group, ctx, group: by, limit: 1 })
        expect(page.groups, `queryTasks ${by}`).toEqual(got)
        expect(page.total).toBe(shown.length)
      }
    }
  }, 120_000)

  it('pages through every sort, both ways, with no gaps and no duplicates', async () => {
    const all = { mode: 'all' as const, clauses: [] }
    for (const sort of Q.TASK_SORTS) {
      for (const desc of [false, true]) {
        const seen: number[] = []
        let cursor: import('@/tasks/query').TaskCursor | null = null
        for (let guard = 0; guard < 100; guard++) {
          const page = await Q.queryTasks(payload, { project, filter: all, ctx: { today: TODAY, me: null }, sort, desc, limit: 9, cursor })
          seen.push(...page.rows.map((x) => x.id))
          if (!page.nextCursor) break
          cursor = Q.decodeCursor(page.nextCursor)
        }
        expect(new Set(seen).size, `${sort} ${desc ? 'desc' : 'asc'}`).toBe(seen.length)
        expect(seen.length).toBe(140)
      }
    }
  }, 60_000)

  it('linked asset:<id> covers the asset and its versions; version:<id> stays exact', async () => {
    const facts = await Q.loadTaskFacts(payload, project)
    const [a0] = assets
    const [v0] = versions // a version of a0 (built in beforeAll)
    const viaVersionOnly = facts.filter((t) => t.asset !== a0 && t.version === v0)
    expect(viaVersionOnly.length).toBeGreaterThan(0)
    const byAsset = await sqlIds(F.parseTaskFilter({ mode: 'all', clauses: [{ field: 'linked', op: 'is', value: `asset:${a0}` }] }), null)
    for (const t of viaVersionOnly) expect(byAsset).toContain(t.id)
    expect(byAsset).toEqual(facts.filter((t) => t.asset === a0 || t.versionAsset === a0).map((t) => t.id))
    const byVersion = await sqlIds(F.parseTaskFilter({ mode: 'all', clauses: [{ field: 'linked', op: 'is', value: `version:${v0}` }] }), null)
    expect(byVersion).toEqual(facts.filter((t) => t.version === v0).map((t) => t.id))
    const notAsset = await sqlIds(F.parseTaskFilter({ mode: 'all', clauses: [{ field: 'linked', op: 'is-not', value: `asset:${a0}` }] }), null)
    expect(notAsset.length + byAsset.length).toBe(facts.length)
  })

  it('text search agrees with the reference for 1, 2 and 3+ characters, mid-word, Unicode and quotes', async () => {
    const facts = await Q.loadTaskFacts(payload, project)
    const needles = ['r', 'R', 'ig', 'UV', 'rig', 'ade', 'hader', 'k cy', 'map 1', 'ÉCL', 'écl', 'cla', 'clair', 'lod', 'oss', '"x', 'a"b', "it's", '%', '_', '1', '12', '139', 'zzz', 'notes']
    for (const value of needles) {
      for (const op of ['contains', 'not-contains'] as const) {
        const group = F.parseTaskFilter({ mode: 'all', clauses: [{ field: 'text', op, value }] })
        const want = facts.filter((t) => F.matchesTask(group, t, { today: TODAY, me: null })).map((t) => t.id)
        expect(await sqlIds(group, null), `${op} ${JSON.stringify(value)}`).toEqual(want)
      }
    }
    // The pre-filter really is used for 3+ characters, and FTS syntax in the value stays literal.
    expect(Q.ftsQuery('a"b OR c*')).toBe('"a""b OR c*"')
  })

  it('searches titles only for 1-2 characters and says so; 3+ characters reach descriptions', async () => {
    const t = (await payload.create({
      collection: 'tasks',
      data: { project, title: 'Plain title', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'qj marker qjx' }] }] } } as never,
    })) as unknown as { id: number }
    const run = (value: string) => Q.queryTasks(payload, { project, filter: F.parseTaskFilter({ mode: 'all', clauses: [{ field: 'text', op: 'contains', value }] }), ctx: { today: TODAY, me: null }, limit: 200 })
    const short = await run('qj')
    expect(short.titleOnly).toBe(true)
    expect(short.rows.map((r) => r.id)).not.toContain(t.id)
    const long = await run('qjx')
    expect(long.titleOnly).toBe(false)
    expect(long.rows.map((r) => r.id)).toEqual([t.id])
    expect((await run('ti')).rows.map((r) => r.id)).toContain(t.id) // in the title
    await payload.delete({ collection: 'tasks', id: t.id })
  })

  it('caps counts under a text filter (lower bounds, capped: true); the page stays exact', async () => {
    const facts = await Q.loadTaskFacts(payload, project)
    const group = F.parseTaskFilter({ mode: 'all', clauses: [{ field: 'text', op: 'not-contains', value: 'zzz' }] })
    const ctx = { today: TODAY, me: null }
    const want = facts.filter((t) => F.matchesTask(group, t, ctx))
    const capped = await Q.queryTasks(payload, { project, filter: group, ctx, sort: 'id', limit: 7, group: 'status', countCap: 10 })
    expect(capped).toMatchObject({ capped: true, total: 10 })
    expect(capped.groups?.reduce((s, g) => s + g.count, 0)).toBe(10)
    expect(capped.rows.map((r) => r.id)).toEqual(want.slice(0, 7).map((t) => t.id))
    const uncapped = await Q.queryTasks(payload, { project, filter: group, ctx, limit: 7, group: 'status' })
    expect(uncapped).toMatchObject({ capped: false, total: want.length })
    // Non-text filters are never capped, even with a tiny cap.
    const plain = await Q.queryTasks(payload, { project, filter: { mode: 'all', clauses: [] }, ctx, limit: 1, countCap: 3 })
    expect(plain).toMatchObject({ capped: false, total: facts.length })
  })

  it('keeps the search index in step with edits and deletes', async () => {
    const find = async (value: string) => sqlIds(F.parseTaskFilter({ mode: 'all', clauses: [{ field: 'text', op: 'contains', value }] }), null)
    const t = (await payload.create({ collection: 'tasks', data: { project, title: 'Quixotic sprite' } as never })) as unknown as { id: number }
    expect(await find('xotic')).toEqual([t.id])
    await payload.update({ collection: 'tasks', id: t.id, data: { title: 'Plain', description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'zebra crossing' }] }] } } as never })
    expect(await find('xotic')).toEqual([])
    expect(await find('ebra cr')).toEqual([t.id])
    await payload.delete({ collection: 'tasks', id: t.id })
    expect(await find('ebra cr')).toEqual([])
    // The deleted newest row id comes back for the next task: it must not inherit the old text.
    const next = (await payload.create({ collection: 'tasks', data: { project, title: 'Fresh start' } as never })) as unknown as { id: number }
    expect(await find('ebra')).toEqual([])
    expect(await find('resh st')).toEqual([next.id])
    await payload.delete({ collection: 'tasks', id: next.id })
  })

  it('reads early years as written (0001-0099 are not 1901-1999)', async () => {
    const D = await import('@/tasks/dates')
    expect(D.isYmd('0099-12-31')).toBe(true)
    expect(D.isYmd('0000-02-29')).toBe(true) // year 0 is a leap year in the proleptic calendar
    expect(D.isYmd('0001-02-29')).toBe(false)
    expect(D.addDays('0099-12-31', 1)).toBe('0100-01-01')
    expect(D.addDays('2026-02-28', 1)).toBe('2026-03-01')
  })

  it('rejects a forged cursor', () => {
    expect(Q.decodeCursor('not-base64-json')).toBeNull()
    expect(Q.decodeCursor(Buffer.from('[1]').toString('base64url'))).toBeNull()
    expect(Q.decodeCursor(Buffer.from('[{"a":1},2]').toString('base64url'))).toBeNull()
    expect(Q.decodeCursor(Q.encodeCursor({ v: 'x', id: 3 }))).toEqual({ v: 'x', id: 3 })
  })
})
