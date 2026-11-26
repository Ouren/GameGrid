import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`task_links\` ADD \`error_kind\` text;`)
  await db.run(sql`ALTER TABLE \`task_links\` ADD \`last_error_at\` text;`)
  await db.run(sql`ALTER TABLE \`task_links\` ADD \`error_count\` numeric DEFAULT 0;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`task_links\` DROP COLUMN \`error_kind\`;`)
  await db.run(sql`ALTER TABLE \`task_links\` DROP COLUMN \`last_error_at\`;`)
  await db.run(sql`ALTER TABLE \`task_links\` DROP COLUMN \`error_count\`;`)
}
