import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`notes\` ADD \`profile_id\` integer REFERENCES profiles(id);`)
  await db.run(sql`ALTER TABLE \`notes\` ADD \`deleted\` integer DEFAULT false;`)
  await db.run(sql`CREATE INDEX \`notes_profile_idx\` ON \`notes\` (\`profile_id\`);`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // Not a table rebuild: `PRAGMA foreign_keys=OFF` does nothing inside the migration's transaction,
  // so dropping the old table ran its ON DELETE actions and erased reply links and note targets.
  await db.run(sql`DROP INDEX \`notes_profile_idx\`;`)
  await db.run(sql`ALTER TABLE \`notes\` DROP COLUMN \`profile_id\`;`)
  await db.run(sql`ALTER TABLE \`notes\` DROP COLUMN \`deleted\`;`)
}
