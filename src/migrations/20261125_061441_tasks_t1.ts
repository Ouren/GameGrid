import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-sqlite'

/**
 * Edited by hand after generating: where the generator adds a column to an existing table it leaves
 * out ON DELETE, so a task with comments, or a milestone with tasks, could not be deleted.
 */
export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.run(sql`CREATE TABLE \`milestones\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`project_id\` integer NOT NULL,
  	\`title\` text NOT NULL,
  	\`title_key\` text NOT NULL,
  	\`due_on\` text,
  	\`state\` text DEFAULT 'open' NOT NULL,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`project_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`milestones_project_idx\` ON \`milestones\` (\`project_id\`);`)
  await db.run(sql`CREATE INDEX \`milestones_updated_at_idx\` ON \`milestones\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`milestones_created_at_idx\` ON \`milestones\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`project_titleKey_idx\` ON \`milestones\` (\`project_id\`,\`title_key\`);`)
  await db.run(sql`CREATE TABLE \`task_labels\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`project_id\` integer NOT NULL,
  	\`name\` text NOT NULL,
  	\`name_key\` text NOT NULL,
  	\`color\` text DEFAULT '#868e96' NOT NULL,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`project_id\`) REFERENCES \`projects\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`task_labels_project_idx\` ON \`task_labels\` (\`project_id\`);`)
  await db.run(sql`CREATE INDEX \`task_labels_updated_at_idx\` ON \`task_labels\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`task_labels_created_at_idx\` ON \`task_labels\` (\`created_at\`);`)
  await db.run(sql`CREATE UNIQUE INDEX \`project_nameKey_idx\` ON \`task_labels\` (\`project_id\`,\`name_key\`);`)
  await db.run(sql`CREATE TABLE \`task_events\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`task\` numeric NOT NULL,
  	\`task_title\` text,
  	\`at\` text NOT NULL,
  	\`profile_id\` integer,
  	\`field\` text NOT NULL,
  	\`from\` text,
  	\`to\` text,
  	\`updated_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	\`created_at\` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  	FOREIGN KEY (\`profile_id\`) REFERENCES \`profiles\`(\`id\`) ON UPDATE no action ON DELETE set null
  );
  `)
  await db.run(sql`CREATE INDEX \`task_events_profile_idx\` ON \`task_events\` (\`profile_id\`);`)
  await db.run(sql`CREATE INDEX \`task_events_updated_at_idx\` ON \`task_events\` (\`updated_at\`);`)
  await db.run(sql`CREATE INDEX \`task_events_created_at_idx\` ON \`task_events\` (\`created_at\`);`)
  await db.run(sql`CREATE INDEX \`task_at_idx\` ON \`task_events\` (\`task\`,\`at\`);`)
  await db.run(sql`CREATE TABLE \`tasks_rels\` (
  	\`id\` integer PRIMARY KEY NOT NULL,
  	\`order\` integer,
  	\`parent_id\` integer NOT NULL,
  	\`path\` text NOT NULL,
  	\`profiles_id\` integer,
  	\`task_labels_id\` integer,
  	\`files_id\` integer,
  	FOREIGN KEY (\`parent_id\`) REFERENCES \`tasks\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`profiles_id\`) REFERENCES \`profiles\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`task_labels_id\`) REFERENCES \`task_labels\`(\`id\`) ON UPDATE no action ON DELETE cascade,
  	FOREIGN KEY (\`files_id\`) REFERENCES \`files\`(\`id\`) ON UPDATE no action ON DELETE cascade
  );
  `)
  await db.run(sql`CREATE INDEX \`tasks_rels_order_idx\` ON \`tasks_rels\` (\`order\`);`)
  await db.run(sql`CREATE INDEX \`tasks_rels_parent_idx\` ON \`tasks_rels\` (\`parent_id\`);`)
  await db.run(sql`CREATE INDEX \`tasks_rels_path_idx\` ON \`tasks_rels\` (\`path\`);`)
  await db.run(sql`CREATE INDEX \`tasks_rels_profiles_id_idx\` ON \`tasks_rels\` (\`profiles_id\`);`)
  await db.run(sql`CREATE INDEX \`tasks_rels_task_labels_id_idx\` ON \`tasks_rels\` (\`task_labels_id\`);`)
  await db.run(sql`CREATE INDEX \`tasks_rels_files_id_idx\` ON \`tasks_rels\` (\`files_id\`);`)
  await db.run(sql`ALTER TABLE \`tasks\` ADD \`description\` text;`)
  await db.run(sql`ALTER TABLE \`tasks\` ADD \`description_text\` text;`)
  await db.run(sql`ALTER TABLE \`tasks\` ADD \`priority\` text DEFAULT 'none' NOT NULL;`)
  await db.run(sql`ALTER TABLE \`tasks\` ADD \`due_date\` text;`)
  await db.run(sql`ALTER TABLE \`tasks\` ADD \`milestone_id\` integer REFERENCES milestones(id) ON DELETE set null;`)
  await db.run(sql`CREATE INDEX \`tasks_milestone_idx\` ON \`tasks\` (\`milestone_id\`);`)
  await db.run(sql`CREATE INDEX \`project_status_idx\` ON \`tasks\` (\`project_id\`,\`status\`);`)
  await db.run(sql`CREATE INDEX \`project_dueDate_idx\` ON \`tasks\` (\`project_id\`,\`due_date\`);`)
  await db.run(sql`CREATE INDEX \`project_updatedAt_idx\` ON \`tasks\` (\`project_id\`,\`updated_at\`);`)
  await db.run(sql`ALTER TABLE \`notes_rels\` ADD \`tasks_id\` integer REFERENCES tasks(id) ON DELETE cascade;`)
  await db.run(sql`CREATE INDEX \`notes_rels_tasks_id_idx\` ON \`notes_rels\` (\`tasks_id\`);`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`milestones_id\` integer REFERENCES milestones(id) ON DELETE cascade;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`task_labels_id\` integer REFERENCES task_labels(id) ON DELETE cascade;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` ADD \`task_events_id\` integer REFERENCES task_events(id) ON DELETE cascade;`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_milestones_id_idx\` ON \`payload_locked_documents_rels\` (\`milestones_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_labels_id_idx\` ON \`payload_locked_documents_rels\` (\`task_labels_id\`);`)
  await db.run(sql`CREATE INDEX \`payload_locked_documents_rels_task_events_id_idx\` ON \`payload_locked_documents_rels\` (\`task_events_id\`);`)
  // By hand (the schema cannot say it): "my tasks" asks for one profile's assigned tasks.
  await db.run(sql`CREATE INDEX \`tasks_rels_profiles_path_parent_idx\` ON \`tasks_rels\` (\`profiles_id\`,\`path\`,\`parent_id\`);`)
}

