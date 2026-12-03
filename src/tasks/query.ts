/**
 * Task queries in SQL (contract §2-3, decision F): the task filter compiled to one WHERE clause,
 * keyset paging, group counts, quick counts, my tasks and milestone progress. A query covers one
 * project or all of them (My tasks). The database filters and sorts; only
 * ids, sort keys and small group columns of the matches come back, never 20k full rows. Results must equal the reference
 * evaluator in taskFilter.ts (tests compare them on a random corpus). Server only.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { SQL } from 'drizzle-orm'
import type { Payload } from 'payload'

import { pause, rowReader } from '../lib/pagedRows'
import { DUE_SOON_DAYS, MAX_QUERY_LIMIT, MY_TASKS_PER_BUCKET, NEXT_DAYS, TASK_COUNT_CAP, TASK_GROUPS, TASK_SORTS, TASK_WHEN_KEYS, type TaskGroupBy, type TaskSort } from './constants'
import { addDays } from './dates'
import { filterHasTextScan, filterIsTitleOnly, isTitleOnlyText } from './taskFilter'
import type { TaskFacts, TaskFilterClause, TaskFilterContext, TaskFilterGroup } from './taskFilter'

/** Table and column names of the task tables (File IO's migration). Kept in one place. */
const T = {
  tasks: sql.raw('tasks'),
  rels: sql.raw('tasks_rels'),
  milestones: sql.raw('milestones'),
  versions: sql.raw('versions'),
  projects: sql.raw('projects'),
  /** FTS5 trigram over (title, description_text), rowid = tasks.id, kept in step by File IO's triggers. */
  fts: sql.raw('tasks_fts'),
}

const relExists = (path: 'assignees' | 'labels' | 'files', column: 'profiles_id' | 'task_labels_id' | 'files_id', id: number | null): SQL =>
  id === null
    ? sql`EXISTS (SELECT 1 FROM ${T.rels} r WHERE r.parent_id = t.id AND r.path = ${path})`
    : sql`EXISTS (SELECT 1 FROM ${T.rels} r WHERE r.parent_id = t.id AND r.path = ${path} AND r.${sql.raw(column)} = ${id})`

/**
 * "contains" as LIKE: SQLite's LIKE ignores case for A-Z only, exactly the reference's asciiLower,
 * and one LIKE scan is cheaper than lower() + instr() over long descriptions. %, _ and \ in the
 * needle are escaped; NUL is refused by the schema (LIKE patterns stop at NUL).
 */
const likePattern = (needle: string) => `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
const lowerHas = (column: SQL, needle: string): SQL => sql`coalesce(${column}, '') LIKE ${likePattern(needle)} ESCAPE '\\'`

/**
 * The FTS5 query for a needle: one quoted string, inner quotes doubled, so no FTS syntax from the
 * user ever reaches the parser. Against the trigram table a quoted string matches any substring.
 */
export const ftsQuery = (needle: string): string => `"${needle.replaceAll('"', '""')}"`

/**
 * Text "contains". 1-2 characters: titles only, a short scan (contract, speed fixes 2). 3+: the
 * trigram index narrows the candidates first; its case folding is wider than LIKE's, so it only
 * ever adds candidates, and the exact LIKE over title and description decides. Either way the
 * result equals the reference evaluator.
 */
function textContains(needle: string): SQL {
  if (isTitleOnlyText(needle)) return lowerHas(sql`t.title`, needle)
  const like = sql`(${lowerHas(sql`t.title`, needle)} OR ${lowerHas(sql`t.description_text`, needle)})`
  return sql`(t.id IN (SELECT rowid FROM ${T.fts} WHERE ${T.fts} MATCH ${ftsQuery(needle)}) AND ${like})`
}

