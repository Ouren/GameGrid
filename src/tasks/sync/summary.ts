/**
 * The shell's tracker sync summary for one project: how many linked tasks have unsent changes, conflicts or a
 * missing issue, how many creates wait to be linked, and how many Sends wait to be offered again.
 *
 * Read only, local only: no tracker call and no write. The states come from `scanProjectSyncStates`
 * in `src/tasks/query.ts` (reusing one `hydrate` + `summarizeLinkSync` pass in O(N)), cached in memory
 * per project until the signature over the rows it depends on changes. Server only.
 */
import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'

import { rowReader } from '@/lib/pagedRows'
import { scanProjectSyncStates } from '@/tasks/query'
import { projectHealthAndImportable, type ConnectionAttention } from '@/tasks/sync/taskConnection'
import type { TaskFilterGroup } from '@/tasks/taskFilter'

export type { ConnectionAttention }

export interface TaskSyncSummary {
  unsent: number
  conflict: number
  remoteMissing: number
  pendingCreate: number
  queuedResend: number
  importable?: number
  connectionAttention?: ConnectionAttention
}

export const EMPTY_SYNC_SUMMARY: TaskSyncSummary = { unsent: 0, conflict: 0, remoteMissing: 0, pendingCreate: 0, queuedResend: 0 }

/** The states the summary counts, as the `sync:` filter's clauses (any of them). */
export const SUMMARY_FILTER: TaskFilterGroup = {
  mode: 'any',
  clauses: (['unsent', 'conflict', 'remote-missing', 'pending-create'] as const).map((value) => ({ field: 'sync', op: 'is', value })),
}

/** Projects whose summary is kept; past this the oldest goes. */
const MAX_CACHED = 32

type Cached = { signature: string; summary: Promise<TaskSyncSummary> }
const G = globalThis as unknown as { __ggSyncSummary?: Map<number, Cached>; __ggSyncSummaryComputes?: number }
const cache = (): Map<number, Cached> => (G.__ggSyncSummary ??= new Map())

/** How many times a summary was worked out from the rows (tests: a cache hit leaves it alone). */
export const syncSummaryComputeCount = (): number => G.__ggSyncSummaryComputes ?? 0

export function clearSyncSummaryCache(): void {
  cache().clear()
}

/**
 * Row counts and last update times of what the states depend on, for one project: its tasks, their links,
 * the mirror rows and connections, milestones, labels, assets, versions (Art Review), and profiles.
 */
export async function syncSummarySignature(payload: Payload, project: number): Promise<string> {
  const [r] = await rowReader(payload).all<Record<string, string | number | null>>(
    sql`SELECT
      (SELECT count(*) || ':' || coalesce(max(updated_at), '') FROM tasks WHERE project_id = ${project}) AS t,
      (SELECT count(*) || ':' || coalesce(max(l.updated_at), '') FROM task_links l JOIN task_connections c ON c.id = l.connection_id WHERE c.project_id = ${project}) AS l,
      (SELECT count(*) || ':' || coalesce(max(r.updated_at), '') FROM remote_items r JOIN task_connections c ON c.id = r.connection_id WHERE c.project_id = ${project}) AS r,
      (SELECT coalesce(group_concat(id || ':' || coalesce(state, '') || ':' || coalesce(mode, '') || ':' || coalesce(pending_creates, '') || ':' || coalesce(pending_sends, '') || ':' || coalesce(login_map, '') || ':' || coalesce(repos, '') || ':' || coalesce(issue_fields, ''), ';'), '') FROM task_connections WHERE project_id = ${project}) AS c,
      (SELECT count(*) || ':' || coalesce(max(updated_at), '') FROM milestones WHERE project_id = ${project}) AS m,
      (SELECT count(*) || ':' || coalesce(max(updated_at), '') FROM task_labels WHERE project_id = ${project}) AS b,
      (SELECT count(*) || ':' || coalesce(max(updated_at), '') FROM assets WHERE project_id = ${project}) AS a,
      (SELECT count(*) || ':' || coalesce(max(v.updated_at), '') FROM versions v JOIN assets a ON a.id = v.asset_id WHERE a.project_id = ${project}) AS v,
      (SELECT count(*) || ':' || coalesce(max(updated_at), '') FROM profiles) AS p`,
  )
  return ['t', 'l', 'r', 'c', 'm', 'b', 'a', 'v', 'p'].map((k) => String(r?.[k] ?? '')).join('|')
}

/** Works the summary out in one O(N) pass over the project's candidate tasks. */
export async function computeTaskSyncSummary(payload: Payload, project: number): Promise<TaskSyncSummary> {
  G.__ggSyncSummaryComputes = syncSummaryComputeCount() + 1
  const [counts, { importable, attention }] = await Promise.all([
    scanProjectSyncStates(payload, project),
    projectHealthAndImportable(payload, project),
  ])
  const out: TaskSyncSummary = { ...EMPTY_SYNC_SUMMARY, ...counts }
  if (importable > 0) out.importable = importable
  if (attention) out.connectionAttention = attention
  return out
}

/**
 * The project's summary: from memory while the signature is the same, worked out again when it is not. Two
 * asks while one is being worked out share it.
 */
export async function taskSyncSummary(payload: Payload, project: number): Promise<TaskSyncSummary> {
  const signature = await syncSummarySignature(payload, project)
  const map = cache()
  const hit = map.get(project)
  if (hit && hit.signature === signature) return hit.summary
  const summary = computeTaskSyncSummary(payload, project)
  map.delete(project)
  map.set(project, { signature, summary })
  while (map.size > MAX_CACHED) map.delete(map.keys().next().value as number)
  // A failed read is not kept: the next ask tries again.
  summary.catch(() => {
    if (map.get(project)?.summary === summary) map.delete(project)
  })
  return summary
}
