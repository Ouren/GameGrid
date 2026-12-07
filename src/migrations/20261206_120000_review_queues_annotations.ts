import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Wave 3B Review Queues (`playlists`) and spatial/timecode note pins (`notes.annotation`).
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`playlists\` (
	\`id\` integer PRIMARY KEY NOT NULL,
	\`project_id\` integer NOT NULL,
	\`name\` text NOT NULL,
	\`description\` text,
	\`kind\` text DEFAULT 'manual' NOT NULL,
	\`version_ids\` text,
	\`filter\` text,
	\`created_by_id\` integer,
	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (\`project_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (\`created_by_id\`) REFERENCES \`profiles\`(\`id\`) ON UPDATE no action ON DELETE set null
);`)
  await db.run(sql`CREATE INDEX \`playlists_project_idx\` ON \`playlists\` (\`project_id\`);`)
  await db.run(sql`CREATE INDEX \`playlists_created_by_idx\` ON \`playlists\` (\`created_by_id\`);`)
  await db.run(sql`CREATE INDEX \`playlists_updated_at_idx\` ON \`playlists\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`playlists_created_at_idx\` ON \`playlists\` (\`created_at\`);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`playlists_id\` integer REFERENCES playlists(id);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_playlists_id_idx\` ON \`payload_locked_documents_rels\` (\`playlists_id\`);`)
  await db.run(sql`ALTER TABLE \`notes\` ADD \`annotation\` text;`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`ALTER TABLE \`notes\` DROP COLUMN \`annotation\`;`)
  await db.run(sql`DROP INDEX \`payload_locked_documents_rels_playlists_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` DROP COLUMN \`playlists_id\`;`)
  await db.run(sql`DROP TABLE \`playlists\`;`)
}
