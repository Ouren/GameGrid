import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`files\` ADD \`naming_status\` text;`)
  await db.run(sql`ALTER TABLE \`files\` ADD \`naming_severity\` text;`)
  await db.run(sql`CREATE INDEX \`files_naming_status_idx\` ON \`files\` (\`naming_status\`);`)
  await db.run(sql`CREATE INDEX \`files_naming_severity_idx\` ON \`files\` (\`naming_severity\`);`)
  // Results already stored get their columns now. (A naming pass would also repair them.)
  await db.run(sql`UPDATE \`files\` SET \`naming_status\` = json_extract(m.\`data\`, '$.status'), \`naming_severity\` = json_extract(m.\`data\`, '$.severity') FROM \`file_metadata\` AS m WHERE m.\`analyzer\` = 'naming' AND CAST(m.\`file_record_id\` AS INTEGER) = \`files\`.\`id\`;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP INDEX \`files_naming_status_idx\`;`)
  await db.run(sql`DROP INDEX \`files_naming_severity_idx\`;`)
  await db.run(sql`ALTER TABLE \`files\` DROP COLUMN \`naming_status\`;`)
  await db.run(sql`ALTER TABLE \`files\` DROP COLUMN \`naming_severity\`;`)
}
