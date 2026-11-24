import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`version_reviews\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`version_id\` integer NOT NULL,
  	\`status\` text NOT NULL,
  	\`note\` text,
  	\`profile_id\` integer,
  	\`at\` text NOT NULL,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`version_id\`) REFERENCES \`versions\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`profile_id\`) REFERENCES \`profiles\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`version_reviews_version_idx\` ON \`version_reviews\` (\`version_id\`);`)
  await db.run(sql`CREATE INDEX \`version_reviews_profile_idx\` ON \`version_reviews\` (\`profile_id\`);`)
  await db.run(sql`CREATE INDEX \`version_reviews_updated_at_idx\` ON \`version_reviews\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`version_reviews_created_at_idx\` ON \`version_reviews\` (\`created_at\`);`)
  await db.run(sql`CREATE INDEX \`version_at_idx\` ON \`version_reviews\` (\`version_id\`,\`at\`);`)
  await db.run(sql`CREATE TABLE \`publishes\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`version_id\` integer NOT NULL,
  	\`file_id\` integer NOT NULL,
  	\`note\` text,
  	\`profile_id\` integer,
  	\`published_at\` text NOT NULL,
  	\`checksum_at_publish\` text NOT NULL,
  	\`supersedes_id\` integer,
  	\`status\` text DEFAULT 'current' NOT NULL,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`version_id\`) REFERENCES \`versions\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`file_id\`) REFERENCES \`files\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`profile_id\`) REFERENCES \`profiles\`(\`id\`) ON UPDATE no action ON DELETE set null,
  	FOREIGN KEY (\`supersedes_id\`) REFERENCES \`publishes\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`publishes_version_idx\` ON \`publishes\` (\`version_id\`);`)
  await db.run(sql`CREATE INDEX \`publishes_file_idx\` ON \`publishes\` (\`file_id\`);`)
  await db.run(sql`CREATE INDEX \`publishes_profile_idx\` ON \`publishes\` (\`profile_id\`);`)
  await db.run(sql`CREATE INDEX \`publishes_supersedes_idx\` ON \`publishes\` (\`supersedes_id\`);`)
  await db.run(sql`CREATE INDEX \`publishes_updated_at_idx\` ON \`publishes\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`publishes_created_at_idx\` ON \`publishes\` (\`created_at\`);`)
  await db.run(sql`CREATE INDEX \`file_status_idx\` ON \`publishes\` (\`file_id\`,\`status\`);`)
  await db.run(sql`CREATE INDEX \`version_status_idx\` ON \`publishes\` (\`version_id\`,\`status\`);`)
  await db.run(sql`ALTER TABLE \`versions\` ADD \`review_status\` text DEFAULT 'pending' NOT NULL;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`version_reviews_id\` integer REFERENCES version_reviews(id);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`publishes_id\` integer REFERENCES publishes(id);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_version_reviews_id_idx\` ON \`payload_locked_documents_rels\` (\`version_reviews_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_publishes_id_idx\` ON \`payload_locked_documents_rels\` (\`publishes_id\`);`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.run(sql`DROP TABLE \`version_reviews\`;`)
  await db.run(sql`DROP TABLE \`publishes\`;`)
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
  	\`profiles_id\` integer,
  	\`git_repos_id\` integer,
  	\`git_commits_id\` integer,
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
  	FOREIGN KEY (\`profiles_id\`) REFERENCES \`profiles\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`git_repos_id\`) REFERENCES \`git_repos\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`git_commits_id\`) REFERENCES \`git_commits\`(\`id\`) ON UPDATE no action ON DELETE cascade,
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
  await db.run(sql`INSERT INTO \`__new_payload_locked_documents_rels\`("id", "order", "parent_id", "path", "users_id", "projects_id", "files_id", "file_events_id", "file_metadata_id", "profiles_id", "git_repos_id", "git_commits_id", "folder_sources_id", "assets_id", "versions_id", "tasks_id", "notes_id", "field_definitions_id", "tags_id", "tag_assignments_id", "tag_overrides_id") SELECT "id", "order", "parent_id", "path", "users_id", "projects_id", "files_id", "file_events_id", "file_metadata_id", "profiles_id", "git_repos_id", "git_commits_id", "folder_sources_id", "assets_id", "versions_id", "tasks_id", "notes_id", "field_definitions_id", "tags_id", "tag_assignments_id", "tag_overrides_id" FROM \`payload_locked_documents_rels\`;`)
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
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_profiles_id_idx\` ON \`payload_locked_documents_rels\` (\`profiles_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_git_repos_id_idx\` ON \`payload_locked_documents_rels\` (\`git_repos_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_git_commits_id_idx\` ON \`payload_locked_documents_rels\` (\`git_commits_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_folder_sources_id_idx\` ON \`payload_locked_documents_rels\` (\`folder_sources_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_assets_id_idx\` ON \`payload_locked_documents_rels\` (\`assets_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_versions_id_idx\` ON \`payload_locked_documents_rels\` (\`versions_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_tasks_id_idx\` ON \`payload_locked_documents_rels\` (\`tasks_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_notes_id_idx\` ON \`payload_locked_documents_rels\` (\`notes_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_field_definitions_id_idx\` ON \`payload_locked_documents_rels\` (\`field_definitions_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_tags_id_idx\` ON \`payload_locked_documents_rels\` (\`tags_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_tag_assignments_id_idx\` ON \`payload_locked_documents_rels\` (\`tag_assignments_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_tag_overrides_id_idx\` ON \`payload_locked_documents_rels\` (\`tag_overrides_id\`);`)
  await db.run(sql`ALTER TABLE \`versions\` DROP COLUMN \`review_status\`;`)
}
