import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Wave 4B pipeline steps (`versions.step`, `tasks.step`) and task dependency links (`tasks.blockedBy` -> `tasks_rels.tasks_id`).
 * Will be folded into the single `v1.3` baseline migration in Batch 4-3.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`versions\` ADD \`step\` text;`)
  await db.run(sql`CREATE INDEX \`versions_step_idx\` ON \`versions\` (\`step\`);`)
  await db.run(sql`ALTER TABLE \`tasks\` ADD \`step\` text;`)
  await db.run(sql`CREATE INDEX \`tasks_step_idx\` ON \`tasks\` (\`step\`);`)
  await db.run(sql`ALTER TABLE \`tasks_rels\` ADD \`tasks_id\` integer REFERENCES tasks(id) ON DELETE cascade;`)
  await db.run(sql`CREATE INDEX \`tasks_rels_tasks_id_idx\` ON \`tasks_rels\` (\`tasks_id\`);`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP INDEX \`tasks_rels_tasks_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`tasks_rels\` DROP COLUMN \`tasks_id\`;`)
  await db.run(sql`DROP INDEX \`tasks_step_idx\`;`)
  await db.run(sql`ALTER TABLE \`tasks\` DROP COLUMN \`step\`;`)
  await db.run(sql`DROP INDEX \`versions_step_idx\`;`)
  await db.run(sql`ALTER TABLE \`versions\` DROP COLUMN \`step\`;`)
}
