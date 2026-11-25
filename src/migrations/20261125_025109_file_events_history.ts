import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`file_events\` ADD \`source_id\` text;`)
  await db.run(sql`ALTER TABLE \`file_events\` ADD \`prev_size\` numeric;`)
  await db.run(sql`ALTER TABLE \`file_events\` ADD \`size\` numeric;`)
  await db.run(sql`ALTER TABLE \`file_events\` ADD \`prev_checksum\` text;`)
  await db.run(sql`ALTER TABLE \`file_events\` ADD \`checksum\` text;`)
  await db.run(sql`CREATE INDEX \`sourceId_at_idx\` ON \`file_events\` (\`source_id\`,\`at\`);`)
  // Older events get their file's source, so the source filter covers them too. Sizes and
  // checksums of past events were never recorded and stay empty.
  await db.run(sql`UPDATE \`file_events\` SET \`source_id\` = (SELECT \`source_id\` FROM \`files\` WHERE \`files\`.\`id\` = CAST(\`file_events\`.\`file_record_id\` AS INTEGER));`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP INDEX \`sourceId_at_idx\`;`)
  await db.run(sql`ALTER TABLE \`file_events\` DROP COLUMN \`source_id\`;`)
  await db.run(sql`ALTER TABLE \`file_events\` DROP COLUMN \`prev_size\`;`)
  await db.run(sql`ALTER TABLE \`file_events\` DROP COLUMN \`size\`;`)
  await db.run(sql`ALTER TABLE \`file_events\` DROP COLUMN \`prev_checksum\`;`)
  await db.run(sql`ALTER TABLE \`file_events\` DROP COLUMN \`checksum\`;`)
}