/** The clause before negation, as a predicate that is never NULL (so NOT works like the reference). */
function positive(c: TaskFilterClause, ctx: TaskFilterContext): SQL {
  const exact = c.op === 'is' || c.op === 'is-not'
  switch (c.field) {
    case 'status':
      return exact ? sql`t.status = ${c.value}` : lowerHas(sql`t.status`, c.value)
    case 'priority':
      return exact ? sql`coalesce(t.priority, 'none') = ${c.value}` : lowerHas(sql`coalesce(t.priority, 'none')`, c.value)
    case 'assignee':
      if (c.value === 'none') return sql`NOT ${relExists('assignees', 'profiles_id', null)}`
      if (c.value === 'me') return ctx.me === null ? sql`0` : relExists('assignees', 'profiles_id', ctx.me)
      return relExists('assignees', 'profiles_id', Number(c.value))
    case 'label':
      return c.value === 'none' ? sql`NOT ${relExists('labels', 'task_labels_id', null)}` : relExists('labels', 'task_labels_id', Number(c.value))
    case 'milestone':
      return c.value === 'none' ? sql`t.milestone_id IS NULL` : sql`coalesce(t.milestone_id = ${Number(c.value)}, 0)`
    case 'due':
      if (c.value === 'none') return sql`t.due_date IS NULL`
      if (c.value === 'overdue') return sql`coalesce(t.due_date < ${ctx.today} AND t.status NOT IN ('done', 'cancelled'), 0)`
      if (c.value === 'today') return sql`coalesce(t.due_date = ${ctx.today}, 0)`
      if (c.value === 'this-week') return sql`coalesce(t.due_date >= ${ctx.today} AND t.due_date <= ${addDays(ctx.today, DUE_SOON_DAYS)}, 0)`
      if (c.value === 'next-7-days') return sql`coalesce(t.due_date > ${ctx.today} AND t.due_date <= ${addDays(ctx.today, NEXT_DAYS)}, 0)`
      return sql`coalesce(t.due_date = ${c.value}, 0)`
    case 'linked': {
      const [kind, id] = c.value.split(':')
      const n = Number(id)
      // The asset itself or any of its versions (lead decision); version stays exact.
      if (kind === 'asset') return sql`(coalesce(t.asset_id = ${n}, 0) OR EXISTS (SELECT 1 FROM ${T.versions} v WHERE v.id = t.version_id AND v.asset_id = ${n}))`
      if (kind === 'version') return sql`coalesce(t.version_id = ${n}, 0)`
      return relExists('files', 'files_id', n)
    }
    case 'text':
      return exact ? sql`lower(t.title) = lower(${c.value})` : textContains(c.value)
  }
}

/** The filter group as one SQL predicate over `tasks t`. An empty group is true. */
export function compileTaskFilter(group: TaskFilterGroup, ctx: TaskFilterContext): SQL {
  if (!group.clauses.length) return sql`1`
  const parts = group.clauses.map((c) => {
    const p = positive(c, ctx)
    return c.op === 'is-not' || c.op === 'not-contains' ? sql`(NOT (${p}))` : sql`(${p})`
  })
  return sql`(${sql.join(parts, group.mode === 'all' ? sql` AND ` : sql` OR `)})`
}

// ---- sorting and keyset paging ----------------------------------------------------------------

export { MAX_QUERY_LIMIT, TASK_GROUPS, TASK_SORTS, type TaskGroupBy, type TaskSort }

/** Sort keys never NULL, so keyset comparisons are exact. Empty values sort last when ascending. */
const SORT_EXPR: Record<TaskSort, SQL> = {
  title: sql`lower(t.title)`,
  status: sql`CASE t.status WHEN 'backlog' THEN 0 WHEN 'todo' THEN 1 WHEN 'in-progress' THEN 2 WHEN 'in-review' THEN 3 WHEN 'blocked' THEN 4 ELSE 5 END`,
  priority: sql`CASE coalesce(t.priority, 'none') WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END`,
  due: sql`coalesce(t.due_date, '9999-12-31~')`,
  milestone: sql`coalesce((SELECT m.title_key FROM ${T.milestones} m WHERE m.id = t.milestone_id), '~~~~')`,
  project: sql`coalesce((SELECT lower(p.name) FROM ${T.projects} p WHERE p.id = t.project_id), '')`,
  updated: sql`t.updated_at`,
  created: sql`t.created_at`,
  id: sql`t.id`,
}

export interface TaskCursor {
  v: string | number
  id: number
}

export const encodeCursor = (c: TaskCursor): string => Buffer.from(JSON.stringify([c.v, c.id])).toString('base64url')

export function decodeCursor(s: string): TaskCursor | null {
  try {
    const raw = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as unknown
    if (!Array.isArray(raw) || raw.length !== 2) return null
    const [v, id] = raw
    if (!(typeof v === 'string' || typeof v === 'number') || !Number.isInteger(id) || id < 0) return null
    return { v, id }
  } catch {
    return null
  }
}

// ---- the query ---------------------------------------------------------------------------------


