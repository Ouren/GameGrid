/**
 * Task queries in SQL (contract §2-3, decision F): the task filter compiled to one WHERE clause,
 * keyset paging, group counts, quick counts, my tasks and milestone progress. A query covers one
 * project or all of them (My tasks). The database filters and sorts; only
 * ids, sort keys and small group columns of the matches come back, never 20k full rows. Results must equal the reference
 * evaluator in taskFilter.ts (tests compare them on a random corpus). Server only.
 */
import { sql, type SQL } from 'drizzle-orm'
import type { Payload } from 'payload'

import { pause, rowReader } from '../lib/pagedRows'
import { DUE_SOON_DAYS, MAX_QUERY_LIMIT, MY_TASKS_PER_BUCKET, NEXT_DAYS, TASK_COUNT_CAP, TASK_GROUPS, TASK_SORTS, TASK_WHEN_KEYS, type TaskGroupBy, type TaskSort } from './constants'
import { addDays, localYmd } from './dates'
import { describeTracker, type TrackerKind } from './providers/tracker'
import { buildSyncContextFromData, summarizeLinkSync } from './sync/hybrid'
import { filterHasSyncClause, filterHasTextScan, filterIsTitleOnly, isTitleOnlyText } from './taskFilter'
import type { TaskFacts, TaskFilterClause, TaskFilterContext, TaskFilterGroup, TaskSyncValue } from './taskFilter'

/** Table and column names of the task tables (File IO's migration). Kept in one place. */
const T = {
  tasks: sql.raw('tasks'),
  rels: sql.raw('tasks_rels'),
  milestones: sql.raw('milestones'),
  assets: sql.raw('assets'),
  versions: sql.raw('versions'),
  projects: sql.raw('projects'),
  taskLinks: sql.raw('task_links'),
  remoteItems: sql.raw('remote_items'),
  taskConnections: sql.raw('task_connections'),
  profiles: sql.raw('profiles'),
  taskLabels: sql.raw('task_labels'),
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
      // soon matches myTasks().dueSoon's days (with the default My tasks filter, its count too).
      if (c.value === 'this-week' || c.value === 'soon') return sql`coalesce(t.due_date >= ${ctx.today} AND t.due_date <= ${addDays(ctx.today, DUE_SOON_DAYS)}, 0)`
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
    case 'sync':
      // Handled as a SQL superset in compileTaskFilter (Option B: evaluated via `assess`).
      return sql`1`
  }
}

/** Fast SQL superset for a `sync` clause so SQL narrows candidates before `assess()` decides. */
function syncSupersetSql(c: TaskFilterClause): SQL {
  if (c.op === 'is-not') return sql`1`
  if (c.value === 'local') return sql`NOT EXISTS (SELECT 1 FROM ${T.taskLinks} l WHERE l.task_id = t.id)`
  if (c.value === 'pending-create') {
    return sql`(NOT EXISTS (SELECT 1 FROM ${T.taskLinks} l WHERE l.task_id = t.id) AND EXISTS (SELECT 1 FROM ${T.taskConnections} pc WHERE pc.project_id = t.project_id AND pc.pending_creates IS NOT NULL AND pc.pending_creates != '[]'))`
  }
  return sql`EXISTS (SELECT 1 FROM ${T.taskLinks} l WHERE l.task_id = t.id)`
}

