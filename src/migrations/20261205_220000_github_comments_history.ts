import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Adds TaskLinkComments (`task_link_comments`) for two-way GitHub issue comments sync
 * and read-only issue history cache (`remote_items.events`, `remote_items.events_etag`).
 * `task_link_comments.link_id` cascades on `task_links` delete (unlink preserves local notes);
 * `task_link_comments.note_id` uses ON DELETE SET NULL so `delete_on_github` survives local note deletion.
 */
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`task_link_comments\` (
	\`id\` integer PRIMARY KEY NOT NULL,
	\`link_id\` integer NOT NULL,
	\`note_id\` integer,
	\`remote_id\` text,
	\`agreed_key\` text,
	\`remote_author\` text,
	\`remote_created_at\` text,
	\`remote_updated_at\` text,
	\`remote_body_markdown\` text,
	\`remote_body_doc\` text,
	\`remote_body_truncated\` integer DEFAULT false,
	\`remote_body_unmappable\` integer DEFAULT false,
	\`opt_in\` integer DEFAULT false,
	\`gone_on_remote\` integer DEFAULT false,
	\`delete_on_github\` integer DEFAULT false,
	\`unsure_create\` integer DEFAULT false,
	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
	FOREIGN KEY (\`link_id\`) REFERENCES \`task_links\`(\`id\`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (\`note_id\`) REFERENCES \`notes\`(\`id\`) ON UPDATE no action ON DELETE set null
);`)
  await db.run(sql`CREATE INDEX \`task_link_comments_link_idx\` ON \`task_link_comments\` (\`link_id\`);`)
  await db.run(sql`CREATE INDEX \`task_link_comments_note_idx\` ON \`task_link_comments\` (\`note_id\`);`)
  await db.run(sql`CREATE INDEX \`task_link_comments_updated_at_idx\` ON \`task_link_comments\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`task_link_comments_created_at_idx\` ON \`task_link_comments\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`link_note_idx\` ON \`task_link_comments\` (\`link_id\`,\`note_id\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`link_remoteId_idx\` ON \`task_link_comments\` (\`link_id\`,\`remote_id\`);`)
  await db.run(sql`ALTER TABLE \`remote_items\` ADD \`events\` text;`)
  await db.run(sql`ALTER TABLE \`remote_items\` ADD \`events_etag\` text;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`task_link_comments_id\` integer REFERENCES task_link_comments(id);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_link_comments_id_idx\` ON \`payload_locked_documents_rels\` (\`task_link_comments_id\`);`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP INDEX \`payload_locked_documents_rels_task_link_comments_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` DROP COLUMN \`task_link_comments_id\`;`)
  await db.run(sql`DROP TABLE \`task_link_comments\`;`)
  await db.run(sql`ALTER TABLE \`remote_items\` DROP COLUMN \`events_etag\`;`)
  await db.run(sql`ALTER TABLE \`remote_items\` DROP COLUMN \`events\`;`)
}