export interface TaskQuery {
  /** One project, or null for every project (My tasks). */
  project: number | null
  filter: TaskFilterGroup
  ctx: TaskFilterContext
  sort?: TaskSort
  desc?: boolean
  cursor?: TaskCursor | null
  limit?: number
  group?: TaskGroupBy
}

export interface TaskRowOut {
  id: number
  project: number
  projectName: string
  /** The lasting number shown as GGT-<ref>. */
  ref: number | null
  title: string
  status: string
  priority: string
  dueDate: string | null
  milestone: number | null
  asset: number | null
  version: number | null
  assignees: number[]
  labels: number[]
  fileCount: number
  updatedAt: string
}

export interface TaskGroupCount {
  /** The status, priority or When value, or the profile, milestone, label or project id; null for "none". */
  key: string | number | null
  count: number
}

const where = (q: Pick<TaskQuery, 'project' | 'filter' | 'ctx'>) =>
  q.project === null ? compileTaskFilter(q.filter, q.ctx) : sql`t.project_id = ${q.project} AND ${compileTaskFilter(q.filter, q.ctx)}`

/** My tasks' When group as SQL (the reference is taskWhen in taskFilter.ts). */
const whenExpr = (today: string): SQL => sql`CASE
  WHEN t.due_date IS NULL THEN 'none'
  WHEN t.due_date < ${today} THEN CASE WHEN t.status IN ('done', 'cancelled') THEN 'earlier' ELSE 'overdue' END
  WHEN t.due_date = ${today} THEN 'today'
  WHEN t.due_date <= ${addDays(today, NEXT_DAYS)} THEN 'next-7-days'
  ELSE 'later' END`

type RelRow = { parent_id: number; path: string; profiles_id: number | null; task_labels_id: number | null }

/** The tasks' rows plus their assignees, labels and file counts, in the order of `ids`. One statement at a time, with a turn between. */
async function hydrate(payload: Payload, ids: number[]): Promise<TaskRowOut[]> {
  if (!ids.length) return []
  const db = rowReader(payload)
  const list = sql.join(ids.map((i) => sql`${i}`), sql`, `)
  const rows = await db.all<{ id: number; project_id: number; project_name: string | null; ref: number | null; title: string; status: string; priority: string | null; due_date: string | null; milestone_id: number | null; asset_id: number | null; version_id: number | null; updated_at: string }>(
    sql`SELECT t.id, t.project_id, p.name AS project_name, t.ref, t.title, t.status, t.priority, t.due_date, t.milestone_id, t.asset_id, t.version_id, t.updated_at
        FROM ${T.tasks} t LEFT JOIN ${T.projects} p ON p.id = t.project_id WHERE t.id IN (${list})`,
  )
  await pause()
  const rels = await db.all<RelRow>(
    sql`SELECT parent_id, path, profiles_id, task_labels_id FROM ${T.rels} WHERE parent_id IN (${list}) AND path IN ('assignees', 'labels') ORDER BY "order", id`,
  )
  await pause()
  const fileCounts = await db.all<{ parent_id: number; n: number }>(
    sql`SELECT parent_id, count(*) AS n FROM ${T.rels} WHERE parent_id IN (${list}) AND path = 'files' GROUP BY parent_id`,
  )
  const byId = new Map(rows.map((r) => [r.id, r]))
  const files = new Map(fileCounts.map((f) => [f.parent_id, Number(f.n)]))
  const assignees = new Map<number, number[]>()
  const labels = new Map<number, number[]>()
  for (const r of rels) {
    if (r.path === 'assignees' && r.profiles_id !== null) assignees.set(r.parent_id, [...(assignees.get(r.parent_id) ?? []), r.profiles_id])
    if (r.path === 'labels' && r.task_labels_id !== null) labels.set(r.parent_id, [...(labels.get(r.parent_id) ?? []), r.task_labels_id])
  }
  return ids.flatMap((id) => {
    const r = byId.get(id)
    if (!r) return []
    return [
      {
        id,
        project: Number(r.project_id),
        projectName: r.project_name ?? '',
        ref: r.ref === null ? null : Number(r.ref),
        title: r.title,
        status: r.status,
        priority: r.priority ?? 'none',
        dueDate: r.due_date,
        milestone: r.milestone_id,
        asset: r.asset_id,
        version: r.version_id,
        assignees: assignees.get(id) ?? [],
        labels: labels.get(id) ?? [],
        fileCount: files.get(id) ?? 0,
        updatedAt: r.updated_at,
      },
    ]
  })
}