/** The filter group as one SQL predicate over `tasks t`. An empty group is true; `search` always narrows with AND. */
export function compileTaskFilter(group: TaskFilterGroup, ctx: TaskFilterContext): SQL {
  const clauseSql = group.clauses.length
    ? sql`(${sql.join(
        group.clauses.map((c) => {
          if (c.field === 'sync') return sql`(${syncSupersetSql(c)})`
          const p = positive(c, ctx)
          return c.op === 'is-not' || c.op === 'not-contains' ? sql`(NOT (${p}))` : sql`(${p})`
        }),
        group.mode === 'all' ? sql` AND ` : sql` OR `,
      )})`
    : null
  const searchSql = group.search ? sql`(${textContains(group.search)})` : null
  if (clauseSql && searchSql) return sql`(${clauseSql} AND ${searchSql})`
  return clauseSql ?? searchSql ?? sql`1`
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

export type TaskSyncBadgeState = 'in-step' | 'unsent' | 'conflict' | 'remote-missing' | 'pending-create'

export interface TaskRowSync {
  kind: TrackerKind
  ref: string
  state: TaskSyncBadgeState
  url: string
  /** True when an offline Send for this task is persisted in pendingSends and will be offered when online. */
  queuedResend?: boolean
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
  /** Tracker sync state for linked or pending-create tasks; null for purely local tasks. */
  sync: TaskRowSync | null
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

type RelRow = {
  parent_id: number
  path: string
  profiles_id: number | null
  profile_name: string | null
  task_labels_id: number | null
  label_name: string | null
}

type HydrateRow = {
  id: number
  project_id: number
  project_name: string | null
  ref: number | null
  title: string
  description: unknown
  status: string
  priority: string | null
  start_date: string | null
  due_date: string | null
  effort: string | null
  milestone_id: number | null
  asset_id: number | null
  version_id: number | null
  updated_at: string
  milestone_title: string | null
  milestone_remote: unknown
  asset_name: string | null
  version_number: number | null
  version_review_status: string | null
  version_asset_name: string | null
  link_id: number | null
  link_base: unknown
  link_sync_state: string | null
  remote_id: number | null
  remote_repo: string | null
  remote_number: number | null
  remote_key: string | null
  remote_kind: string | null
  remote_state: string | null
  remote_state_reason: string | null
  remote_title: string | null
  remote_body_markdown: string | null
  remote_body_doc: unknown
  remote_labels: unknown
  remote_assignees: unknown
  remote_milestone: string | null
  remote_field_values: unknown
  remote_status_name: string | null
  remote_status_category: string | null
  remote_url: string | null
  remote_missing: number | boolean | null
  conn_id: number | null
  conn_provider: string | null
  conn_instance_url: string | null
  conn_repos: unknown
  conn_login_map: unknown
  conn_issue_fields: unknown
  conn_pending_sends: unknown
  project_pending: unknown
}

function parseJson<T = unknown>(v: unknown): T | null {
  if (v === null || v === undefined) return null
  if (typeof v !== 'string') return v as T
  try {
    return JSON.parse(v) as T
  } catch {
    return null
  }
}

type PendingConnEntry = { provider: string | null; instanceUrl: string | null; pendingCreates: unknown }
type PendingCreateEntry = { task: number; repo: string; at: string; number?: number; queued?: true }

function pendingSyncForTask(taskId: number, rawProjectPending: unknown): TaskRowSync | null {
  const conns = parseJson<PendingConnEntry[]>(rawProjectPending)
  if (!Array.isArray(conns) || !conns.length) return null
  for (const c of conns) {
    if (!c || typeof c !== 'object') continue
    const list = parseJson<PendingCreateEntry[]>(c.pendingCreates)
    if (!Array.isArray(list)) continue
    const hit = list.find((p) => p && Number(p.task) === taskId && typeof p.repo === 'string')
    if (!hit) continue
    const kind: TrackerKind = typeof c.provider === 'string' && c.provider ? c.provider : 'github'
    const desc = describeTracker(kind)
    const baseUrl = typeof c.instanceUrl === 'string' && c.instanceUrl ? c.instanceUrl : undefined
    const hasNum = typeof hit.number === 'number' && Number.isFinite(hit.number)
    const ref = hasNum ? `#${hit.number}` : ''
    const url = hasNum
      ? desc.itemUrl({ container: hit.repo, key: String(hit.number), number: hit.number }, baseUrl)
      : (desc.containerUrl?.(hit.repo, baseUrl) ?? '')
    return { kind, ref, state: 'pending-create', url }
  }
  return null
}

/** The tasks' rows plus their assignees, labels, file counts and tracker sync summary, in the order of `ids`. One join per page. */
async function hydrate(payload: Payload, ids: number[]): Promise<TaskRowOut[]> {
  if (!ids.length) return []
  const db = rowReader(payload)
  const list = sql.join(ids.map((i) => sql`${i}`), sql`, `)
  const rows = await db.all<HydrateRow>(
    sql`SELECT t.id, t.project_id, p.name AS project_name, t.ref, t.title, t.description, t.status,
               t.priority, t.start_date, t.due_date, t.effort, t.milestone_id, t.asset_id, t.version_id, t.updated_at,
               m.title AS milestone_title, m.remote AS milestone_remote,
               a.name AS asset_name,
               v.number AS version_number, v.review_status AS version_review_status, va.name AS version_asset_name,
               l.id AS link_id, l.base AS link_base, l.sync_state AS link_sync_state,
               r.id AS remote_id, r.repo AS remote_repo, r.number AS remote_number, r.remote_key AS remote_key,
               r.kind AS remote_kind, r.state AS remote_state, r.state_reason AS remote_state_reason,
               r.title AS remote_title, r.body_markdown AS remote_body_markdown, r.body_doc AS remote_body_doc,
               r.labels AS remote_labels, r.assignees AS remote_assignees, r.milestone AS remote_milestone,
               r.field_values AS remote_field_values, r.status_name AS remote_status_name,
               r.status_category AS remote_status_category, r.url AS remote_url, r.missing AS remote_missing,
               c.id AS conn_id, c.provider AS conn_provider, c.instance_url AS conn_instance_url,
               c.repos AS conn_repos, c.login_map AS conn_login_map, c.issue_fields AS conn_issue_fields,
               c.pending_sends AS conn_pending_sends,
               CASE WHEN l.id IS NULL THEN (
                 SELECT json_group_array(json_object('provider', pc.provider, 'instanceUrl', pc.instance_url, 'pendingCreates', pc.pending_creates))
                 FROM ${T.taskConnections} pc
                 WHERE pc.project_id = t.project_id AND pc.pending_creates IS NOT NULL AND pc.pending_creates != '[]'
               ) ELSE NULL END AS project_pending
        FROM ${T.tasks} t
        LEFT JOIN ${T.projects} p ON p.id = t.project_id
        LEFT JOIN ${T.milestones} m ON m.id = t.milestone_id
        LEFT JOIN ${T.assets} a ON a.id = t.asset_id
        LEFT JOIN ${T.versions} v ON v.id = t.version_id
        LEFT JOIN ${T.assets} va ON va.id = v.asset_id
        LEFT JOIN ${T.taskLinks} l ON l.task_id = t.id
        LEFT JOIN ${T.remoteItems} r ON r.id = l.remote_item_id
        LEFT JOIN ${T.taskConnections} c ON c.id = l.connection_id
        WHERE t.id IN (${list})`,
  )
  await pause()
  const rels = await db.all<RelRow>(
    sql`SELECT r.parent_id, r.path, r.profiles_id, pr.name AS profile_name, r.task_labels_id, tl.name AS label_name
        FROM ${T.rels} r
        LEFT JOIN ${T.profiles} pr ON pr.id = r.profiles_id AND pr.deleted_at IS NULL
        LEFT JOIN ${T.taskLabels} tl ON tl.id = r.task_labels_id
        WHERE r.parent_id IN (${list}) AND r.path IN ('assignees', 'labels')
        ORDER BY r."order", r.id`,
  )
  await pause()
  const fileCounts = await db.all<{ parent_id: number; n: number }>(
    sql`SELECT parent_id, count(*) AS n FROM ${T.rels} WHERE parent_id IN (${list}) AND path = 'files' GROUP BY parent_id`,
  )
  const byId = new Map(rows.map((r) => [r.id, r]))
  const files = new Map(fileCounts.map((f) => [f.parent_id, Number(f.n)]))
  const assignees = new Map<number, number[]>()
  const labels = new Map<number, number[]>()
  const labelNamesByTask = new Map<number, Map<number, string>>()
  const knownProfiles = new Map<number, string>()
  for (const r of rels) {
    if (r.path === 'assignees' && r.profiles_id !== null) {
      assignees.set(r.parent_id, [...(assignees.get(r.parent_id) ?? []), r.profiles_id])
      if (r.profile_name !== null) knownProfiles.set(r.profiles_id, r.profile_name)
    }
    if (r.path === 'labels' && r.task_labels_id !== null) {
      labels.set(r.parent_id, [...(labels.get(r.parent_id) ?? []), r.task_labels_id])
      if (r.label_name !== null) {
        let m = labelNamesByTask.get(r.parent_id)
        if (!m) {
          m = new Map()
          labelNamesByTask.set(r.parent_id, m)
        }
        m.set(r.task_labels_id, r.label_name)
      }
    }
  }

  // Batch-load any profile IDs referenced by linked connections' loginMaps that weren't already in assignees (at most 1 query per page).
  const missingProfileIds = new Set<number>()
  for (const r of rows) {
    if (r.link_id === null || r.conn_id === null) continue
    const map = parseJson<{ login: string; profile: number }[]>(r.conn_login_map)
    if (!Array.isArray(map)) continue
    for (const e of map) {
      const pid = Number(e?.profile)
      if (Number.isInteger(pid) && pid > 0 && !knownProfiles.has(pid)) missingProfileIds.add(pid)
    }
  }
  if (missingProfileIds.size > 0) {
    const pidList = sql.join([...missingProfileIds].map((i) => sql`${i}`), sql`, `)
    const extraProfiles = await db.all<{ id: number; name: string }>(
      sql`SELECT id, name FROM ${T.profiles} WHERE id IN (${pidList}) AND deleted_at IS NULL`,
    )
    for (const p of extraProfiles) knownProfiles.set(Number(p.id), String(p.name ?? ''))
  }

  return ids.flatMap((id) => {
    const r = byId.get(id)
    if (!r) return []
    const taskAssignees = assignees.get(id) ?? []
    const taskLabels = labels.get(id) ?? []
    let sync: TaskRowSync | null = null
    if (r.link_id !== null && r.remote_id !== null && r.conn_id !== null) {
      const kind: TrackerKind = typeof r.conn_provider === 'string' && r.conn_provider ? r.conn_provider : 'github'
      const desc = describeTracker(kind)
      const baseUrl = typeof r.conn_instance_url === 'string' && r.conn_instance_url ? r.conn_instance_url : undefined
      const connDoc: Record<string, unknown> = {
        id: Number(r.conn_id),
        provider: kind,
        repos: parseJson(r.conn_repos) ?? [],
        loginMap: parseJson(r.conn_login_map) ?? [],
        issueFields: parseJson(r.conn_issue_fields),
      }
      const taskDoc: Record<string, unknown> & { id: number } = {
        id,
        title: r.title,
        description: parseJson(r.description),
        status: r.status,
        priority: r.priority ?? 'none',
        startDate: r.start_date,
        dueDate: r.due_date,
        effort: r.effort,
        milestone: r.milestone_id,
        asset: r.asset_id,
        version: r.version_id,
        assignees: taskAssignees,
        labels: taskLabels,
      }
      const itemDoc: Record<string, unknown> & { id: number } = {
        id: Number(r.remote_id),
        repo: r.remote_repo ?? '',
        number: Number(r.remote_number ?? 0),
        remoteKey: r.remote_key,
        kind: r.remote_kind ?? 'issue',
        state: r.remote_state,
        stateReason: r.remote_state_reason,
        title: r.remote_title ?? '',
        bodyMarkdown: r.remote_body_markdown ?? '',
        bodyDoc: parseJson(r.remote_body_doc),
        labels: parseJson(r.remote_labels) ?? [],
        assignees: parseJson(r.remote_assignees) ?? [],
        milestone: r.remote_milestone,
        fieldValues: parseJson(r.remote_field_values),
        statusName: r.remote_status_name,
        statusCategory: r.remote_status_category,
        url: r.remote_url ?? '',
        missing: Boolean(r.remote_missing),
      }
      const linkDoc: Record<string, unknown> & { id: number } = {
        id: Number(r.link_id),
        base: parseJson(r.link_base),
        syncState: r.link_sync_state ?? 'linked',
      }
      const ctx = buildSyncContextFromData({
        conn: connDoc,
        profileName: knownProfiles,
        labelNames: labelNamesByTask.get(id) ?? new Map(),
        milestone: r.milestone_id !== null && r.milestone_title !== null ? { title: r.milestone_title, remote: parseJson(r.milestone_remote) } : null,
        assetName: r.asset_name,
        version: r.version_id !== null ? { number: r.version_number, reviewStatus: r.version_review_status, assetName: r.version_asset_name } : null,
      })
      const ref = r.remote_key ? String(r.remote_key) : `#${Number(r.remote_number ?? 0)}`
      const url = r.remote_url
        ? String(r.remote_url)
        : desc.itemUrl({ container: String(r.remote_repo ?? ''), key: r.remote_key ? String(r.remote_key) : String(r.remote_number ?? ''), number: Number(r.remote_number ?? 0) }, baseUrl)
      const pendingSends = parseJson<{ task?: number }[]>(r.conn_pending_sends)
      const queuedResend = Array.isArray(pendingSends) && pendingSends.some((p) => Number(p?.task) === id)
      sync = { kind, ref, state: summarizeLinkSync(linkDoc, taskDoc, itemDoc, ctx), url, ...(queuedResend ? { queuedResend: true } : {}) }
    } else {
      sync = pendingSyncForTask(id, r.project_pending)
    }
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
        assignees: taskAssignees,
        labels: taskLabels,
        fileCount: files.get(id) ?? 0,
        updatedAt: r.updated_at,
        sync,
      },
    ]
  })
}

