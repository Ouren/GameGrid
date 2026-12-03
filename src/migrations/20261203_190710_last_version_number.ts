import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`assets\` ADD \`last_version_number\` numeric DEFAULT 0;`)
  // An existing asset remembers the highest version number it has now, so a later delete cannot free it.
  await db.run(sql`UPDATE \`assets\` SET \`last_version_number\` = COALESCE((SELECT MAX(\`number\`) FROM \`versions\` WHERE \`versions\`.\`asset_id\` = \`assets\`.\`id\`), 0);`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`assets\` DROP COLUMN \`last_version_number\`;`)
}
