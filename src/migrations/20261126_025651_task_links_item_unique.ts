import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * One remote item links to at most one task (T2 review finding 11): the database's backstop behind
 * the engine's own refusal. The index swap is as generated; the check before it is by hand. Nothing
 * should ever have stored two links to one item, so if something did, this stops and says where. It
 * removes nothing: which link to keep is not a migration's choice.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  const shared = await db.all<{ item: number; links: string }>(
    sql`SELECT \`remote_item_id\` AS item, group_concat(\`id\`) AS links FROM \`task_links\` GROUP BY \`remote_item_id\` HAVING count(*) > 1 ORDER BY \`remote_item_id\``,
  )
  if (shared.length) {
    const named = shared.slice(0, 10).map((s) => `remote item ${s.item}: links ${s.links}`).join('; ')
    throw new Error(`task_links_item_unique: ${shared.length} remote item(s) have more than one task link, and nothing was changed (${named})`)
  }
  await db.run(sql`DROP INDEX \`task_links_remote_item_idx\`;`)
  await db.run(sql`CREATE UNIQUE INDEX \`task_links_remote_item_idx\` ON \`task_links\` (\`remote_item_id\`);`)
}

/** The plain index tasks_t2 made. */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP INDEX \`task_links_remote_item_idx\`;`)
  await db.run(sql`CREATE INDEX \`task_links_remote_item_idx\` ON \`task_links\` (\`remote_item_id\`);`)
}