/**
 * Written by hand, with DROP INDEX and DROP COLUMN only. The generator rebuilds `tasks` and
 * `notes_rels` and relies on PRAGMA foreign_keys=OFF, which does nothing inside a migration's
 * transaction: dropping the old table then runs its ON DELETE actions and erases data.
 */
export async function down({ db }: MigrateDownArgs): Promise<void> {
  // A comment on a task cannot say what it is about without the column; the note itself stays.
  await db.run(sql`DELETE FROM \`notes_rels\` WHERE \`tasks_id\` IS NOT NULL;`)
  await db.run(sql`DROP INDEX \`notes_rels_tasks_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`notes_rels\` DROP COLUMN \`tasks_id\`;`)
  await db.run(sql`DROP INDEX \`payload_locked_documents_rels_milestones_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` DROP COLUMN \`milestones_id\`;`)
  await db.run(sql`DROP INDEX \`payload_locked_documents_rels_task_labels_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` DROP COLUMN \`task_labels_id\`;`)
  await db.run(sql`DROP INDEX \`payload_locked_documents_rels_task_events_id_idx\`;`)
  await db.run(sql`ALTER TABLE \`payload_locked_documents_rels\` DROP COLUMN \`task_events_id\`;`)
  await db.run(sql`DROP INDEX \`project_status_idx\`;`)
  await db.run(sql`DROP INDEX \`project_dueDate_idx\`;`)
  await db.run(sql`DROP INDEX \`project_updatedAt_idx\`;`)
  await db.run(sql`DROP INDEX \`tasks_milestone_idx\`;`)
  await db.run(sql`ALTER TABLE \`tasks\` DROP COLUMN \`milestone_id\`;`)
  await db.run(sql`ALTER TABLE \`tasks\` DROP COLUMN \`due_date\`;`)
  await db.run(sql`ALTER TABLE \`tasks\` DROP COLUMN \`priority\`;`)
  await db.run(sql`ALTER TABLE \`tasks\` DROP COLUMN \`description_text\`;`)
  await db.run(sql`ALTER TABLE \`tasks\` DROP COLUMN \`description\`;`)
  // Last, once nothing refers to them.
  await db.run(sql`DROP TABLE \`tasks_rels\`;`)
  await db.run(sql`DROP TABLE \`task_events\`;`)
  await db.run(sql`DROP TABLE \`task_labels\`;`)
  await db.run(sql`DROP TABLE \`milestones\`;`)
}
