import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Search over tasks, and the indexes its queries need (docs/contracts/tasks-t1.md, "Speed fixes").
 * Written by hand: the schema generator knows nothing about virtual tables or triggers, and leaves
 * both alone.
 *
 * `tasks_fts` is an FTS5 trigram index over tasks.title and tasks.description_text, keyed by the
 * task's row id. It keeps no copy of the text ("external content"): it reads it from `tasks`. It is
 * only a pre-filter for search text of 3 or more characters; the exact LIKE then runs on what it
 * returns, so it must never miss a row LIKE would find (it ignores letter case, not accents).
 *
 * SQL triggers keep it in step, so every way of writing a task is covered. Nothing else may write
 * to it: an extra insert or delete would corrupt the index. A later migration that rebuilds `tasks`
 * would silently drop the triggers, and must create them again.
 */
export async function up({ db, payload }: MigrateUpArgs): Promise<void> {
  // Composite indexes for the 20k-task queries (also by hand: the schema cannot express most).
  // From Optimizer's measurements: without the two tasks_rels ones the label and linked-file
  // filters are far over the bar, and without the covering one so are grouping and sorting by
  // milestone. A second covering index that led with the task id made text search slower.
  await db.run(sql`CREATE INDEX \`tasks_rels_labels_path_parent_idx\` ON \`tasks_rels\` (\`task_labels_id\`,\`path\`,\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`tasks_rels_files_path_parent_idx\` ON \`tasks_rels\` (\`files_id\`,\`path\`,\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`tasks_project_milestone_cover_idx\` ON \`tasks\` (\`project_id\`,\`milestone_id\`,\`status\`,\`due_date\`,\`priority\`);`)

  await db.run(sql`CREATE VIRTUAL TABLE \`tasks_fts\` USING fts5(\`title\`, \`description_text\`, content = 'tasks', content_rowid = 'id', tokenize = 'trigram');`)
  // Backfill: reads every task that exists, in one blocking statement (seconds for tens of
  // thousands of long ones), once, at the first start after the upgrade. Its time is logged.
  const startedAt = Date.now()
  await db.run(sql`INSERT INTO \`tasks_fts\` (\`tasks_fts\`) VALUES ('rebuild');`)
  payload.logger.info(`task search: indexed the existing tasks in ${Date.now() - startedAt} ms`)
  // With external content, a row leaves the index by naming exactly the text it was indexed with.
  await db.run(sql`CREATE TRIGGER \`tasks_fts_insert\` AFTER INSERT ON \`tasks\` BEGIN
    INSERT INTO \`tasks_fts\` (\`rowid\`, \`title\`, \`description_text\`) VALUES (new.\`id\`, new.\`title\`, new.\`description_text\`);
  END;`)
  await db.run(sql`CREATE TRIGGER \`tasks_fts_delete\` AFTER DELETE ON \`tasks\` BEGIN
    INSERT INTO \`tasks_fts\` (\`tasks_fts\`, \`rowid\`, \`title\`, \`description_text\`) VALUES ('delete', old.\`id\`, old.\`title\`, old.\`description_text\`);
  END;`)
  // A save rewrites every column; the text is reindexed only when it (or the row id) changes.
  await db.run(sql`CREATE TRIGGER \`tasks_fts_update\` AFTER UPDATE ON \`tasks\`
    WHEN old.\`id\` IS NOT new.\`id\` OR old.\`title\` IS NOT new.\`title\` OR old.\`description_text\` IS NOT new.\`description_text\` BEGIN
    INSERT INTO \`tasks_fts\` (\`tasks_fts\`, \`rowid\`, \`title\`, \`description_text\`) VALUES ('delete', old.\`id\`, old.\`title\`, old.\`description_text\`);
    INSERT INTO \`tasks_fts\` (\`rowid\`, \`title\`, \`description_text\`) VALUES (new.\`id\`, new.\`title\`, new.\`description_text\`);
  END;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Triggers first: they write to the table. Dropping the virtual table also removes the tables
  // FTS5 keeps behind it.
  await db.run(sql`DROP TRIGGER \`tasks_fts_insert\`;`)
  await db.run(sql`DROP TRIGGER \`tasks_fts_delete\`;`)
  await db.run(sql`DROP TRIGGER \`tasks_fts_update\`;`)
  await db.run(sql`DROP TABLE \`tasks_fts\`;`)
  await db.run(sql`DROP INDEX \`tasks_project_milestone_cover_idx\`;`)
  await db.run(sql`DROP INDEX \`tasks_rels_files_path_parent_idx\`;`)
  await db.run(sql`DROP INDEX \`tasks_rels_labels_path_parent_idx\`;`)
}
