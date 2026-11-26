import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Tasks T2 (docs/contracts/tasks-t2.md §1). Generated, then changed by hand:
 *  - the new tables' foreign keys cascade. As generated they were "set null" on NOT NULL columns,
 *    so deleting a parent that still had rows failed. src/tasks deletes the rows itself; this is
 *    only the backstop. The snapshot beside this file says the same, and so does the schema
 *    (taskSyncCascades in src/collections/TaskSync.ts), so later generated migrations keep it.
 *  - down() drops only what up() added. The generated one rebuilt payload_locked_documents_rels,
 *    after which tasks_t1's down() could no longer drop its columns.
 */

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`task_connections\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`project_id\` integer NOT NULL,
  	\`provider\` text NOT NULL,
  	\`account_id\` text NOT NULL,
  	\`account_user_id\` numeric,
  	\`repos\` text DEFAULT '[]',
  	\`mode\` text DEFAULT 'read' NOT NULL,
  	\`poll_sec\` numeric DEFAULT 300 NOT NULL,
  	\`login_map\` text DEFAULT '[]',
  	\`cursor\` text DEFAULT '{}',
  	\`state\` text DEFAULT 'idle' NOT NULL,
  	\`last_polled_at\` text,
  	\`last_error\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`project_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE INDEX \`task_connections_project_idx\` ON \`task_connections\` (\`project_id\`);`)
  await db.run(sql`CREATE INDEX \`task_connections_updated_at_idx\` ON \`task_connections\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`task_connections_created_at_idx\` ON \`task_connections\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`project_provider_idx\` ON \`task_connections\` (\`project_id\`,\`provider\`);`)
  await db.run(sql`CREATE TABLE \`remote_items\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`connection_id\` integer NOT NULL,
  	\`remote_id\` text NOT NULL,
  	\`repo\` text NOT NULL,
  	\`number\` numeric NOT NULL,
  	\`kind\` text,
  	\`state\` text,
  	\`state_reason\` text,
  	\`title\` text,
  	\`body_markdown\` text,
  	\`labels\` text,
  	\`assignees\` text,
  	\`milestone\` text,
  	\`url\` text,
  	\`remote_updated_at\` text,
  	\`missing\` integer DEFAULT false,
  	\`last_seen_at\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`connection_id\`) REFERENCES \`task_connections\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE INDEX \`remote_items_connection_idx\` ON \`remote_items\` (\`connection_id\`);`)
  await db.run(sql`CREATE INDEX \`remote_items_updated_at_idx\` ON \`remote_items\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`remote_items_created_at_idx\` ON \`remote_items\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`connection_repo_number_idx\` ON \`remote_items\` (\`connection_id\`,\`repo\`,\`number\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`connection_remoteId_idx\` ON \`remote_items\` (\`connection_id\`,\`remote_id\`);`)
  await db.run(sql`CREATE INDEX \`connection_remoteUpdatedAt_idx\` ON \`remote_items\` (\`connection_id\`,\`remote_updated_at\`);`)
  await db.run(sql`CREATE TABLE \`task_links\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`task_id\` integer NOT NULL,
  	\`connection_id\` integer NOT NULL,
  	\`remote_item_id\` integer NOT NULL,
  	\`base\` text,
  	\`sync_state\` text DEFAULT 'linked' NOT NULL,
  	\`linked_at\` text,
  	\`last_synced_at\` text,
  	\`last_error\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`task_id\`) REFERENCES \`tasks\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`connection_id\`) REFERENCES \`task_connections\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`remote_item_id\`) REFERENCES \`remote_items\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE UNIQUE INDEX \`task_links_task_idx\` ON \`task_links\` (\`task_id\`);`)
  await db.run(sql`CREATE INDEX \`task_links_connection_idx\` ON \`task_links\` (\`connection_id\`);`)
  await db.run(sql`CREATE INDEX \`task_links_remote_item_idx\` ON \`task_links\` (\`remote_item_id\`);`)
  await db.run(sql`CREATE INDEX \`task_links_updated_at_idx\` ON \`task_links\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`task_links_created_at_idx\` ON \`task_links\` (\`created_at\`);`)
  await db.run(sql`ALTER TABLE \`task_events\` ADD \`source\` text DEFAULT 'local';`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`task_connections_id\` integer REFERENCES task_connections(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`remote_items_id\` integer REFERENCES remote_items(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`task_links_id\` integer REFERENCES task_links(id);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_connections_id_idx\` ON \`payload_locked_documents_rels\` (\`task_connections_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_remote_items_id_idx\` ON \`payload_locked_documents_rels\` (\`remote_items_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_links_id_idx\` ON \`payload_locked_documents_rels\` (\`task_links_id\`);`)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP INDEX \`payload_locked_documents_rels_task_connections_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` DROP COLUMN \`task_connections_id\`;`)
  await db.run(sql`DROP INDEX \`payload_locked_documents_rels_remote_items_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` DROP COLUMN \`remote_items_id\`;`)
  await db.run(sql`DROP INDEX \`payload_locked_documents_rels_task_links_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` DROP COLUMN \`task_links_id\`;`)
  // Children first.
  await db.run(sql`DROP TABLE \`task_links\`;`)
  await db.run(sql`DROP TABLE \`remote_items\`;`)
  await db.run(sql`DROP TABLE \`task_connections\`;`)
  await db.run(sql`ALTER TABLE \`task_events\` DROP COLUMN \`source\`;`)
}
