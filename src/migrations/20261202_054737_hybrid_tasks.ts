import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * One task, one issue (docs/integrations/github-hybrid-tasks.md): a task's start date and effort, the
 * mirror's Issue Field values, and a connection's Issue Field names and definitions. The task status
 * 'cancelled' needs no column change (a select is text).
 */

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`task_connections\` ADD \`issue_fields\` text;`)
  await db.run(sql`ALTER TABLE \`remote_items\` ADD \`field_values\` text;`)
  await db.run(sql`ALTER TABLE \`tasks\` ADD \`start_date\` text;`)
  await db.run(sql`ALTER TABLE \`tasks\` ADD \`effort\` text;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Back to a status the earlier schema accepts: cancelled work is over, as done is.
  await db.run(sql`UPDATE \`tasks\` SET \`status\` = 'done' WHERE \`status\` = 'cancelled';`)
  await db.run(sql`ALTER TABLE \`task_connections\` DROP COLUMN \`issue_fields\`;`)
  await db.run(sql`ALTER TABLE \`remote_items\` DROP COLUMN \`field_values\`;`)
  await db.run(sql`ALTER TABLE \`tasks\` DROP COLUMN \`start_date\`;`)
  await db.run(sql`ALTER TABLE \`tasks\` DROP COLUMN \`effort\`;`)
}
