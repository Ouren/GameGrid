/**
 * Stored naming results as the facts the filters and highlights read. A file with no entry is
 * not covered. Kept apart from pass.ts so that reading them pulls in no jobs or storage.
 */
import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'

import { pagedRows, rowReader } from '../lib/pagedRows'
import { chunked } from '../model/tx'
import type { Severity } from './schema'

export interface NamingFact {
  status: 'pass' | 'fail'
  severity?: Severity
}

type Row = { id: number; naming_status: NamingFact['status']; naming_severity: Severity | null }

const add = (into: Map<string, NamingFact>, rows: Row[]) => {
  for (const r of rows) into.set(String(r.id), { status: r.naming_status, ...(r.naming_severity ? { severity: r.naming_severity } : {}) })
}

/** For these files, a chunk of ids per query. Keyed by String(file id). */
export async function namingFactsFor(payload: Payload, ids: readonly (string | number)[]): Promise<Map<string, NamingFact>> {
  const out = new Map<string, NamingFact>()
  for (const part of chunked([...new Set(ids.map(Number))].filter(Number.isSafeInteger))) {
    const wanted = sql.join(part.map((id) => sql`${id}`), sql`, `)
    add(out, await rowReader(payload).all<Row>(sql`SELECT id, naming_status, naming_severity FROM files WHERE id IN (${wanted}) AND naming_status IS NOT NULL`))
  }
  return out
}

/** For the whole library: three narrow columns, a page at a time so that requests keep being served. */
export async function namingFactsAll(payload: Payload): Promise<Map<string, NamingFact>> {
  const out = new Map<string, NamingFact>()
  const pages = pagedRows<Row>(
    payload,
    (after, limit) => sql`SELECT id, naming_status, naming_severity FROM files WHERE id > ${after} AND +naming_status IS NOT NULL ORDER BY id LIMIT ${limit}`,
  )
  for await (const rows of pages) add(out, rows)
  return out
}
