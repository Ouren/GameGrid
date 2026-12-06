/**
 * Warm-database fast path for Payload migrations: checks `payload_migrations` first and skips
 * importing the full migration bundle when every expected migration is already committed.
 * Fresh, partially migrated, or dev-pushed databases (`batch = -1`) fall through to full migrate().
 */
import type { Migration, Payload } from 'payload'

import { EXPECTED_MIGRATIONS } from '../migrations/manifest'

type MigrationRow = { name?: unknown; batch?: unknown }
type SqlClient = { execute?: (stmt: string) => Promise<{ rows?: MigrationRow[] }> }

export interface FastMigrateOptions {
  expected?: readonly string[]
  loadMigrations?: () => Promise<Migration[]>
}

const defaultLoadMigrations = async (): Promise<Migration[]> => {
  const mod = await import('../migrations')
  return mod.migrations as unknown as Migration[]
}

/** Ensures the SQLite schema matches `EXPECTED_MIGRATIONS` without loading migration modules when already current. */
export async function ensureMigrated(payload: Payload, opts: FastMigrateOptions = {}): Promise<{ skipped: boolean }> {
  const expected = opts.expected ?? EXPECTED_MIGRATIONS
  const client = (payload.db as unknown as { client?: SqlClient }).client
  if (client?.execute) {
    try {
      const res = await client.execute('SELECT name, batch FROM payload_migrations')
      const rows = res.rows ?? []
      const applied = new Set<string>()
      let hasDevPush = false
      for (const row of rows) {
        const batch = Number(row.batch ?? 0)
        if (batch === -1) {
          hasDevPush = true
          break
        }
        if (batch > 0 && typeof row.name === 'string') {
          applied.add(row.name)
        }
      }
      if (!hasDevPush && expected.every((name) => applied.has(name))) {
        return { skipped: true }
      }
    } catch {
      // Missing payload_migrations table (fresh database) or read error: fall through to full migrate.
    }
  }

  const migrations = await (opts.loadMigrations ?? defaultLoadMigrations)()
  await payload.db.migrate({ migrations })
  return { skipped: false }
}
