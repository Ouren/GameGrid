import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Tasks get a lasting number that is never reused: SQLite hands a deleted newest row's id to the
 * next one, which then inherited the old task's change log. Additive only; nothing is rebuilt.
 * Existing tasks keep their id as their number, so the log written so far still matches them.
 * `counters` is plain SQL, not a collection: only server code touches it.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`tasks\` ADD \`ref\` integer;`)
  await db.run(sql`UPDATE \`tasks\` SET \`ref\` = \`id\`;`)
  await db.run(sql`CREATE TABLE IF NOT EXISTS \`counters\` (\`name\` text PRIMARY KEY NOT NULL, \`value\` integer NOT NULL);`)
  // The highest number already in use: a live task's, or one the log remembers from a deleted task.
  await db.run(sql`INSERT INTO \`counters\` (\`name\`, \`value\`) SELECT 'task-ref', max(coalesce((SELECT max(\`id\`) FROM \`tasks\`), 0), coalesce((SELECT max(\`task\`) FROM \`task_events\`), 0));`)
  await db.run(sql`CREATE UNIQUE INDEX \`tasks_ref_idx\` ON \`tasks\` (\`ref\`);`)
}

/** The `counters` table itself stays: removing the row is enough. */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP INDEX \`tasks_ref_idx\`;`)
  await db.run(sql`ALTER TABLE \`tasks\` DROP COLUMN \`ref\`;`)
  await db.run(sql`DELETE FROM \`counters\` WHERE \`name\` = 'task-ref';`)
}
