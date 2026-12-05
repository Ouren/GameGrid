import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE INDEX IF NOT EXISTS \`file_metadata_analyzer_idx\` ON \`file_metadata\` (\`analyzer\`);`)
  await db.run(sql`CREATE INDEX IF NOT EXISTS \`file_metadata_thumbnail_key_idx\` ON \`file_metadata\` (\`thumbnail_key\`);`)
  await db.run(sql`CREATE INDEX IF NOT EXISTS \`sourceId_status_class_idx\` ON \`files\` (\`source_id\`,\`status\`,\`class\`);`)
  await db.run(sql`CREATE INDEX IF NOT EXISTS \`status_class_ext_idx\` ON \`files\` (\`status\`,\`class\`,\`ext\`);`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP INDEX IF EXISTS \`status_class_ext_idx\`;`)
  await db.run(sql`DROP INDEX IF EXISTS \`sourceId_status_class_idx\`;`)
  await db.run(sql`DROP INDEX IF EXISTS \`file_metadata_thumbnail_key_idx\`;`)
  await db.run(sql`DROP INDEX IF EXISTS \`file_metadata_analyzer_idx\`;`)
}
