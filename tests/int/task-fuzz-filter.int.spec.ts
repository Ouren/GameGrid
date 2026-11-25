/**
 * Gate fuzz for the task filter (docs/contracts/tasks-t1.md, Gate). tasks-filter.int.spec.ts compares
 * SQL with the reference on friendly values; this covers what it leaves out: hostile and LIKE-like
 * text, Unicode, 20-clause groups, damaged input to the parser, and review notes turned into
 * descriptions. Seeded, so a failure replays.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Payload } from 'payload'

import { validateNoteBody } from '@/model/noteBody'
import type { TaskFilterContext, TaskFilterGroup } from '@/tasks/taskFilter'
import { boot, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-task-fuzz-filter-')
let payload: Payload
let F: typeof import('@/tasks/taskFilter')
let Q: typeof import('@/tasks/query')
let V: typeof import('@/tasks/validate')

function rng(seed: number) {
  let s = seed >>> 0
  const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const int = (n: number) => Math.floor(next() * n)
  return { next, int, pick: <T>(a: readonly T[]): T => a[int(a.length)]! }
}
type Rng = ReturnType<typeof rng>

/** Pieces that break LIKE patterns, string building, case folding or text handling. */
const PIECES = [
  '%', '_', "'", '"', '\\', '%%', '\\%', "' OR 1=1 --", "'; DROP TABLE tasks; --", '?', ':1', '$1', '*', '[a]', '.*',
  'ÉCLAIR', 'éclair', 'ß', 'SS', 'İ', 'i', 'I', 'ǅ', 'Σ', 'σ', 'ς', 'K', 'k', 'é', 'é', '漢字', '😀', '👨‍👩‍👧', 'ａ', 'Ａ',
  'rig', 'RIG', 'Rig', ' ', 'a', 'A', 'null', 'none', 'me', '0', '~~~~',
]
const text = (r: Rng, parts: number) => Array.from({ length: 1 + r.int(parts) }, () => r.pick(PIECES)).join('')

const TODAY = '2026-12-29' // this-week crosses a year boundary
const DAYS = [null, '1000-01-01', '2026-12-28', TODAY, '2026-12-31', '2027-01-01', '2027-01-04', '2027-01-05', '2028-02-29', '9999-12-31']

beforeAll(async () => {
  payload = await boot()
  F = await import('@/tasks/taskFilter')
  Q = await import('@/tasks/query')
  V = await import('@/tasks/validate')
}, 120_000)
afterAll(async () => {
  await payload?.destroy?.()
})

