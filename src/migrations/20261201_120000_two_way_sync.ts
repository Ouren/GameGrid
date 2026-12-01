import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`task_sync_targets\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`link_id\` integer NOT NULL,
  	\`target\` text NOT NULL,
  	\`state\` text DEFAULT 'clean' NOT NULL,
  	\`reason\` text,
  	\`edit_seq\` numeric,
  	\`base\` text,
  	\`mirror\` text,
  	\`since\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`link_id\`) REFERENCES \`task_links\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE INDEX \`task_sync_targets_link_idx\` ON \`task_sync_targets\` (\`link_id\`);`)
  await db.run(sql`CREATE INDEX \`task_sync_targets_updated_at_idx\` ON \`task_sync_targets\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`task_sync_targets_created_at_idx\` ON \`task_sync_targets\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`link_target_idx\` ON \`task_sync_targets\` (\`link_id\`,\`target\`);`)
  await db.run(sql`CREATE INDEX \`state_idx\` ON \`task_sync_targets\` (\`state\`);`)
  await db.run(sql`CREATE TABLE \`task_outbox\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`connection_id\` integer,
  	\`task_id\` integer,
  	\`link_id\` integer,
  	\`target\` text,
  	\`op\` text NOT NULL,
  	\`args\` text NOT NULL,
  	\`approval\` text,
  	\`base\` text,
  	\`key\` text NOT NULL,
  	\`state\` text DEFAULT 'waiting' NOT NULL,
  	\`hold_reason\` text,
  	\`attempts\` numeric DEFAULT 0,
  	\`next_attempt_at\` text,
  	\`error\` text,
  	\`result\` text,
  	\`depends_on_id\` integer,
  	\`sent_at\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`connection_id\`) REFERENCES \`task_connections\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`task_id\`) REFERENCES \`tasks\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`link_id\`) REFERENCES \`task_links\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`depends_on_id\`) REFERENCES \`task_outbox\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`task_outbox_connection_idx\` ON \`task_outbox\` (\`connection_id\`);`)
  await db.run(sql`CREATE INDEX \`task_outbox_task_idx\` ON \`task_outbox\` (\`task_id\`);`)
  await db.run(sql`CREATE INDEX \`task_outbox_link_idx\` ON \`task_outbox\` (\`link_id\`);`)
  await db.run(sql`CREATE INDEX \`task_outbox_target_idx\` ON \`task_outbox\` (\`target\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`task_outbox_key_idx\` ON \`task_outbox\` (\`key\`);`)
  await db.run(sql`CREATE INDEX \`task_outbox_state_idx\` ON \`task_outbox\` (\`state\`);`)
  await db.run(sql`CREATE INDEX \`task_outbox_depends_on_idx\` ON \`task_outbox\` (\`depends_on_id\`);`)
  await db.run(sql`CREATE INDEX \`task_outbox_updated_at_idx\` ON \`task_outbox\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`task_outbox_created_at_idx\` ON \`task_outbox\` (\`created_at\`);`)
  await db.run(sql`CREATE INDEX \`link_target_state_idx\` ON \`task_outbox\` (\`link_id\`,\`target\`,\`state\`);`)
  await db.run(sql`CREATE INDEX \`connection_state_idx\` ON \`task_outbox\` (\`connection_id\`,\`state\`);`)
  await db.run(sql`ALTER TABLE \`remote_items\` ADD \`body_truncated\` integer DEFAULT false;`)
  // Every row stored before this migration may be cut: T2 capped bodies at 64 KB of UTF-8 with no
  // flag, so a multi-byte body under GitHub's 65,536 characters can look complete. Two-way sync
  // edits none of them until a full re-read clears the flag (two-way design §2.4; lead's re-review (b)).
  await db.run(sql`UPDATE \`remote_items\` SET \`body_truncated\` = 1;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`task_sync_targets_id\` integer REFERENCES task_sync_targets(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`task_outbox_id\` integer REFERENCES task_outbox(id);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_sync_targets_id_idx\` ON \`payload_locked_documents_rels\` (\`task_sync_targets_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_outbox_id_idx\` ON \`payload_locked_documents_rels\` (\`task_outbox_id\`);`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // Written by hand in the style of tasks_t2's down(), not the generated table rebuild: rebuilding
  // payload_locked_documents_rels turns its column foreign keys into table ones, and then the earlier
  // migrations' down() can no longer drop their own columns.
  await db.run(sql`DROP INDEX \`payload_locked_documents_rels_task_sync_targets_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` DROP COLUMN \`task_sync_targets_id\`;`)
  await db.run(sql`DROP INDEX \`payload_locked_documents_rels_task_outbox_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` DROP COLUMN \`task_outbox_id\`;`)
  await db.run(sql`DROP TABLE \`task_sync_targets\`;`)
  await db.run(sql`DROP TABLE \`task_outbox\`;`)
  await db.run(sql`ALTER TABLE \`remote_items\` DROP COLUMN \`body_truncated\`;`)
}