const syncClauseMatches = (c: TaskFilterClause, state: TaskSyncValue): boolean => (c.op === 'is-not' ? state !== c.value : state === c.value)

/** Evaluates Option B `sync` filter clauses in exact sort order over SQL-narrowed candidates. */
async function evaluateSyncFiltered(
  payload: Payload,
  q: Pick<TaskQuery, 'project' | 'filter' | 'ctx'>,
  sort: TaskSort,
  desc: boolean,
): Promise<{ id: number; k: string | number; row: TaskRowOut }[]> {
  const db = rowReader(payload)
  const key = SORT_EXPR[sort]
  const dir = desc ? sql.raw('DESC') : sql.raw('ASC')
  const base = where(q)
  const syncClauses = q.filter.clauses.filter((c) => c.field === 'sync')
  const nonSyncClauses = q.filter.clauses.filter((c) => c.field !== 'sync')
  const nonSyncExpr =
    q.filter.mode === 'any' && nonSyncClauses.length > 0
      ? sql`CASE WHEN ${compileTaskFilter({ mode: 'any', clauses: nonSyncClauses }, q.ctx)} THEN 1 ELSE 0 END`
      : sql`0`
  const candidates = await db.all<{ id: number; k: string | number; non_sync_hit: number }>(
    sql`SELECT t.id AS id, ${key} AS k, ${nonSyncExpr} AS non_sync_hit FROM ${T.tasks} t WHERE ${base} ORDER BY k ${dir}, t.id ${dir}`,
  )
  await pause()
  const matched: { id: number; k: string | number; row: TaskRowOut }[] = []
  const CHUNK = 200
  for (let i = 0; i < candidates.length; i += CHUNK) {
    const slice = candidates.slice(i, i + CHUNK)
    const hydrated = await hydrate(payload, slice.map((c) => c.id))
    const byId = new Map(hydrated.map((r) => [r.id, r]))
    for (const cand of slice) {
      const row = byId.get(cand.id)
      if (!row) continue
      const state: TaskSyncValue = row.sync?.state ?? 'local'
      const hit =
        q.filter.mode === 'all'
          ? syncClauses.every((c) => syncClauseMatches(c, state))
          : Boolean(cand.non_sync_hit) || syncClauses.some((c) => syncClauseMatches(c, state))
      if (hit) matched.push({ id: cand.id, k: cand.k, row })
    }
  }
  return matched
}

