import { sql } from 'drizzle-orm'
import type { Payload } from 'payload'

export type DbPragmas = { journalMode: string; busyTimeout: number }

type Drizzle = { all: (q: unknown) => Promise<Record<string, unknown>[]> }

/** Reads the live SQLite settings, so tests and the health check can prove WAL and busy_timeout are on. */
export async function readDbPragmas(payload: Payload): Promise<DbPragmas> {
  const db = (payload.db as unknown as { drizzle: Drizzle }).drizzle
  const [jm] = await db.all(sql.raw('PRAGMA journal_mode'))
  const [bt] = await db.all(sql.raw('PRAGMA busy_timeout'))
  return {
    journalMode: String(Object.values(jm ?? {})[0] ?? ''),
    busyTimeout: Number(Object.values(bt ?? {})[0] ?? 0),
  }
}
