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

/** Items in one stored row, and so in one commit. A key is about 30 bytes, so far more fit. */
export const CHUNK_ITEMS: Record<Column, number> = { findings: 500, fixed: 500, keys: 5000 }

const chunkIds = async (payload: Payload, runId: number, kind?: Column): Promise<number[]> =>
  (
    await rowReader(payload).all<{ id: number }>(
      kind
        ? sql`SELECT id FROM audit_run_chunks WHERE run_id = ${runId} AND kind = ${kind} ORDER BY seq`
        : sql`SELECT id FROM audit_run_chunks WHERE run_id = ${runId}`,
    )
  ).map((r) => r.id)

/** One of a run's lists, a row at a time with a pause between; empty when the run has none. */
export async function readRunList<T>(payload: Payload, runId: number, column: Column): Promise<T[]> {
  const db = rowReader(payload)
  const out: T[] = []
  const ids = await chunkIds(payload, runId, column)
  for (const id of ids) {
    await pause()
    const [row] = await db.all<{ items: string }>(sql`SELECT items FROM audit_run_chunks WHERE id = ${id}`)
    if (row) for (const item of JSON.parse(row.items) as T[]) out.push(item)
  }
  if (ids.length) return out
  // A run saved before the chunks existed has its list in its own row.
  await pause()
  const name = sql.raw(column) // one of the three names above, never user input
  const [row] = await db.all<{ value: string | null }>(sql`SELECT ${name} AS value FROM audit_runs WHERE id = ${runId}`)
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
 * Each chunk is a short transaction of its own, with a pause between, so that no commit has
 * megabytes to flush. The run is marked done last: until then it reads as running, whatever has
 * been saved of it.
 */
export async function saveResult(payload: Payload, runId: number, result: RunResult): Promise<void> {
  for (const kind of ['findings', 'fixed', 'keys'] as const) {
    const size = CHUNK_ITEMS[kind]
    for (let seq = 0; seq * size < result[kind].length; seq++) {
      await pause()
      const items = JSON.stringify(result[kind].slice(seq * size, (seq + 1) * size))
      await write(payload, sql`INSERT INTO audit_run_chunks (run_id, kind, seq, items) VALUES (${runId}, ${kind}, ${seq}, ${items})`)
    }
  }
  await pause()
  const now = new Date().toISOString()
  await write(
    payload,
    sql`UPDATE audit_runs SET status = 'done', finished_at = ${now}, counts = ${JSON.stringify(result.counts)}, truncated = ${result.truncated ? 1 : 0}, updated_at = ${now} WHERE id = ${runId}`,
  )
}

/** Deletes runs and their chunks without reading them, a short transaction at a time. */
export async function deleteRuns(payload: Payload, ids: readonly number[]): Promise<void> {
  for (const id of ids) {
    for (const chunk of await chunkIds(payload, id)) {
      await pause()
      await write(payload, sql`DELETE FROM audit_run_chunks WHERE id = ${chunk}`)
    }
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
