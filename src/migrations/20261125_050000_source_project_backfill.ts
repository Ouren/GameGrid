import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Data only, no schema change. Folders added before sources got a project by default have none, so
 * naming and audits saw no files. When there is exactly one project they can only belong to it.
 * With none or several they stay unassigned: the user chooses.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`UPDATE \`folder_sources\` SET \`project_id\` = (SELECT \`id\` FROM \`projects\`) WHERE \`project_id\` IS NULL AND (SELECT count(*) FROM \`projects\`) = 1;`)
}

/** Nothing to undo: which sources had no project is not recorded, and the assignment is a valid one. */
export async function down(_args: MigrateDownArgs): Promise<void> {}