/** GROUP BY counts over the tasks a predicate selects. A task with two assignees (or labels) counts in both. */
async function groupCountsWhere(payload: Payload, w: SQL, by: TaskGroupBy, today: string): Promise<TaskGroupCount[]> {
  const db = rowReader(payload)
  let rows: { k: string | number | null; n: number }[]
  if (by === 'when') {
    const found = await db.all<{ k: string; n: number }>(sql`SELECT ${whenExpr(today)} AS k, count(*) AS n FROM ${T.tasks} t WHERE ${w} GROUP BY k`)
    // In TASK_WHEN_KEYS order, not alphabetical.
    return TASK_WHEN_KEYS.flatMap((key) => {
      const hit = found.find((r) => r.k === key)
      return hit ? [{ key, count: Number(hit.n) }] : []
    })
  }
  if (by === 'project') rows = await db.all(sql`SELECT t.project_id AS k, count(*) AS n FROM ${T.tasks} t WHERE ${w} GROUP BY k ORDER BY k`)
  else if (by === 'status') rows = await db.all(sql`SELECT t.status AS k, count(*) AS n FROM ${T.tasks} t WHERE ${w} GROUP BY k ORDER BY k`)
  else if (by === 'priority') rows = await db.all(sql`SELECT coalesce(t.priority, 'none') AS k, count(*) AS n FROM ${T.tasks} t WHERE ${w} GROUP BY k ORDER BY k`)
  else if (by === 'milestone') rows = await db.all(sql`SELECT t.milestone_id AS k, count(*) AS n FROM ${T.tasks} t WHERE ${w} GROUP BY k ORDER BY k`)
  else {
    const [path, column] = by === 'assignee' ? ['assignees', 'profiles_id'] : ['labels', 'task_labels_id']
    rows = await db.all(
      sql`SELECT r.${sql.raw(column)} AS k, count(*) AS n FROM ${T.tasks} t LEFT JOIN ${T.rels} r ON r.parent_id = t.id AND r.path = ${path} WHERE ${w} GROUP BY k ORDER BY k`,
    )
  }
  return rows.map((r) => ({ key: r.k ?? null, count: Number(r.n) }))
}

/** Exact counts per group over the filtered tasks (no cap). */
export async function groupCounts(payload: Payload, q: Pick<TaskQuery, 'project' | 'filter' | 'ctx'>, by: TaskGroupBy): Promise<TaskGroupCount[]> {
  return groupCountsWhere(payload, where(q), by, q.ctx.today)
}

/** The chips over My tasks: what each quick filter would show, within the same scope and filter. */
export interface TaskQuickCounts {
  overdue: number
  today: number
  next7Days: number
  inProgress: number
  inReview: number
  blocked: number
}

async function quickCountsWhere(payload: Payload, w: SQL, today: string): Promise<TaskQuickCounts> {
  const due = (value: 'overdue' | 'today' | 'next-7-days') => compileTaskFilter({ mode: 'all', clauses: [{ field: 'due', op: 'is', value }] }, { today, me: null })
  const [r] = await rowReader(payload).all<Record<string, number | null>>(
    sql`SELECT sum(${due('overdue')}) AS overdue, sum(${due('today')}) AS today, sum(${due('next-7-days')}) AS next7,
        sum(t.status = 'in-progress') AS progress, sum(t.status = 'in-review') AS review, sum(t.status = 'blocked') AS blocked
        FROM ${T.tasks} t WHERE ${w}`,
  )
  const n = (k: string) => Number(r?.[k] ?? 0)
  return { overdue: n('overdue'), today: n('today'), next7Days: n('next7'), inProgress: n('progress'), inReview: n('review'), blocked: n('blocked') }
}

export interface TaskQueryResult {
  rows: TaskRowOut[]
  nextCursor: string | null
  /** Matching tasks; with `capped`, a lower bound (show "1,000+"). */
  total: number
  /** A text filter matched more than the cap: `total` and every group count are lower bounds. */
  capped: boolean
  /** A 1-2 character text filter searched titles only ("type 3+ letters to search descriptions"). */
  titleOnly: boolean
  groups?: TaskGroupCount[]
  /** With `quick`: the chips' counts (lower bounds when `capped`). */
  quick?: TaskQuickCounts
}

