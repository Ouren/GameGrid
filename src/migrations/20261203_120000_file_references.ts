import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`file_references\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`source_file_id\` text NOT NULL,
  	\`analyzer\` text NOT NULL,
  	\`kind\` text NOT NULL,
  	\`ordinal\` numeric,
  	\`target_file_id\` text,
  	\`target_path\` text,
  	\`target_key\` text,
  	\`via\` text,
  	\`ambiguous\` integer DEFAULT false,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  );
  `)
  await db.run(sql`CREATE INDEX \`file_references_source_file_id_idx\` ON \`file_references\` (\`source_file_id\`);`)
  await db.run(sql`CREATE INDEX \`file_references_target_file_id_idx\` ON \`file_references\` (\`target_file_id\`);`)
  await db.run(sql`CREATE INDEX \`file_references_target_path_idx\` ON \`file_references\` (\`target_path\`);`)
  await db.run(sql`CREATE INDEX \`file_references_target_key_idx\` ON \`file_references\` (\`target_key\`);`)
  await db.run(sql`CREATE INDEX \`file_references_updated_at_idx\` ON \`file_references\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`file_references_created_at_idx\` ON \`file_references\` (\`created_at\`);`)
  await db.run(sql`CREATE INDEX \`sourceFileId_analyzer_idx\` ON \`file_references\` (\`source_file_id\`,\`analyzer\`);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`file_references_id\` integer REFERENCES file_references(id);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_file_references_id_idx\` ON \`payload_locked_documents_rels\` (\`file_references_id\`);`)
  await db.run(sql`CREATE TABLE \`file_keys\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`writer_file_id\` text NOT NULL,
  	\`analyzer\` text NOT NULL,
  	\`key\` text NOT NULL,
  	\`owner_file_id\` text,
  	\`owner_path\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL
  );
  `)
  await db.run(sql`CREATE INDEX \`file_keys_writer_file_id_idx\` ON \`file_keys\` (\`writer_file_id\`);`)
  await db.run(sql`CREATE INDEX \`file_keys_key_idx\` ON \`file_keys\` (\`key\`);`)
  await db.run(sql`CREATE INDEX \`file_keys_owner_file_id_idx\` ON \`file_keys\` (\`owner_file_id\`);`)
  await db.run(sql`CREATE INDEX \`file_keys_owner_path_idx\` ON \`file_keys\` (\`owner_path\`);`)
  await db.run(sql`CREATE INDEX \`file_keys_updated_at_idx\` ON \`file_keys\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`file_keys_created_at_idx\` ON \`file_keys\` (\`created_at\`);`)
  await db.run(sql`CREATE INDEX \`writerFileId_analyzer_idx\` ON \`file_keys\` (\`writer_file_id\`,\`analyzer\`);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`file_keys_id\` integer REFERENCES file_keys(id);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_file_keys_id_idx\` ON \`payload_locked_documents_rels\` (\`file_keys_id\`);`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP TABLE \`file_references\`;`)
  await db.run(sql`DROP TABLE \`file_keys\`;`)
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
  	\`file_metadata_id\` integer,
  	\`clip_links_id\` integer,
  	\`profiles_id\` integer,
  	\`git_repos_id\` integer,
  	\`git_commits_id\` integer,
  	\`version_reviews_id\` integer,
  	\`publishes_id\` integer,
  	\`audit_runs_id\` integer,
  	\`audit_run_chunks_id\` integer,
  	\`audit_waivers_id\` integer,
  	\`milestones_id\` integer,
  	\`task_labels_id\` integer,
  	\`task_events_id\` integer,
  	\`task_connections_id\` integer,
  	\`remote_items_id\` integer,
  	\`task_links_id\` integer,
  	\`folder_sources_id\` integer,
  	\`assets_id\` integer,
  	\`versions_id\` integer,
  	\`tasks_id\` integer,
  	\`notes_id\` integer,
  	\`field_definitions_id\` integer,
  	\`tags_id\` integer,
  	\`tag_assignments_id\` integer,
  	\`tag_overrides_id\` integer,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`payload_locked_documents\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`users_id\`) REFERENCES \`users\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`projects_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`files_id\`) REFERENCES \`files\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`file_events_id\`) REFERENCES \`file_events\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`file_metadata_id\`) REFERENCES \`file_metadata\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`clip_links_id\`) REFERENCES \`clip_links\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`profiles_id\`) REFERENCES \`profiles\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`git_repos_id\`) REFERENCES \`git_repos\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`git_commits_id\`) REFERENCES \`git_commits\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`version_reviews_id\`) REFERENCES \`version_reviews\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`publishes_id\`) REFERENCES \`publishes\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`audit_runs_id\`) REFERENCES \`audit_runs\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`audit_run_chunks_id\`) REFERENCES \`audit_run_chunks\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`audit_waivers_id\`) REFERENCES \`audit_waivers\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`milestones_id\`) REFERENCES \`milestones\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`task_labels_id\`) REFERENCES \`task_labels\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`task_events_id\`) REFERENCES \`task_events\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`task_connections_id\`) REFERENCES \`task_connections\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`remote_items_id\`) REFERENCES \`remote_items\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`task_links_id\`) REFERENCES \`task_links\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`folder_sources_id\`) REFERENCES \`folder_sources\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`assets_id\`) REFERENCES \`assets\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`versions_id\`) REFERENCES \`versions\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`tasks_id\`) REFERENCES \`tasks\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`notes_id\`) REFERENCES \`notes\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`field_definitions_id\`) REFERENCES \`field_definitions\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`tags_id\`) REFERENCES \`tags\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`tag_assignments_id\`) REFERENCES \`tag_assignments\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`tag_overrides_id\`) REFERENCES \`tag_overrides\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`INSERT INTO \`__new_payload_locked_documents_rels\`("id", "order", "parent_id", "path", "users_id", "projects_id", "files_id", "file_events_id", "file_metadata_id", "clip_links_id", "profiles_id", "git_repos_id", "git_commits_id", "version_reviews_id", "publishes_id", "audit_runs_id", "audit_run_chunks_id", "audit_waivers_id", "milestones_id", "task_labels_id", "task_events_id", "task_connections_id", "remote_items_id", "task_links_id", "folder_sources_id", "assets_id", "versions_id", "tasks_id", "notes_id", "field_definitions_id", "tags_id", "tag_assignments_id", "tag_overrides_id") SELECT "id", "order", "parent_id", "path", "users_id", "projects_id", "files_id", "file_events_id", "file_metadata_id", "clip_links_id", "profiles_id", "git_repos_id", "git_commits_id", "version_reviews_id", "publishes_id", "audit_runs_id", "audit_run_chunks_id", "audit_waivers_id", "milestones_id", "task_labels_id", "task_events_id", "task_connections_id", "remote_items_id", "task_links_id", "folder_sources_id", "assets_id", "versions_id", "tasks_id", "notes_id", "field_definitions_id", "tags_id", "tag_assignments_id", "tag_overrides_id" FROM \`payload_locked_documents_rels\`;`)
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
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_file_metadata_id_idx\` ON \`payload_locked_documents_rels\` (\`file_metadata_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_clip_links_id_idx\` ON \`payload_locked_documents_rels\` (\`clip_links_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_profiles_id_idx\` ON \`payload_locked_documents_rels\` (\`profiles_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_git_repos_id_idx\` ON \`payload_locked_documents_rels\` (\`git_repos_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_git_commits_id_idx\` ON \`payload_locked_documents_rels\` (\`git_commits_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_version_reviews_id_idx\` ON \`payload_locked_documents_rels\` (\`version_reviews_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_publishes_id_idx\` ON \`payload_locked_documents_rels\` (\`publishes_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_audit_runs_id_idx\` ON \`payload_locked_documents_rels\` (\`audit_runs_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_audit_run_chunks_id_idx\` ON \`payload_locked_documents_rels\` (\`audit_run_chunks_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_audit_waivers_id_idx\` ON \`payload_locked_documents_rels\` (\`audit_waivers_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_milestones_id_idx\` ON \`payload_locked_documents_rels\` (\`milestones_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_labels_id_idx\` ON \`payload_locked_documents_rels\` (\`task_labels_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_events_id_idx\` ON \`payload_locked_documents_rels\` (\`task_events_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_connections_id_idx\` ON \`payload_locked_documents_rels\` (\`task_connections_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_remote_items_id_idx\` ON \`payload_locked_documents_rels\` (\`remote_items_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_links_id_idx\` ON \`payload_locked_documents_rels\` (\`task_links_id\`);`)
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
