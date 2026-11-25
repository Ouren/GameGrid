/**
 * The large parts of an audit run (findings, fixed, keys), read and written as plain SQL, one value
 * at a time with a pause between. Payload copies JSON fields deeply when it saves and returns the
 * whole document: saving a run with 10,000 findings and 50,000 keys blocked every request for over
 * a second. Server only.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'

import { pause, rowReader } from '../lib/pagedRows'
import { inTransaction } from '../model/tx'
import type { Counts } from './types'

/** Everything about a run but its large parts, for `select`. */
export const RUN_META = {
  auditId: true,
  project: true,
  params: true,
  status: true,
  startedAt: true,
  finishedAt: true,
  counts: true,
  truncated: true,
  stale: true,
  error: true,
} as const

type Column = 'findings' | 'fixed' | 'keys'

/** One of a run's lists; empty when the run has none. */
export async function readRunList<T>(payload: Payload, runId: number, column: Column): Promise<T[]> {
  await pause()
  const name = sql.raw(column) // one of the three names above, never user input
  const [row] = await rowReader(payload).all<{ value: string | null }>(sql`SELECT ${name} AS value FROM audit_runs WHERE id = ${runId}`)
  await pause()
  return row?.value ? ((JSON.parse(row.value) as T[] | null) ?? []) : []
}

type Db = { run(query: unknown): Promise<unknown> }

const write = (payload: Payload, query: unknown) =>
  inTransaction(payload, async (req) => {
    const sessions = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions
    await sessions[String(await req.transactionID)].db.run(query)
  })

export interface RunResult {
  counts: Counts
  findings: unknown[]
  fixed: unknown[]
  keys: string[]
  truncated: boolean
}

/**
 * One transaction per list, so that no single commit has megabytes to flush, and the run is marked
 * done last: until then it reads as running, whatever has been saved of it.
 */
export async function saveResult(payload: Payload, runId: number, result: RunResult): Promise<void> {
  for (const column of ['findings', 'fixed', 'keys'] as const) {
    await pause()
    const text = JSON.stringify(result[column])
    await pause()
    await write(payload, sql`UPDATE audit_runs SET ${sql.raw(column)} = ${text} WHERE id = ${runId}`)
  }
  await pause()
  const now = new Date().toISOString()
  await write(
    payload,
    sql`UPDATE audit_runs SET status = 'done', finished_at = ${now}, counts = ${JSON.stringify(result.counts)}, truncated = ${result.truncated ? 1 : 0}, updated_at = ${now} WHERE id = ${runId}`,
  )
}

/** Deletes runs without reading them (Payload's delete loads each whole document first). */
export async function deleteRuns(payload: Payload, ids: readonly number[]): Promise<void> {
  for (const id of ids) {
    await pause()
    await write(payload, sql`DELETE FROM audit_runs WHERE id = ${id}`)
  }
}

/**
 * Marks every run of the project that has started as out of date. One transaction per run: an
 * update rewrites the whole row, findings and all.
 */
export async function setRunsStale(payload: Payload, projectId: string): Promise<void> {
  const rows = await rowReader(payload).all<{ id: number }>(sql`SELECT id FROM audit_runs WHERE project = ${projectId} AND status IN ('running', 'done', 'failed', 'cancelled')`)
  const now = new Date().toISOString()
  for (const { id } of rows) {
    await pause()
    await write(payload, sql`UPDATE audit_runs SET stale = 1, updated_at = ${now} WHERE id = ${id}`)
  }
}
