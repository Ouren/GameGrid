import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * GitHub's built-in issue status (docs/integrations/github-status.md): the mirror keeps its name and
 * category. The task statuses 'backlog' and 'in-review' need no column change (a select is text).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`remote_items\` ADD \`status_name\` text;`)
  await db.run(sql`ALTER TABLE \`remote_items\` ADD \`status_category\` text;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Back to statuses the earlier schema accepts.
  await db.run(sql`UPDATE \`tasks\` SET \`status\` = 'todo' WHERE \`status\` = 'backlog';`)
  await db.run(sql`UPDATE \`tasks\` SET \`status\` = 'in-progress' WHERE \`status\` = 'in-review';`)
  await db.run(sql`ALTER TABLE \`remote_items\` DROP COLUMN \`status_category\`;`)
  await db.run(sql`ALTER TABLE \`remote_items\` DROP COLUMN \`status_name\`;`)
}
