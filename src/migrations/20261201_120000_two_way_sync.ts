import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * GitHub issue writes (1.1, docs/integrations/github-two-way-sync.md revision 7). The mirror flags a
 * description it may hold cut (editable from GameGrid only once read in full), and a connection keeps
 * the creates it started and has no answer for.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`remote_items\` ADD \`body_truncated\` integer DEFAULT false;`)
  // Every row stored before this migration may be cut: T2 capped bodies at 64 KB of UTF-8 with no
  // flag, so a multi-byte body under GitHub's 65,536 characters can look complete. None is editable
  // until a full re-read clears the flag (design §2, §3.3).
  await db.run(sql`UPDATE \`remote_items\` SET \`body_truncated\` = 1;`)
  // Creates started and not answered yet (design §3.4): the next Create of that task warns.
  await db.run(sql`ALTER TABLE \`task_connections\` ADD \`pending_creates\` text DEFAULT '[]';`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Back to values 1.0's schema accepts: edits off, and a write's change-log rows as the person's own.
  await db.run(sql`UPDATE \`task_connections\` SET \`mode\` = 'read' WHERE \`mode\` = 'two-way';`)
  await db.run(sql`UPDATE \`task_events\` SET \`source\` = 'local' WHERE \`source\` = 'sent';`)
  await db.run(sql`ALTER TABLE \`task_connections\` DROP COLUMN \`pending_creates\`;`)
  await db.run(sql`ALTER TABLE \`remote_items\` DROP COLUMN \`body_truncated\`;`)
}
