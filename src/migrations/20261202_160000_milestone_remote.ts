import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Milestones read from the tracker (docs/integrations/github-hybrid-tasks.md, 1a): a description, and which
 * of the tracker's milestones each one is.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`milestones\` ADD \`description\` text;`)
  await db.run(sql`ALTER TABLE \`milestones\` ADD \`remote\` text;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`milestones\` DROP COLUMN \`remote\`;`)
  await db.run(sql`ALTER TABLE \`milestones\` DROP COLUMN \`description\`;`)
}
