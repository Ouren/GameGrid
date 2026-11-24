import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`folder_sources\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`project_id\` integer,
  	\`name\` text NOT NULL,
  	\`mappings\` text NOT NULL,
  	\`case_sensitive\` text DEFAULT 'auto' NOT NULL,
  	\`ignore\` text DEFAULT '[]',
  	\`gitignore\` integer DEFAULT false,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`project_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`folder_sources_project_idx\` ON \`folder_sources\` (\`project_id\`);`)
  await db.run(sql`CREATE INDEX \`folder_sources_updated_at_idx\` ON \`folder_sources\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`folder_sources_created_at_idx\` ON \`folder_sources\` (\`created_at\`);`)
  await db.run(sql`CREATE TABLE \`assets\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`project_id\` integer NOT NULL,
  	\`name\` text NOT NULL,
  	\`asset_type\` text DEFAULT 'other' NOT NULL,
  	\`status\` text DEFAULT 'todo' NOT NULL,
  	\`custom_fields\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`project_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`assets_project_idx\` ON \`assets\` (\`project_id\`);`)
  await db.run(sql`CREATE INDEX \`assets_updated_at_idx\` ON \`assets\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`assets_created_at_idx\` ON \`assets\` (\`created_at\`);`)
  await db.run(sql`CREATE TABLE \`assets_rels\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`order\` integer,
  	\`parent_id\` integer NOT NULL,
  	\`path\` text NOT NULL,
  	\`files_id\` integer,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`assets\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`files_id\`) REFERENCES \`files\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE INDEX \`assets_rels_order_idx\` ON \`assets_rels\` (\`order\`);`)
  await db.run(sql`CREATE INDEX \`assets_rels_parent_idx\` ON \`assets_rels\` (\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`assets_rels_path_idx\` ON \`assets_rels\` (\`path\`);`)
  await db.run(sql`CREATE INDEX \`assets_rels_files_id_idx\` ON \`assets_rels\` (\`files_id\`);`)
  await db.run(sql`CREATE TABLE \`versions\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`asset_id\` integer NOT NULL,
  	\`number\` numeric,
  	\`thumbnail_id\` integer,
  	\`description\` text,
  	\`custom_fields\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`asset_id\`) REFERENCES \`assets\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`thumbnail_id\`) REFERENCES \`files\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`versions_asset_idx\` ON \`versions\` (\`asset_id\`);`)
  await db.run(sql`CREATE INDEX \`versions_thumbnail_idx\` ON \`versions\` (\`thumbnail_id\`);`)
  await db.run(sql`CREATE INDEX \`versions_updated_at_idx\` ON \`versions\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`versions_created_at_idx\` ON \`versions\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`asset_number_idx\` ON \`versions\` (\`asset_id\`,\`number\`);`)
  await db.run(sql`CREATE TABLE \`versions_rels\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`order\` integer,
  	\`parent_id\` integer NOT NULL,
  	\`path\` text NOT NULL,
  	\`files_id\` integer,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`versions\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`files_id\`) REFERENCES \`files\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE INDEX \`versions_rels_order_idx\` ON \`versions_rels\` (\`order\`);`)
  await db.run(sql`CREATE INDEX \`versions_rels_parent_idx\` ON \`versions_rels\` (\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`versions_rels_path_idx\` ON \`versions_rels\` (\`path\`);`)
  await db.run(sql`CREATE INDEX \`versions_rels_files_id_idx\` ON \`versions_rels\` (\`files_id\`);`)
  await db.run(sql`CREATE TABLE \`tasks\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`project_id\` integer NOT NULL,
  	\`title\` text NOT NULL,
  	\`owner\` text,
  	\`status\` text DEFAULT 'todo' NOT NULL,
  	\`asset_id\` integer,
  	\`version_id\` integer,
  	\`custom_fields\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`project_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`asset_id\`) REFERENCES \`assets\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`version_id\`) REFERENCES \`versions\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`tasks_project_idx\` ON \`tasks\` (\`project_id\`);`)
  await db.run(sql`CREATE INDEX \`tasks_asset_idx\` ON \`tasks\` (\`asset_id\`);`)
  await db.run(sql`CREATE INDEX \`tasks_version_idx\` ON \`tasks\` (\`version_id\`);`)
  await db.run(sql`CREATE INDEX \`tasks_updated_at_idx\` ON \`tasks\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`tasks_created_at_idx\` ON \`tasks\` (\`created_at\`);`)
  await db.run(sql`CREATE TABLE \`notes\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`body\` text NOT NULL,
  	\`parent_id\` integer,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`notes\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`notes_parent_idx\` ON \`notes\` (\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`notes_updated_at_idx\` ON \`notes\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`notes_created_at_idx\` ON \`notes\` (\`created_at\`);`)
  await db.run(sql`CREATE TABLE \`notes_rels\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`order\` integer,
  	\`parent_id\` integer NOT NULL,
  	\`path\` text NOT NULL,
  	\`assets_id\` integer,
  	\`versions_id\` integer,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`notes\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`assets_id\`) REFERENCES \`assets\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`versions_id\`) REFERENCES \`versions\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE INDEX \`notes_rels_order_idx\` ON \`notes_rels\` (\`order\`);`)
  await db.run(sql`CREATE INDEX \`notes_rels_parent_idx\` ON \`notes_rels\` (\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`notes_rels_path_idx\` ON \`notes_rels\` (\`path\`);`)
  await db.run(sql`CREATE INDEX \`notes_rels_assets_id_idx\` ON \`notes_rels\` (\`assets_id\`);`)
  await db.run(sql`CREATE INDEX \`notes_rels_versions_id_idx\` ON \`notes_rels\` (\`versions_id\`);`)
  await db.run(sql`CREATE TABLE \`field_definitions\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`entity\` text NOT NULL,
  	\`key\` text NOT NULL,
  	\`label\` text NOT NULL,
  	\`type\` text NOT NULL,
  	\`options\` text,
  	\`required\` integer DEFAULT false,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  );
  `)
  await db.run(sql`CREATE INDEX \`field_definitions_updated_at_idx\` ON \`field_definitions\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`field_definitions_created_at_idx\` ON \`field_definitions\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`entity_key_idx\` ON \`field_definitions\` (\`entity\`,\`key\`);`)
  await db.run(sql`CREATE TABLE \`tags\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`name\` text NOT NULL,
  	\`scope\` text DEFAULT 'global' NOT NULL,
  	\`project_id\` integer,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`project_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE UNIQUE INDEX \`tags_name_idx\` ON \`tags\` (\`name\`);`)
  await db.run(sql`CREATE INDEX \`tags_project_idx\` ON \`tags\` (\`project_id\`);`)
  await db.run(sql`CREATE INDEX \`tags_updated_at_idx\` ON \`tags\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`tags_created_at_idx\` ON \`tags\` (\`created_at\`);`)
  await db.run(sql`CREATE TABLE \`tag_assignments\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`tag_id\` integer NOT NULL,
  	\`target_key\` text NOT NULL,
  	\`analyzer\` text NOT NULL,
  	\`analyzed_at\` text NOT NULL,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`tag_id\`) REFERENCES \`tags\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`tag_assignments_tag_idx\` ON \`tag_assignments\` (\`tag_id\`);`)
  await db.run(sql`CREATE INDEX \`tag_assignments_updated_at_idx\` ON \`tag_assignments\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`tag_assignments_created_at_idx\` ON \`tag_assignments\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`tag_targetKey_analyzer_idx\` ON \`tag_assignments\` (\`tag_id\`,\`target_key\`,\`analyzer\`);`)
  await db.run(sql`CREATE INDEX \`targetKey_idx\` ON \`tag_assignments\` (\`target_key\`);`)
  await db.run(sql`CREATE TABLE \`tag_assignments_rels\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`order\` integer,
  	\`parent_id\` integer NOT NULL,
  	\`path\` text NOT NULL,
  	\`assets_id\` integer,
  	\`versions_id\` integer,
  	\`files_id\` integer,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`tag_assignments\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`assets_id\`) REFERENCES \`assets\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`versions_id\`) REFERENCES \`versions\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`files_id\`) REFERENCES \`files\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE INDEX \`tag_assignments_rels_order_idx\` ON \`tag_assignments_rels\` (\`order\`);`)
  await db.run(sql`CREATE INDEX \`tag_assignments_rels_parent_idx\` ON \`tag_assignments_rels\` (\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`tag_assignments_rels_path_idx\` ON \`tag_assignments_rels\` (\`path\`);`)
  await db.run(sql`CREATE INDEX \`tag_assignments_rels_assets_id_idx\` ON \`tag_assignments_rels\` (\`assets_id\`);`)
  await db.run(sql`CREATE INDEX \`tag_assignments_rels_versions_id_idx\` ON \`tag_assignments_rels\` (\`versions_id\`);`)
  await db.run(sql`CREATE INDEX \`tag_assignments_rels_files_id_idx\` ON \`tag_assignments_rels\` (\`files_id\`);`)
  await db.run(sql`CREATE TABLE \`tag_overrides\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`tag_id\` integer NOT NULL,
  	\`target_key\` text NOT NULL,
  	\`action\` text NOT NULL,
  	\`reason\` text,
  	\`at\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`tag_id\`) REFERENCES \`tags\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`tag_overrides_tag_idx\` ON \`tag_overrides\` (\`tag_id\`);`)
  await db.run(sql`CREATE INDEX \`tag_overrides_updated_at_idx\` ON \`tag_overrides\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`tag_overrides_created_at_idx\` ON \`tag_overrides\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`tag_targetKey_idx\` ON \`tag_overrides\` (\`tag_id\`,\`target_key\`);`)
  await db.run(sql`CREATE INDEX \`targetKey_1_idx\` ON \`tag_overrides\` (\`target_key\`);`)
  await db.run(sql`CREATE TABLE \`tag_overrides_rels\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`order\` integer,
  	\`parent_id\` integer NOT NULL,
  	\`path\` text NOT NULL,
  	\`assets_id\` integer,
  	\`versions_id\` integer,
  	\`files_id\` integer,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`tag_overrides\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`assets_id\`) REFERENCES \`assets\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`versions_id\`) REFERENCES \`versions\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`files_id\`) REFERENCES \`files\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE INDEX \`tag_overrides_rels_order_idx\` ON \`tag_overrides_rels\` (\`order\`);`)
  await db.run(sql`CREATE INDEX \`tag_overrides_rels_parent_idx\` ON \`tag_overrides_rels\` (\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`tag_overrides_rels_path_idx\` ON \`tag_overrides_rels\` (\`path\`);`)
  await db.run(sql`CREATE INDEX \`tag_overrides_rels_assets_id_idx\` ON \`tag_overrides_rels\` (\`assets_id\`);`)
  await db.run(sql`CREATE INDEX \`tag_overrides_rels_versions_id_idx\` ON \`tag_overrides_rels\` (\`versions_id\`);`)
  await db.run(sql`CREATE INDEX \`tag_overrides_rels_files_id_idx\` ON \`tag_overrides_rels\` (\`files_id\`);`)
  await db.run(sql`ALTER TABLE \`projects\` ADD \`description\` text;`)
  await db.run(sql`ALTER TABLE \`projects\` ADD \`settings\` text;`)
  await db.run(sql`ALTER TABLE \`projects\` ADD \`custom_fields\` text;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`folder_sources_id\` integer REFERENCES folder_sources(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`assets_id\` integer REFERENCES assets(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`versions_id\` integer REFERENCES versions(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`tasks_id\` integer REFERENCES tasks(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`notes_id\` integer REFERENCES notes(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`field_definitions_id\` integer REFERENCES field_definitions(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`tags_id\` integer REFERENCES tags(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`tag_assignments_id\` integer REFERENCES tag_assignments(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`tag_overrides_id\` integer REFERENCES tag_overrides(id);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_folder_sources_id_idx\` ON \`payload_locked_documents_rels\` (\`folder_sources_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_assets_id_idx\` ON \`payload_locked_documents_rels\` (\`assets_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_versions_id_idx\` ON \`payload_locked_documents_rels\` (\`versions_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_tasks_id_idx\` ON \`payload_locked_documents_rels\` (\`tasks_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_notes_id_idx\` ON \`payload_locked_documents_rels\` (\`notes_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_field_definitions_id_idx\` ON \`payload_locked_documents_rels\` (\`field_definitions_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_tags_id_idx\` ON \`payload_locked_documents_rels\` (\`tags_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_tag_assignments_id_idx\` ON \`payload_locked_documents_rels\` (\`tag_assignments_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_tag_overrides_id_idx\` ON \`payload_locked_documents_rels\` (\`tag_overrides_id\`);`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP TABLE \`folder_sources\`;`)
  await db.run(sql`DROP TABLE \`assets\`;`)
  await db.run(sql`DROP TABLE \`assets_rels\`;`)
  await db.run(sql`DROP TABLE \`versions\`;`)
  await db.run(sql`DROP TABLE \`versions_rels\`;`)
  await db.run(sql`DROP TABLE \`tasks\`;`)
  await db.run(sql`DROP TABLE \`notes\`;`)
  await db.run(sql`DROP TABLE \`notes_rels\`;`)
  await db.run(sql`DROP TABLE \`field_definitions\`;`)
  await db.run(sql`DROP TABLE \`tags\`;`)
  await db.run(sql`DROP TABLE \`tag_assignments\`;`)
  await db.run(sql`DROP TABLE \`tag_assignments_rels\`;`)
  await db.run(sql`DROP TABLE \`tag_overrides\`;`)
  await db.run(sql`DROP TABLE \`tag_overrides_rels\`;`)
  await db.run(sql`PRAGMA foreign_keys=OFF;`)
  await db.run(sql`CREATE TABLE \`__new_payload_locked_documents_rels\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`order\` integer,
  	\`parent_id\` integer NOT NULL,
  	\`path\` text NOT NULL,
  	\`users_id\` integer,
  	\`projects_id\` integer,
  	\`files_id\` integer,
  	\`file_events_id\` integer,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`payload_locked_documents\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`users_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`projects_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`files_id\`) REFERENCES \`files\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`file_events_id\`) REFERENCES \`file_events\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`INSERT INTO \`__new_payload_locked_documents_rels\`("id", "order", "parent_id", "path", "users_id", "projects_id", "files_id", "file_events_id") SELECT "id", "order", "parent_id", "path", "users_id", "projects_id", "files_id", "file_events_id" FROM \`payload_locked_documents_rels\`;`)
  await db.run(sql`DROP TABLE \`payload_locked_documents_rels\`;`)
  await db.run(sql`ALTER TABLE \`__new_payload_locked_documents_rels\` RENAME TO \`payload_locked_documents_rels\`;`)
  await db.run(sql`PRAGMA foreign_keys=ON;`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_order_idx\` ON \`payload_locked_documents_rels\` (\`order\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_parent_idx\` ON \`payload_locked_documents_rels\` (\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_path_idx\` ON \`payload_locked_documents_rels\` (\`path\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_users_id_idx\` ON \`payload_locked_documents_rels\` (\`users_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_projects_id_idx\` ON \`payload_locked_documents_rels\` (\`projects_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_files_id_idx\` ON \`payload_locked_documents_rels\` (\`files_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_file_events_id_idx\` ON \`payload_locked_documents_rels\` (\`file_events_id\`);`)
  await db.run(sql`ALTER TABLE \`projects\` DROP COLUMN \`description\`;`)
  await db.run(sql`ALTER TABLE \`projects\` DROP COLUMN \`settings\`;`)
  await db.run(sql`ALTER TABLE \`projects\` DROP COLUMN \`custom_fields\`;`)
}
