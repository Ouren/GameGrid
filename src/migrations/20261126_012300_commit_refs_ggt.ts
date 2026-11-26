import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Data only (docs/contracts/tasks-t2.md §5). Commits stored before T2 had only their `GG-<n>` refs
 * read; this reads `explicit_refs` again from each stored message, so they get `GGT-<n>` too.
 * Safe to run again: only rows whose value differs are written. The pattern is a copy of the one in
 * src/git/scan.ts on purpose: a migration must keep doing what it did when it shipped.
 */
const PATTERN = /\b(GGT?)-(\d{1,9})\b/g
const refsIn = (message: string): string[] => [...new Set([...message.matchAll(PATTERN)].map((m) => `${m[1]}-${Number(m[2])}`))]

/** Rows read at a time: a long history must not be held in memory at once. */
const PAGE = 1000

type Db = MigrateUpArgs['db']
type Row = { id: number; message: string | null; refs: string | null }

/** Walks the commits that can hold a ref, by id, and writes what `next` says where it differs. */
async function rewrite(db: Db, next: (row: Row) => string[]): Promise<void> {
  let after = 0
  for (;;) {
    // LIKE ignores case, so this lets through more than the pattern matches, never less.
    const rows = await db.all<Row>(
      sql`SELECT \`id\`, \`message\`, \`explicit_refs\` AS refs FROM \`git_commits\` WHERE \`id\` > ${after} AND (\`message\` LIKE '%GG%' OR \`explicit_refs\` LIKE '%GG%') ORDER BY \`id\` LIMIT ${PAGE}`,
    )
    for (const row of rows) {
      const value = JSON.stringify(next(row))
      if (value !== row.refs) await db.run(sql`UPDATE \`git_commits\` SET \`explicit_refs\` = ${value} WHERE \`id\` = ${row.id}`)
    }
    if (rows.length < PAGE) return
    after = rows[rows.length - 1]!.id
  }
}

const stored = (refs: string | null): string[] => {
  try {
    const value: unknown = JSON.parse(refs ?? '[]')
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await rewrite(db, (row) => refsIn(row.message ?? ''))
}

/** Keeps only the `GG-` entries, which is all the code before T2 knew. */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await rewrite(db as Db, (row) => stored(row.refs).filter((ref) => ref.startsWith('GG-')))
}
