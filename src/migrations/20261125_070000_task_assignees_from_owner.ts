import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Data only. Tasks used to name their owner in free text. Where that text names exactly one
 * profile, the profile becomes an assignee; `owner` is kept either way. Safe to run again, and it
 * writes no change-log rows.
 */

/** Names match after trimming, Unicode normalisation and lower-casing (SQLite's lower() is ASCII only). */
const key = (name: string): string => name.trim().normalize('NFC').toLowerCase()

export async function up({ db }: MigrateUpArgs): Promise<void> {
  const profiles = await db.all<{ id: number; name: string }>(sql`SELECT \`id\`, \`name\` FROM \`profiles\``)
  /** key -> the one profile with that name, or null when several have it (a guess could be wrong). */
  const byName = new Map<string, number | null>()
  for (const p of profiles) byName.set(key(p.name), byName.has(key(p.name)) ? null : p.id)

  const tasks = await db.all<{ id: number; owner: string }>(sql`SELECT \`id\`, \`owner\` FROM \`tasks\` WHERE \`owner\` IS NOT NULL`)
  for (const task of tasks) {
    const profile = byName.get(key(task.owner))
    if (!profile) continue
    const assigned = await db.all<{ position: number | null; profile: number }>(
      sql`SELECT \`order\` AS position, \`profiles_id\` AS profile FROM \`tasks_rels\` WHERE \`parent_id\` = ${task.id} AND \`path\` = 'assignees'`,
    )
    if (assigned.some((a) => a.profile === profile)) continue
    const next = Math.max(0, ...assigned.map((a) => a.position ?? 0)) + 1
    await db.run(sql`INSERT INTO \`tasks_rels\` (\`order\`, \`parent_id\`, \`path\`, \`profiles_id\`) VALUES (${next}, ${task.id}, 'assignees', ${profile})`)
  }
}

/** Nothing to undo: `owner` was never changed, and the schema migration's down() drops the assignees. */
export async function down(_args: MigrateDownArgs): Promise<void> {}
