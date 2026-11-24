import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`files\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`source_id\` text NOT NULL,
  	\`rel_path\` text NOT NULL,
  	\`identity_key\` text NOT NULL,
  	\`name\` text NOT NULL,
  	\`ext\` text,
  	\`kind\` text DEFAULT 'file' NOT NULL,
  	\`class\` text NOT NULL,
  	\`asset_type\` text NOT NULL,
  	\`size\` numeric NOT NULL,
  	\`mtime_ms\` numeric NOT NULL,
  	\`file_id\` text,
  	\`checksum\` text,
  	\`status\` text DEFAULT 'present' NOT NULL,
  	\`first_seen_at\` text NOT NULL,
  	\`last_seen_at\` text NOT NULL,
  	\`last_hashed_at\` text,
  	\`error_code\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  );
  `)
  await db.run(sql`CREATE INDEX \`files_updated_at_idx\` ON \`files\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`files_created_at_idx\` ON \`files\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`sourceId_identityKey_idx\` ON \`files\` (\`source_id\`,\`identity_key\`);`)
  await db.run(sql`CREATE INDEX \`checksum_idx\` ON \`files\` (\`checksum\`);`)
  await db.run(sql`CREATE INDEX \`sourceId_fileId_idx\` ON \`files\` (\`source_id\`,\`file_id\`);`)
  await db.run(sql`CREATE INDEX \`sourceId_status_idx\` ON \`files\` (\`source_id\`,\`status\`);`)
  await db.run(sql`CREATE TABLE \`file_events\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`file_record_id\` text NOT NULL,
  	\`type\` text NOT NULL,
  	\`from_path\` text,
  	\`to_path\` text,
  	\`at\` text NOT NULL,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  );
  `)
  await db.run(sql`CREATE INDEX \`file_events_updated_at_idx\` ON \`file_events\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`file_events_created_at_idx\` ON \`file_events\` (\`created_at\`);`)
  await db.run(sql`CREATE INDEX \`fileRecordId_at_idx\` ON \`file_events\` (\`file_record_id\`,\`at\`);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`files_id\` integer REFERENCES files(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`file_events_id\` integer REFERENCES file_events(id);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_files_id_idx\` ON \`payload_locked_documents_rels\` (\`files_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_file_events_id_idx\` ON \`payload_locked_documents_rels\` (\`file_events_id\`);`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP TABLE \`files\`;`)
  await db.run(sql`DROP TABLE \`file_events\`;`)
  await db.run(sql`PRAGMA foreign_keys=OFF;`)
  await db.run(sql`CREATE TABLE \`__new_payload_locked_documents_rels\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`order\` integer,
  	\`parent_id\` integer NOT NULL,
  	\`path\` text NOT NULL,
  	\`users_id\` integer,
  	\`projects_id\` integer,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`payload_locked_documents\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`users_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`projects_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`INSERT INTO \`__new_payload_locked_documents_rels\`("id", "order", "parent_id", "path", "users_id", "projects_id") SELECT "id", "order", "parent_id", "path", "users_id", "projects_id" FROM \`payload_locked_documents_rels\`;`)
  await db.run(sql`DROP TABLE \`payload_locked_documents_rels\`;`)
  await db.run(sql`ALTER TABLE \`__new_payload_locked_documents_rels\` RENAME TO \`payload_locked_documents_rels\`;`)
  await db.run(sql`PRAGMA foreign_keys=ON;`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_order_idx\` ON \`payload_locked_documents_rels\` (\`order\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_parent_idx\` ON \`payload_locked_documents_rels\` (\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_path_idx\` ON \`payload_locked_documents_rels\` (\`path\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_users_id_idx\` ON \`payload_locked_documents_rels\` (\`users_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_projects_id_idx\` ON \`payload_locked_documents_rels\` (\`projects_id\`);`)
}
