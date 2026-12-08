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
    expect(ok('due', 'is', 'today')).toBe(true)
    expect(ok('due', 'is-not', 'next-7-days')).toBe(true)
    expect(ok('due', 'is', 'soon')).toBe(true)
    expect(ok('due', 'is-not', 'soon')).toBe(true)
    expect(ok('due', 'contains', 'soon')).toBe(false)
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

describe('due soon', () => {
  it('is today through today + 6, the days of the home page count, and is-not is its complement', () => {
    const today = '2026-12-31'
    const t = (dueDate: string | null) => ({ id: 1, title: 'x', descriptionText: '', status: 'todo', priority: 'none', dueDate, milestone: null, asset: null, version: null, versionAsset: null, assignees: [], labels: [], files: [] })
    const is = (dueDate: string | null) => F.matchesTask({ mode: 'all', clauses: [{ field: 'due', op: 'is', value: 'soon' }] }, t(dueDate), { today, me: null })
    const isNot = (dueDate: string | null) => F.matchesTask({ mode: 'all', clauses: [{ field: 'due', op: 'is-not', value: 'soon' }] }, t(dueDate), { today, me: null })
    // Across a year end: yesterday, today, today + 6, today + 7, today + 8, no date.
    const days = ['2026-12-30', today, '2027-01-06', '2027-01-07', '2027-01-08', null]
    expect(days.map(is)).toEqual([false, true, true, false, false, false])
    expect(days.map(isNot)).toEqual([true, false, false, true, true, true])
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
    const exactOnly = ['assignee', 'label', 'milestone', 'due', 'linked', 'sync'].includes(field)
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
        value = r.pick(['overdue', 'today', 'this-week', 'soon', 'next-7-days', 'none', TODAY, '2026-06-21', '2026-06-22'])
        break
      case 'linked':
        value = r.pick([`asset:${r.pick(assets)}`, `version:${r.pick(versions)}`, `file:${r.pick(files)}`])
        break
      case 'sync':
        value = r.pick(F.TASK_SYNC_VALUES)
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

  it('narrows results when search is paired with mode "any" and agrees with the reference', async () => {
    const facts = await Q.loadTaskFacts(payload, project)
    const anyBase = F.parseTaskFilter({
      mode: 'any',
      clauses: [
        { field: 'status', op: 'is', value: 'todo' },
        { field: 'status', op: 'is', value: 'blocked' },
      ],
    })
    const anyIds = await sqlIds(anyBase, null)
    expect(anyIds.length).toBeGreaterThan(0)

    for (const needle of ['rg', 'rig', 'ÉCL', 'notes', 'zz']) {
      const narrowed = F.parseTaskFilter({ ...anyBase, search: needle })
      const want = facts.filter((t) => F.matchesTask(narrowed, t, { today: TODAY, me: null })).map((t) => t.id)
      const got = await sqlIds(narrowed, null)
      expect(got, `mode=any search=${needle}`).toEqual(want)
      // Search must never widen mode="any" past the matching OR clauses.
      for (const id of got) expect(anyIds).toContain(id)
    }

    const shortPage = await Q.queryTasks(payload, {
      project,
      filter: F.parseTaskFilter({ ...anyBase, search: 'rg' }),
      ctx: { today: TODAY, me: null },
      limit: 50,
    })
    expect(shortPage.titleOnly).toBe(true)
    const longPage = await Q.queryTasks(payload, {
      project,
      filter: F.parseTaskFilter({ ...anyBase, search: 'rig' }),
      ctx: { today: TODAY, me: null },
      limit: 50,
    })
    expect(longPage.titleOnly).toBe(false)
  })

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
          if (by === 'when') bump(F.taskWhen(t, TODAY))
          else if (by === 'project') bump(project)
          else if (by === 'status') bump(t.status)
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

describe('My tasks: every project, When groups and quick counts', () => {
  const TODAY = '2026-12-02'
  let me: number
  let other: number
  let gone: number
  const projects: { id: number; name: string }[] = []
  const ids: Record<string, number> = {}

  beforeAll(async () => {
    const stamp = Date.now()
    for (const name of [`Game ${stamp}`, `Prototype ${stamp}`]) {
      const p = (await payload.create({ collection: 'projects', data: { name } })) as unknown as { id: number }
      projects.push({ id: Number(p.id), name })
    }
    me = Number((await payload.create({ collection: 'profiles', data: { name: `mine me ${stamp}` } })).id)
    other = Number((await payload.create({ collection: 'profiles', data: { name: `mine other ${stamp}` } })).id)
    gone = Number((await payload.create({ collection: 'profiles', data: { name: `mine gone ${stamp}` } })).id)
    const rows: [string, number, string, string | null, number[]][] = [
      ['camera', 0, 'in-progress', '2026-11-28', [me]],
      ['harbour', 1, 'blocked', '2026-12-01', [me, other]],
      ['cliffs', 0, 'in-review', TODAY, [me]],
      ['dodge', 0, 'todo', '2026-12-03', [me]],
      ['level3', 1, 'todo', '2026-12-09', [me]],
      ['rebind', 0, 'backlog', '2026-12-10', [me]],
      ['jump', 1, 'backlog', null, [me]],
      ['shipped', 0, 'done', '2026-11-20', [me]],
      ['someone', 0, 'todo', TODAY, [other]],
      ['theirs', 1, 'in-progress', '2026-11-30', [gone]],
    ]
    for (const [title, p, status, dueDate, assignees] of rows) {
      ids[title] = Number((await payload.create({ collection: 'tasks', data: { project: projects[p]!.id, title, status, dueDate, assignees } as never })).id)
    }
  }, 60_000)

  const mine = { mode: 'all' as const, clauses: [{ field: 'assignee' as const, op: 'is' as const, value: 'me' }] }
  /** Only this block's projects: other blocks' tasks share the database. */
  const ours = <R extends { project: number }>(rows: R[]): R[] => rows.filter((r) => projects.some((p) => p.id === r.project))

  it('reads every project with the project on each row, or one project when narrowed', async () => {
    const all = await Q.queryTasks(payload, { project: null, filter: mine, ctx: { today: TODAY, me }, sort: 'due', limit: 200 })
    const got = ours(all.rows)
    expect(got.map((r) => r.title)).toEqual(['shipped', 'camera', 'harbour', 'cliffs', 'dodge', 'level3', 'rebind', 'jump'])
    expect(got.find((r) => r.title === 'level3')).toMatchObject({ project: projects[1]!.id, projectName: projects[1]!.name })
    const one = await Q.queryTasks(payload, { project: projects[1]!.id, filter: mine, ctx: { today: TODAY, me }, sort: 'id', limit: 200 })
    expect(one.rows.map((r) => r.title)).toEqual(['harbour', 'level3', 'jump'])
    expect(one.total).toBe(3)
  })

  it('groups by When once per task, in the fixed order', async () => {
    const q = { project: projects[0]!.id, filter: mine, ctx: { today: TODAY, me } }
    expect(await Q.groupCounts(payload, q, 'when')).toEqual([
      { key: 'overdue', count: 1 },
      { key: 'today', count: 1 },
      { key: 'next-7-days', count: 1 },
      { key: 'later', count: 1 },
      { key: 'earlier', count: 1 },
    ])
    const both = await Q.groupCounts(payload, { ...q, project: projects[1]!.id }, 'when')
    // Dec 9 is today + 7: still the next 7 days, as in the design.
    expect(both).toEqual([
      { key: 'overdue', count: 1 },
      { key: 'next-7-days', count: 1 },
      { key: 'none', count: 1 },
    ])
    expect(F.taskWhen({ dueDate: '2026-12-10', status: 'todo' }, TODAY)).toBe('later')
    expect(F.taskWhen({ dueDate: '2026-11-01', status: 'cancelled' }, TODAY)).toBe('earlier')
    const byProject = await Q.groupCounts(payload, { ...q, project: projects[1]!.id }, 'project')
    expect(byProject).toEqual([{ key: projects[1]!.id, count: 3 }])
  })

  it('counts the quick chips as the filter each one adds would show', async () => {
    for (const project of projects.map((p) => p.id)) {
      const ctx = { today: TODAY, me }
      const page = await Q.queryTasks(payload, { project, filter: mine, ctx, limit: 1, quick: true })
      const count = async (clause: { field: 'due' | 'status'; value: string }) =>
        (await Q.queryTasks(payload, { project, filter: { mode: 'all', clauses: [...mine.clauses, { ...clause, op: 'is' }] }, ctx, limit: 1 })).total
      expect(page.quick).toEqual({
        overdue: await count({ field: 'due', value: 'overdue' }),
        today: await count({ field: 'due', value: 'today' }),
        next7Days: await count({ field: 'due', value: 'next-7-days' }),
        inProgress: await count({ field: 'status', value: 'in-progress' }),
        inReview: await count({ field: 'status', value: 'in-review' }),
        blocked: await count({ field: 'status', value: 'blocked' }),
      })
    }
    const g = await Q.queryTasks(payload, { project: projects[0]!.id, filter: mine, ctx: { today: TODAY, me }, limit: 1, quick: true })
    expect(g.quick).toEqual({ overdue: 1, today: 1, next7Days: 1, inProgress: 1, inReview: 1, blocked: 0 })
    expect((await Q.queryTasks(payload, { project: projects[0]!.id, filter: mine, ctx: { today: TODAY, me }, limit: 1 })).quick).toBeUndefined()
  })

  it('opens each home-page count as a My tasks link that lists exactly those tasks', async () => {
    const { mineHref, readTaskFilter } = await import('@/prefs/filterState')
    const links = {
      overdue: mineHref([{ field: 'due', op: 'is', value: 'overdue' }]),
      dueSoon: mineHref([{ field: 'due', op: 'is', value: 'soon' }]),
      blocked: mineHref([{ field: 'status', op: 'is', value: 'blocked' }]),
      open: mineHref(),
    }
    for (const project of projects.map((p) => p.id)) {
      const buckets = await Q.myTasks(payload, me, TODAY, project)
      for (const [key, href] of Object.entries(links) as [keyof typeof links, string][]) {
        const filter = F.parseTaskFilter(readTaskFilter(new URL(href, 'http://x').searchParams))
        const page = await Q.queryTasks(payload, { project, filter, ctx: { today: TODAY, me }, sort: 'id', limit: 200 })
        expect(page.total, `${key} in project ${project}`).toBe(buckets[key].count)
        expect(page.rows.map((r) => r.id).sort(), `${key} in project ${project}`).toEqual(buckets[key].tasks.map((t) => t.id).sort())
      }
    }
    // Due soon is today (cliffs) to today + 6 (dodge): not yesterday (harbour), not today + 7 (level3), not done work.
    const soon = await Q.myTasks(payload, me, TODAY, projects[0]!.id)
    expect(soon.dueSoon.tasks.map((t) => t.title)).toEqual(['cliffs', 'dodge'])
    expect((await Q.myTasks(payload, me, TODAY, projects[1]!.id)).dueSoon.count).toBe(0)
  })

  it('sorts by project name across projects', async () => {
    const page = await Q.queryTasks(payload, { project: null, filter: mine, ctx: { today: TODAY, me }, sort: 'project', limit: 200 })
    const names = ours(page.rows).map((r) => r.projectName)
    expect(names).toEqual([...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())))
  })

  it('never matches a deleted profile', async () => {
    const { removeProfile } = await import('@/profiles/remove')
    const before = await Q.queryTasks(payload, { project: null, filter: { mode: 'all', clauses: [{ field: 'assignee', op: 'is', value: String(gone) }] }, ctx: { today: TODAY, me }, limit: 200 })
    expect(before.rows.map((r) => r.id)).toEqual([ids.theirs])
    expect(await removeProfile(payload, gone, me)).toEqual({ ok: true })
    for (const filter of [
      { mode: 'all' as const, clauses: [{ field: 'assignee' as const, op: 'is' as const, value: String(gone) }] },
      mine,
    ]) {
      const after = await Q.queryTasks(payload, { project: null, filter, ctx: { today: TODAY, me: filter === mine ? gone : me }, limit: 200 })
      expect(ours(after.rows)).toEqual([])
    }
  })
})