describe('SQL and reference agree on hostile text', () => {
  let project: number
  const profiles: number[] = []
  const labels: number[] = []
  const milestones: number[] = []
  const texts: string[] = [] // every title and description, for needles that really occur

  beforeAll(async () => {
    const r = rng(1001)
    const make = async (collection: string, data: object) => Number(((await payload.create({ collection, data } as never)) as unknown as { id: number }).id)
    project = await make('projects', { name: `fuzz-filter-${Date.now()}` })
    for (let i = 0; i < 3; i++) profiles.push(await make('profiles', { name: `ff ${i} ${Date.now()}` }))
    for (let i = 0; i < 3; i++) labels.push(await make('task-labels', { project, name: `F${i}`, color: '#112233' }))
    for (let i = 0; i < 2; i++) milestones.push(await make('milestones', { project, title: `FM${i}` }))
    for (let i = 0; i < 90; i++) {
      const title = `t${text(r, 6)}`.trim().slice(0, 200)
      const lines = Array.from({ length: r.int(4) }, () => text(r, 5))
      const description = lines.length ? V.docFromPlainText(lines.join('\n')) : undefined
      await make('tasks', {
        project,
        title,
        status: r.pick(['todo', 'in-progress', 'blocked', 'done']),
        priority: r.pick(['none', 'low', 'medium', 'high', 'urgent']),
        dueDate: r.pick(DAYS),
        milestone: r.next() < 0.4 ? null : r.pick(milestones),
        assignees: profiles.filter(() => r.next() < 0.3),
        labels: labels.filter(() => r.next() < 0.3),
        ...(description ? { description } : {}),
      })
      texts.push(title, V.descriptionTextOf(description))
    }
  }, 120_000)

  /** A needle: a slice of real text (whole code points, so it often matches) or a hostile mix. */
  const needle = (r: Rng): string => {
    if (r.next() < 0.5) {
      const points = [...r.pick(texts.filter(Boolean))]
      const from = r.int(points.length)
      const slice = points.slice(from, from + 1 + r.int(8)).join('')
      return r.next() < 0.3 ? slice.toUpperCase() : slice
    }
    return text(r, r.next() < 0.05 ? 60 : 3)
  }
  const clipped = (s: string) => [...s].slice(0, 100).join('') || 'a' // 1..200 UTF-16 units, no split pair

  const clause = (r: Rng) => {
    const field = r.next() < 0.5 ? 'text' : r.pick(['status', 'priority', 'assignee', 'label', 'milestone', 'due'] as const)
    const any = field === 'text' || field === 'status' || field === 'priority'
    const op = any ? r.pick(['is', 'is-not', 'contains', 'not-contains'] as const) : r.pick(['is', 'is-not'] as const)
    const exact = op === 'is' || op === 'is-not'
    const bigId = '999999999999999'
    const value =
      field === 'text' ? clipped(needle(r))
      : field === 'status' ? (exact ? r.pick(['todo', 'in-progress', 'blocked', 'done']) : clipped(needle(r)))
      : field === 'priority' ? (exact ? r.pick(['none', 'low', 'medium', 'high', 'urgent']) : clipped(needle(r)))
      : field === 'assignee' ? r.pick(['me', 'none', bigId, ...profiles.map(String)])
      : field === 'label' ? r.pick(['none', bigId, ...labels.map(String)])
      : field === 'milestone' ? r.pick(['none', bigId, ...milestones.map(String)])
      : r.pick(['overdue', 'this-week', 'none', ...DAYS.filter((d): d is string => d !== null)])
    return { field, op, value }
  }

  const sqlIds = async (filter: TaskFilterGroup, ctx: TaskFilterContext) => {
    const out: number[] = []
    let cursor: import('@/tasks/query').TaskCursor | null = null
    do {
      const page: Awaited<ReturnType<typeof Q.queryTasks>> = await Q.queryTasks(payload, { project, filter, ctx, sort: 'id', limit: 200, cursor })
      out.push(...page.rows.map((x) => x.id))
      cursor = page.nextCursor ? Q.decodeCursor(page.nextCursor) : null
    } while (cursor)
    return out.sort((a, b) => a - b)
  }

  /** The ids both sides give; the message names the filter. */
  const agree = async (group: TaskFilterGroup, ctx: TaskFilterContext, facts: Awaited<ReturnType<typeof Q.loadTaskFacts>>, label: string) => {
    const want = facts.filter((t) => F.matchesTask(group, t, ctx)).map((t) => t.id)
    expect(await sqlIds(group, ctx), `${label}: ${JSON.stringify(group)} me=${ctx.me}`).toEqual(want)
    return want.length
  }

  it('600 random filters, 0 to 20 clauses', async () => {
    const facts = await Q.loadTaskFacts(payload, project)
    expect(facts).toHaveLength(90)
    const r = rng(2002)
    let partial = 0
    for (let i = 0; i < 600; i++) {
      const length = r.next() < 0.05 ? 20 : r.int(4)
      const group = F.parseTaskFilter({ mode: r.pick(['all', 'any']), clauses: Array.from({ length }, () => clause(r)) })
      const n = await agree(group, { today: TODAY, me: r.next() < 0.8 ? r.pick(profiles) : null }, facts, `filter #${i}`)
      if (n > 0 && n < facts.length) partial++
    }
    // The comparison means little if nearly every filter matched everything or nothing.
    expect(partial).toBeGreaterThan(200)
    expect(await Q.loadTaskFacts(payload, project)).toEqual(facts) // nothing a value said was executed
  }, 240_000)

  it('every single hostile piece, in all four text operators', async () => {
    const facts = await Q.loadTaskFacts(payload, project)
    for (const value of PIECES) {
      for (const op of ['is', 'is-not', 'contains', 'not-contains'] as const) {
        await agree(F.parseTaskFilter({ mode: 'all', clauses: [{ field: 'text', op, value }] }), { today: TODAY, me: null }, facts, 'piece')
      }
    }
  }, 120_000)

  // Characters a saved view or a request body can carry although nobody types them.
  it.each([
    ['a lone high surrogate', '\ud83d'],
    ['a lone low surrogate', '\ude00'],
    ['a NUL', '\u0000'],
    ['text after a NUL', 'a\u0000zzz-not-there'],
    ['a line break', '\n'],
  ])('%s in a text filter: SQL and reference agree', async (_name, value) => {
    const facts = await Q.loadTaskFacts(payload, project)
    const parsed = F.taskFilterGroupSchema.safeParse({ mode: 'all', clauses: [{ field: 'text', op: 'contains', value }] })
    if (parsed.success) await agree(parsed.data, { today: TODAY, me: null }, facts, 'odd character')
  })
})

