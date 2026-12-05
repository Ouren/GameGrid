import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Adds persisted offline resend queue (`task_connections.pending_sends`) and cached live PR state
 * (`remote_items.pull_state_cache`) for Plan 3 GitHub depth.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`task_connections\` ADD \`pending_sends\` text DEFAULT '[]';`)
  await db.run(sql`ALTER TABLE \`remote_items\` ADD \`pull_state_cache\` text;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`remote_items\` DROP COLUMN \`pull_state_cache\`;`)
  await db.run(sql`ALTER TABLE \`task_connections\` DROP COLUMN \`pending_sends\`;`)
}
