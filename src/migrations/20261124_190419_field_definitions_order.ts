import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`field_definitions\` ADD \`order\` numeric;`)
  // Definitions that already exist keep the order they were created in: each one's position is its id.
  await db.run(sql`UPDATE \`field_definitions\` SET \`order\` = \`id\` WHERE \`order\` IS NULL;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`field_definitions\` DROP COLUMN \`order\`;`)
}