describe('parseTaskFilter on damaged input', () => {
  const JUNK: unknown[] = [undefined, null, 0, -1, 1.5, NaN, '', 'x', 'all', 'is', 'text', true, [], [null], {}, { length: 99 }, 'a'.repeat(201), '__proto__', 'constructor', 'toString', '1e3', '01', ' 1', '1 ', 'file:0', 'file:1:2', 'asset:-1', '2026-13-01', '2026-1-1', 'ME', 'None']

  it('3000 damaged groups: a result that obeys the limits, ZodError or TaskFilterLimitError', () => {
    const r = rng(3003)
    let accepted = 0
    for (let i = 0; i < 3000; i++) {
      const c: Record<string, unknown> = { field: r.pick(F.TASK_FILTER_FIELDS), op: r.pick(['is', 'is-not', 'contains', 'not-contains']), value: r.pick(['todo', 'none', '1', 'file:1', 'overdue']) }
      const group: Record<string, unknown> = { mode: 'all', clauses: Array.from({ length: r.next() < 0.05 ? 21 + r.int(500) : 1 + r.int(3) }, () => ({ ...c })) }
      const target = r.next() < 0.6 ? (group.clauses as Record<string, unknown>[])[0]! : group
      const key = r.pick(target === group ? ['mode', 'clauses', 'extra'] : ['field', 'op', 'value', 'extra'])
      if (r.next() < 0.2) delete target[key]
      else target[key] = r.pick(JUNK)
      const input = r.next() < 0.03 ? r.pick(JUNK) : r.next() < 0.5 ? JSON.parse(JSON.stringify(group) ?? 'null') : group
      try {
        const out = F.parseTaskFilter(input)
        accepted++
        expect(out.clauses.length).toBeLessThanOrEqual(20)
        for (const x of out.clauses) {
          expect(F.TASK_FILTER_FIELDS).toContain(x.field)
          expect(x.value.length).toBeGreaterThan(0)
          expect(x.value.length).toBeLessThanOrEqual(200)
          // Whatever was accepted can be evaluated.
          F.matchesTask(out, { id: 1, title: 't', descriptionText: '', status: 'todo', priority: 'none', dueDate: null, milestone: null, asset: null, version: null, versionAsset: null, assignees: [], labels: [], files: [] }, { today: TODAY, me: null })
        }
      } catch (e) {
        expect(['ZodError', 'TaskFilterLimitError'], `case #${i}: ${(e as Error).message}`).toContain((e as Error).name)
      }
    }
    expect(accepted).toBeGreaterThan(50)
  })
})

describe('a review note turned into a description', () => {
  const BITS = ['\n', '\r\n', '\r', ' ', '\t', '\u0000', '\u0001', '\u007f', '\u0085', ' ', ' ', '﻿', '​', '‮', '\ud83d', '\ude00', '😀', '"', '\\', '<script>', 'javascript:alert(1)', 'a', 'word ', '漢']
  const check = (note: string, label: string) => {
    const doc = V.docFromPlainText(note)
    expect(() => validateNoteBody(doc), label).not.toThrow()
    expect(V.descriptionTextOf(doc).length, label).toBeLessThanOrEqual(20_000)
  }

  it('1500 random notes always give a valid description', () => {
    const r = rng(4004)
    for (let i = 0; i < 1500; i++) {
      const size = r.next() < 0.05 ? 6000 : r.int(80)
      check(Array.from({ length: size }, () => r.pick(BITS)).join(''), `note #${i}`)
    }
  })

  it.each([
    ['empty', ''],
    ['only white space', ' \r\n\t\n  '],
    ['as many lines as a note can hold', 'a\n'.repeat(5000)],
    ['as many control-character lines as a note can hold', '\u0001\n'.repeat(5000)],
    ['one very long line', 'x'.repeat(100_000)],
    ['nothing but characters JSON escapes', '\u0001'.repeat(100_000)],
    ['cut in the middle of an emoji', `${'a'.repeat(3999)}😀`],
  ])('%s', (_name, note) => check(note, _name))
})
