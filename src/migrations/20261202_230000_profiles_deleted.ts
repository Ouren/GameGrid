import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Deleting a profile marks it (src/profiles/remove.ts): its notes and history keep their name. A name is
 * unique only among the profiles in use, so the index leaves the deleted ones out.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`profiles\` ADD \`deleted_at\` text;`)
  await db.run(sql`DROP INDEX \`profiles_name_idx\`;`)
  await db.run(sql`CREATE UNIQUE INDEX \`profiles_name_in_use_idx\` ON \`profiles\` (\`name\`) WHERE \`deleted_at\` IS NULL;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // The earlier schema has only profiles in use, each name once: a deleted one comes back under a name of its own.
  await db.run(sql`UPDATE \`profiles\` SET \`name\` = substr(\`name\`, 1, 35) || ' (deleted ' || \`id\` || ')' WHERE \`deleted_at\` IS NOT NULL;`)
  await db.run(sql`DROP INDEX \`profiles_name_in_use_idx\`;`)
  await db.run(sql`CREATE UNIQUE INDEX \`profiles_name_idx\` ON \`profiles\` (\`name\`);`)
  await db.run(sql`ALTER TABLE \`profiles\` DROP COLUMN \`deleted_at\`;`)
}