/**
 * One page of tasks (SQL `LIMIT` with a keyset cursor), the total and, when asked, group counts
 * (COUNT ... GROUP BY). One statement at a time, with a turn between. Under a text filter, a full
 * count would rescan the text, so the total and groups count only the first `cap` + 1 matches
 * (contract, speed fixes 2): past the cap the reply says `capped`, and the counts are lower bounds.
 * The page itself is always exact.
 */
export async function queryTasks(payload: Payload, q: TaskQuery & { countCap?: number; quick?: boolean }): Promise<TaskQueryResult> {
  const sort = q.sort ?? 'updated'
  const desc = q.desc ?? sort === 'updated'
  const limit = Math.min(Math.max(1, Math.floor(q.limit ?? 50)), MAX_QUERY_LIMIT)
  const key = SORT_EXPR[sort]
  const base = where(q)
  const after = q.cursor
    ? desc
      ? sql` AND (${key} < ${q.cursor.v} OR (${key} = ${q.cursor.v} AND t.id < ${q.cursor.id}))`
      : sql` AND (${key} > ${q.cursor.v} OR (${key} = ${q.cursor.v} AND t.id > ${q.cursor.id}))`
    : sql``
  const dir = desc ? sql.raw('DESC') : sql.raw('ASC')
  const db = rowReader(payload)
  const page = await db.all<{ id: number; k: string | number }>(
    sql`SELECT t.id AS id, ${key} AS k FROM ${T.tasks} t WHERE ${base}${after} ORDER BY k ${dir}, t.id ${dir} LIMIT ${limit + 1}`,
  )
  await pause()
  const more = page.length > limit
  const shown = page.slice(0, limit)
  const last = shown[shown.length - 1]

  const costly = filterHasTextScan(q.filter)
  const cap = Math.max(1, Math.floor(q.countCap ?? TASK_COUNT_CAP))
  let total: number
  let capped = false
  let counted = base
  if (costly) {
    const firsts = sql`SELECT t.id FROM ${T.tasks} t WHERE ${base} LIMIT ${cap + 1}`
    const [{ n }] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM (${firsts})`)
    capped = Number(n) > cap
    total = capped ? cap : Number(n)
    // Groups count the same first `cap` matches the total reports (inner `t` shadows the outer one).
    if (capped) counted = sql`t.id IN (SELECT t.id FROM ${T.tasks} t WHERE ${base} LIMIT ${cap})`
  } else {
    const [{ n }] = await db.all<{ n: number }>(sql`SELECT count(*) AS n FROM ${T.tasks} t WHERE ${base}`)
    total = Number(n)
  }
  await pause()
  let groups: TaskGroupCount[] | undefined
  if (q.group) {
    groups = await groupCountsWhere(payload, counted, q.group, q.ctx.today)
    await pause()
  }
  let quick: TaskQuickCounts | undefined
  if (q.quick) {
    quick = await quickCountsWhere(payload, counted, q.ctx.today)
    await pause()
  }
  const rows = await hydrate(payload, shown.map((r) => r.id))
  return {
    rows,
    nextCursor: more && last ? encodeCursor({ v: last.k, id: last.id }) : null,
    total,
    capped,
    titleOnly: filterIsTitleOnly(q.filter),
    ...(groups ? { groups } : {}),
    ...(quick ? { quick } : {}),
  }
}


/** Every task's filter facts in a project, for the reference evaluator in tests. */
export async function loadTaskFacts(payload: Payload, project: number): Promise<TaskFacts[]> {
  const db = rowReader(payload)
  const rows = await db.all<{ id: number; title: string; description_text: string | null; status: string; priority: string | null; due_date: string | null; milestone_id: number | null; asset_id: number | null; version_id: number | null; version_asset: number | null }>(
    sql`SELECT t.id, t.title, t.description_text, t.status, t.priority, t.due_date, t.milestone_id, t.asset_id, t.version_id, v.asset_id AS version_asset
        FROM ${T.tasks} t LEFT JOIN ${T.versions} v ON v.id = t.version_id WHERE t.project_id = ${project} ORDER BY t.id`,
  )
  const rels = await db.all<{ parent_id: number; path: string; profiles_id: number | null; task_labels_id: number | null; files_id: number | null }>(
    sql`SELECT r.parent_id, r.path, r.profiles_id, r.task_labels_id, r.files_id FROM ${T.rels} r JOIN ${T.tasks} t ON t.id = r.parent_id WHERE t.project_id = ${project}`,
  )
  const facts = new Map<number, TaskFacts>(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        title: r.title,
        descriptionText: r.description_text ?? '',
        status: r.status,
        priority: r.priority ?? 'none',
        dueDate: r.due_date,
        milestone: r.milestone_id,
        asset: r.asset_id,
        version: r.version_id,
        versionAsset: r.version_asset,
        assignees: [],
        labels: [],
        files: [],
      },
    ]),
  )
  for (const r of rels) {
    const f = facts.get(r.parent_id)
    if (!f) continue
    if (r.path === 'assignees' && r.profiles_id !== null) f.assignees.push(r.profiles_id)
    if (r.path === 'labels' && r.task_labels_id !== null) f.labels.push(r.task_labels_id)
    if (r.path === 'files' && r.files_id !== null) f.files.push(r.files_id)
  }
  return [...facts.values()]
}

// ---- my tasks and milestone progress -------------------------------------------------------------

export interface TaskBucket {
  count: number
  tasks: TaskRowOut[]
}

/**
 * The current profile's work: open (not done), due soon (today to today + 6, not done), overdue
 * (before today, not done) and blocked. Counts plus the first 20 of each, soonest first. Across all
 * projects unless `project` is given. One scan of my tasks, bucketed here, then one hydrate.
 */
export async function myTasks(payload: Payload, profile: number, today: string, project?: number | null) {
  const mine = sql`${relExists('assignees', 'profiles_id', profile)}${project ? sql` AND t.project_id = ${project}` : sql``}`
  const rows = await rowReader(payload).all<{ id: number; status: string; due_date: string | null }>(
    sql`SELECT t.id, t.status, t.due_date FROM ${T.tasks} t WHERE ${mine} ORDER BY coalesce(t.due_date, '9999-12-31~'), t.id`,
  )
  await pause()
  const soonEnd = addDays(today, DUE_SOON_DAYS)
  // Done and cancelled work is over.
  const open = rows.filter((r) => r.status !== 'done' && r.status !== 'cancelled')
  const lists = {
    open,
    dueSoon: open.filter((r) => r.due_date !== null && r.due_date >= today && r.due_date <= soonEnd),
    overdue: open.filter((r) => r.due_date !== null && r.due_date < today),
    blocked: rows.filter((r) => r.status === 'blocked'),
  }
  const firsts = Object.values(lists).flatMap((l) => l.slice(0, MY_TASKS_PER_BUCKET).map((r) => r.id))
  const hydrated = new Map((await hydrate(payload, [...new Set(firsts)])).map((t) => [t.id, t]))
  const bucket = (l: typeof rows): TaskBucket => ({
    count: l.length,
    tasks: l.slice(0, MY_TASKS_PER_BUCKET).flatMap((r) => {
      const t = hydrated.get(r.id)
      return t ? [t] : []
    }),
  })
  return { open: bucket(lists.open), dueSoon: bucket(lists.dueSoon), overdue: bucket(lists.overdue), blocked: bucket(lists.blocked) }
}

/** A milestone's progress: done of total, the due day, and its overdue tasks (first 20). */
export async function milestoneProgress(payload: Payload, milestoneId: number, today: string) {
  const db = rowReader(payload)
  const m = (
    await db.all<{ id: number; title: string; due_on: string | null; state: string; project_id: number }>(
      sql`SELECT id, title, due_on, state, project_id FROM ${T.milestones} WHERE id = ${milestoneId}`,
    )
  )[0]
  if (!m) return null
  await pause()
  const tasks = await db.all<{ id: number; status: string; due_date: string | null }>(
    sql`SELECT t.id, t.status, t.due_date FROM ${T.tasks} t WHERE t.milestone_id = ${milestoneId} ORDER BY coalesce(t.due_date, '9999-12-31~'), t.id`,
  )
  await pause()
  const overdueRows = tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled' && t.due_date !== null && t.due_date < today)
  const overdue: TaskBucket = { count: overdueRows.length, tasks: await hydrate(payload, overdueRows.slice(0, MY_TASKS_PER_BUCKET).map((t) => t.id)) }
  const done = tasks.filter((t) => t.status === 'done').length
  // A cancelled task is no part of the milestone's work.
  const total = tasks.filter((t) => t.status !== 'cancelled').length
  return { id: m.id, title: m.title, project: m.project_id, dueOn: m.due_on, state: m.state, total, done, overdue }
}