function afterCursor(k: string | number, id: number, cursor: TaskCursor, desc: boolean): boolean {
  if (k === cursor.v) return desc ? id < cursor.id : id > cursor.id
  return desc ? k < cursor.v : k > cursor.v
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

const idInWhere = (ids: readonly number[]): SQL => {
  if (!ids.length) return sql`0`
  const parts: SQL[] = []
  for (let i = 0; i < ids.length; i += 400) {
    const list = sql.join(ids.slice(i, i + 400).map((id) => sql`${id}`), sql`, `)
    parts.push(sql`t.id IN (${list})`)
  }
  return parts.length === 1 ? parts[0]! : sql`(${sql.join(parts, sql` OR `)})`
}

/** Exact counts per group over the filtered tasks (no cap). */
export async function groupCounts(payload: Payload, q: Pick<TaskQuery, 'project' | 'filter' | 'ctx'>, by: TaskGroupBy): Promise<TaskGroupCount[]> {
  if (filterHasSyncClause(q.filter)) {
    const matched = await evaluateSyncFiltered(payload, q, 'id', false)
    if (!matched.length) return []
    return groupCountsWhere(payload, idInWhere(matched.map((m) => m.id)), by, q.ctx.today)
  }
  return groupCountsWhere(payload, where(q), by, q.ctx.today)
}

/**
 * Single-pass O(N) scan of a project's sync states (reusing `hydrate` + `summarizeLinkSync` once per
 * candidate task) so the shell summary avoids O(N^2 / pageSize) cursor re-hydration and duplicate SQL.
 */
export async function scanProjectSyncStates(
  payload: Payload,
  project: number,
): Promise<{ unsent: number; conflict: number; remoteMissing: number; pendingCreate: number; queuedResend: number }> {
  const filter: TaskFilterGroup = {
    mode: 'any',
    clauses: (['unsent', 'conflict', 'remote-missing', 'pending-create'] as const).map((value) => ({ field: 'sync', op: 'is', value })),
  }
  const db = rowReader(payload)
  const base = where({ project, filter, ctx: { today: localYmd(new Date()), me: null } })
  const candidates = await db.all<{ id: number }>(sql`SELECT t.id AS id FROM ${T.tasks} t WHERE ${base}`)
  await pause()
  const out = { unsent: 0, conflict: 0, remoteMissing: 0, pendingCreate: 0, queuedResend: 0 }
  const CHUNK = 200
  for (let i = 0; i < candidates.length; i += CHUNK) {
    const hydrated = await hydrate(payload, candidates.slice(i, i + CHUNK).map((c) => c.id))
    for (const row of hydrated) {
      const state = row.sync?.state
      if (state === 'unsent') out.unsent++
      else if (state === 'conflict') out.conflict++
      else if (state === 'remote-missing') out.remoteMissing++
      else if (state === 'pending-create') out.pendingCreate++
      if (row.sync?.queuedResend) out.queuedResend++
    }
  }
  return out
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
  if (filterHasSyncClause(q.filter)) {
    const matched = await evaluateSyncFiltered(payload, q, sort, desc)
    const afterList = q.cursor ? matched.filter((m) => afterCursor(m.k, m.id, q.cursor!, desc)) : matched
    const more = afterList.length > limit
    const shown = afterList.slice(0, limit)
    const last = shown[shown.length - 1]
    const total = matched.length
    const matchedWhere = idInWhere(matched.map((m) => m.id))
    let groups: TaskGroupCount[] | undefined
    if (q.group) {
      groups = total ? await groupCountsWhere(payload, matchedWhere, q.group, q.ctx.today) : []
      await pause()
    }
    let quick: TaskQuickCounts | undefined
    if (q.quick) {
      quick = total ? await quickCountsWhere(payload, matchedWhere, q.ctx.today) : { overdue: 0, today: 0, next7Days: 0, inProgress: 0, inReview: 0, blocked: 0 }
      await pause()
    }
    return {
      rows: shown.map((s) => s.row),
      nextCursor: more && last ? encodeCursor({ v: last.k, id: last.id }) : null,
      total,
      capped: false,
      titleOnly: filterIsTitleOnly(q.filter),
      ...(groups ? { groups } : {}),
      ...(quick ? { quick } : {}),
    }
  }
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
  const hydrated = await hydrate(payload, rows.map((r) => r.id))
  for (const h of hydrated) {
    const f = facts.get(h.id)
    if (f) f.syncState = h.sync?.state ?? 'local'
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
