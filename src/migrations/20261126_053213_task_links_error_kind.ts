import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`task_links\` ADD \`error_kind\` text;`)
  await db.run(sql`ALTER TABLE \`task_links\` ADD \`last_error_at\` text;`)
  await db.run(sql`ALTER TABLE \`task_links\` ADD \`error_count\` numeric DEFAULT 0;`)
  // Links already in 'error' (written before errorKind existed) are retried from the mirror as
  // before: kind 'apply', with no lastErrorAt, so the next pass tries them at once (lead S2 review,
  // finding 6). Retrying an old fetch error from the mirror does no harm.
  await db.run(sql`UPDATE \`task_links\` SET \`error_kind\` = 'apply', \`error_count\` = 1 WHERE \`sync_state\` = 'error' AND \`error_kind\` IS NULL;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`task_links\` DROP COLUMN \`error_kind\`;`)
  await db.run(sql`ALTER TABLE \`task_links\` DROP COLUMN \`last_error_at\`;`)
  await db.run(sql`ALTER TABLE \`task_links\` DROP COLUMN \`error_count\`;`)
}
