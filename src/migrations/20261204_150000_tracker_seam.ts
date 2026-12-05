import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Widen-only migration for the modular tracker seam: existing 'github' rows are untouched.
 * Adds optional self-hosted instance URL, providerConfig, non-numeric remoteKey, and VCS remoteProvider.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`task_connections\` ADD \`instance_url\` text;`)
  await db.run(sql`ALTER TABLE \`task_connections\` ADD \`provider_config\` text;`)
  await db.run(sql`ALTER TABLE \`remote_items\` ADD \`remote_key\` text;`)
  await db.run(sql`ALTER TABLE \`git_repos\` ADD \`remote_provider\` text;`)
  await db.run(sql`ALTER TABLE \`git_repos\` ADD \`instance_url\` text;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`git_repos\` DROP COLUMN \`instance_url\`;`)
  await db.run(sql`ALTER TABLE \`git_repos\` DROP COLUMN \`remote_provider\`;`)
  await db.run(sql`ALTER TABLE \`remote_items\` DROP COLUMN \`remote_key\`;`)
  await db.run(sql`ALTER TABLE \`task_connections\` DROP COLUMN \`provider_config\`;`)
  await db.run(sql`ALTER TABLE \`task_connections\` DROP COLUMN \`instance_url\`;`)
}
