import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Adds optional project-level default tracker connection and repository for online-first task creation.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`projects\` ADD \`default_connection\` numeric;`)
  await db.run(sql`ALTER TABLE \`projects\` ADD \`default_repo\` text;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`projects\` DROP COLUMN \`default_repo\`;`)
  await db.run(sql`ALTER TABLE \`projects\` DROP COLUMN \`default_connection\`;`)
}
