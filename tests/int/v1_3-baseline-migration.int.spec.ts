import { sql } from '@payloadcms/db-sqlite'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ensureMigrated } from '@/lib/fastMigrate'
import { down, up } from '@/migrations/20261206_200000_v1_3_baseline'
import { down as perfDown, PERF_INDEX_NAMES, up as perfUp } from '@/migrations/20261221_210000_v1_5_perf_indexes'
import { EXPECTED_MIGRATIONS } from '@/migrations/manifest'

import { boot, mkVersion, tempDb } from '../helpers/reviewFixtures'

tempDb('gg-v13-baseline-')

let payload: Payload
beforeAll(async () => {
  payload = await boot()
})
afterAll(async () => {
  await payload?.destroy?.()
})

type Db = { run: (q: unknown) => Promise<unknown>; all: (q: unknown) => Promise<Record<string, unknown>[]> }

describe('v1.3 single baseline migration', () => {
  it('applies only 20261206_200000_v1_3_baseline and supports FTS5, counters, and Wave 1-4 schema additions', async () => {
    const db = (payload.db as unknown as { drizzle: Db }).drizzle
    const applied = await db.all(sql`SELECT name, batch FROM payload_migrations ORDER BY id`)
    expect(applied.map((r) => r.name)).toEqual([...EXPECTED_MIGRATIONS])

    const proj = await payload.create({ collection: 'projects', data: { name: 'BaselineProj' } })
    const asset = await payload.create({
      collection: 'assets',
      data: { project: proj.id, name: 'MechWarrior', assetType: 'character', status: 'todo' },
    })
    const version = await mkVersion(payload, asset.id, [], { step: 'model', reviewStatus: 'pending' })
    expect((version as { step?: string | null }).step).toBe('model')

    const playlist = await payload.create({
      collection: 'playlists',
      data: { project: proj.id, name: 'V1.3 Dailies', kind: 'manual', versionIds: [version.id] } as never,
    })
    expect(playlist.name).toBe('V1.3 Dailies')

    const task = await payload.create({
      collection: 'tasks',
      data: { project: proj.id, title: 'Sculpt armor plates', step: 'model', status: 'todo', priority: 'high' },
    })
    expect(task.ref).toBe(1)

    const ftsRows = await db.all(sql`SELECT rowid FROM tasks_fts WHERE tasks_fts MATCH '"armor"'`)
    expect(ftsRows.map((r) => Number(r.rowid))).toContain(Number(task.id))
  })

  it('cleanly tears down via down() and recreates via up() idempotently inside a transaction without foreign-key errors', async () => {
    const txId = (await payload.db.beginTransaction())!
    const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
    await down({ db: session.db, payload, req: {} } as never)
    const afterDown = await session.db.all(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('assets', 'tasks', 'playlists', 'tasks_fts', 'counters')`,
    )
    expect(afterDown).toEqual([])

    await up({ db: session.db, payload, req: {} } as never)
    // Calling up() again on an already-current DB must be a no-op.
    await up({ db: session.db, payload, req: {} } as never)
    const afterUp = await session.db.all(
      sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('assets', 'tasks', 'playlists', 'tasks_fts', 'counters')`,
    )
    expect(afterUp.map((r) => r.name).sort()).toEqual(['assets', 'counters', 'playlists', 'tasks', 'tasks_fts'])
    await payload.db.commitTransaction(txId)
  })

  it('upgrades a v1.2.0 database losslessly via ensureMigrated() and skips subsequent boots', async () => {
    const db = (payload.db as unknown as { drizzle: Db }).drizzle

    // Seed existing v1.2.0 data that must survive upgrade intact.
    const proj = await payload.create({ collection: 'projects', data: { name: 'V12Proj' } })
    const asset = await payload.create({
      collection: 'assets',
      data: { project: proj.id, name: 'V12Prop', assetType: 'prop', status: 'in-progress' },
    })
    const version = await mkVersion(payload, asset.id, [], { reviewStatus: 'pending' })
    const blockerTask = await payload.create({
      collection: 'tasks',
      data: { project: proj.id, title: 'Existing v1.2 blocker', status: 'todo', priority: 'medium' },
    })
    const note = await payload.create({
      collection: 'notes',
      data: {
        target: { relationTo: 'versions', value: version.id },
        body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Pre-upgrade note' }] }] },
      } as never,
    })

    // Revert the SQLite schema back to v1.2.0 state (no v1.3 tables, columns, or migration row).
    const stmts = [
      'DROP INDEX IF EXISTS `payload_locked_documents_rels_playlists_id_idx`;',
      'DROP INDEX IF EXISTS `playlists_project_idx`;',
      'DROP INDEX IF EXISTS `playlists_created_by_idx`;',
      'DROP INDEX IF EXISTS `playlists_updated_at_idx`;',
      'DROP INDEX IF EXISTS `playlists_created_at_idx`;',
      'DROP TABLE IF EXISTS `playlists`;',
      'DROP INDEX IF EXISTS `versions_step_idx`;',
      'ALTER TABLE `versions` DROP COLUMN `step`;',
      'DROP INDEX IF EXISTS `tasks_step_idx`;',
      'ALTER TABLE `tasks` DROP COLUMN `step`;',
      'ALTER TABLE `notes` DROP COLUMN `annotation`;',
      `CREATE TABLE \`__v12_tasks_rels\` (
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
      );`,
      'INSERT INTO `__v12_tasks_rels` (`id`,`order`,`parent_id`,`path`,`profiles_id`,`task_labels_id`,`files_id`) SELECT `id`,`order`,`parent_id`,`path`,`profiles_id`,`task_labels_id`,`files_id` FROM `tasks_rels`;',
      'DROP TABLE `tasks_rels`;',
      'ALTER TABLE `__v12_tasks_rels` RENAME TO `tasks_rels`;',
      'CREATE INDEX `tasks_rels_order_idx` ON `tasks_rels` (`order`);',
      'CREATE INDEX `tasks_rels_parent_idx` ON `tasks_rels` (`parent_id`);',
      'CREATE INDEX `tasks_rels_path_idx` ON `tasks_rels` (`path`);',
      'CREATE INDEX `tasks_rels_profiles_id_idx` ON `tasks_rels` (`profiles_id`);',
      'CREATE INDEX `tasks_rels_task_labels_id_idx` ON `tasks_rels` (`task_labels_id`);',
      'CREATE INDEX `tasks_rels_files_id_idx` ON `tasks_rels` (`files_id`);',
      'CREATE INDEX `tasks_rels_profiles_path_parent_idx` ON `tasks_rels` (`profiles_id`,`path`,`parent_id`);',
      'CREATE INDEX `tasks_rels_labels_path_parent_idx` ON `tasks_rels` (`task_labels_id`,`path`,`parent_id`);',
      'CREATE INDEX `tasks_rels_files_path_parent_idx` ON `tasks_rels` (`files_id`,`path`,`parent_id`);',
      'DROP TABLE `payload_locked_documents_rels`;',
      `CREATE TABLE \`payload_locked_documents_rels\` (
        \`id\` integer PRIMARY KEY NOT NULL,
        \`order\` integer,
        \`parent_id\` integer NOT NULL,
        \`path\` text NOT NULL,
        \`users_id\` integer,
        \`projects_id\` integer,
        \`files_id\` integer REFERENCES files(id),
        \`file_events_id\` integer REFERENCES file_events(id),
        \`folder_sources_id\` integer REFERENCES folder_sources(id),
        \`assets_id\` integer REFERENCES assets(id),
        \`versions_id\` integer REFERENCES versions(id),
        \`tasks_id\` integer REFERENCES tasks(id),
        \`notes_id\` integer REFERENCES notes(id),
        \`field_definitions_id\` integer REFERENCES field_definitions(id),
        \`tags_id\` integer REFERENCES tags(id),
        \`tag_assignments_id\` integer REFERENCES tag_assignments(id),
        \`tag_overrides_id\` integer REFERENCES tag_overrides(id),
        \`file_metadata_id\` integer REFERENCES file_metadata(id),
        \`profiles_id\` integer REFERENCES profiles(id),
        \`git_repos_id\` integer REFERENCES git_repos(id),
        \`git_commits_id\` integer REFERENCES git_commits(id),
        \`version_reviews_id\` integer REFERENCES version_reviews(id),
        \`publishes_id\` integer REFERENCES publishes(id),
        \`audit_runs_id\` integer REFERENCES audit_runs(id),
        \`audit_waivers_id\` integer REFERENCES audit_waivers(id),
        \`audit_run_chunks_id\` integer REFERENCES audit_run_chunks(id),
        \`milestones_id\` integer REFERENCES milestones(id) ON DELETE cascade,
        \`task_labels_id\` integer REFERENCES task_labels(id) ON DELETE cascade,
        \`task_events_id\` integer REFERENCES task_events(id) ON DELETE cascade,
        \`task_connections_id\` integer REFERENCES task_connections(id),
        \`remote_items_id\` integer REFERENCES remote_items(id),
        \`task_links_id\` integer REFERENCES task_links(id),
        \`clip_links_id\` integer REFERENCES clip_links(id),
        \`file_references_id\` integer REFERENCES file_references(id),
        \`file_keys_id\` integer REFERENCES file_keys(id),
        \`task_link_comments_id\` integer REFERENCES task_link_comments(id)
      );`,
      "DELETE FROM `payload_migrations`;",
      "INSERT INTO `payload_migrations` (`name`, `batch`) VALUES ('20261205_220000_github_comments_history', 1);",
    ]
    for (const s of stmts) {
      await db.run(sql.raw(s))
    }

    // Booting v1.3 against v1.2.0 must migrate cleanly and preserve all existing rows.
    const first = await ensureMigrated(payload)
    expect(first.skipped).toBe(false)

    const second = await ensureMigrated(payload)
    expect(second.skipped).toBe(true)

    const keptProj = await payload.findByID({ collection: 'projects', id: proj.id })
    const keptTask = await payload.findByID({ collection: 'tasks', id: blockerTask.id })
    const keptNote = await payload.findByID({ collection: 'notes', id: note.id })
    expect(keptProj.name).toBe('V12Proj')
    expect(keptTask.title).toBe('Existing v1.2 blocker')
    expect(keptNote.id).toBe(note.id)

    // Verify v1.3 tables & columns work right after upgrading.
    const queue = await payload.create({
      collection: 'playlists',
      data: { project: proj.id, name: 'Upgraded Queue', kind: 'manual', versionIds: [version.id] } as never,
    })
    expect(queue.name).toBe('Upgraded Queue')

    const v2 = await mkVersion(payload, asset.id, [], { step: 'texture', reviewStatus: 'pending' })
    expect((v2 as { step?: string | null }).step).toBe('texture')

    const dependent = await payload.create({
      collection: 'tasks',
      data: {
        project: proj.id,
        title: 'Dependent v1.3 task',
        step: 'texture',
        status: 'todo',
        priority: 'none',
        blockedBy: [blockerTask.id],
      } as never,
    })
    expect((dependent as { step?: string | null }).step).toBe('texture')
  })

  it('upgrades a v1.0.0 schema and backfills last_version_number, body_truncated, and profile unique index', async () => {
    const txId = (await payload.db.beginTransaction())!
    const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
    const db = session.db
    try {
      await down({ db, payload, req: {} } as never)

      // Construct minimal v1.0.0 tables (lacking v1.1 / v1.2 / v1.3 tables & columns).
      const v100Statements = [
        "CREATE TABLE `payload_migrations` (`id` integer PRIMARY KEY NOT NULL, `name` text, `batch` numeric, `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        "CREATE TABLE `projects` (`id` integer PRIMARY KEY NOT NULL, `name` text NOT NULL, `description` text, `settings` text, `custom_fields` text, `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        "CREATE TABLE `profiles` (`id` integer PRIMARY KEY NOT NULL, `name` text NOT NULL, `color` text, `preferences` text DEFAULT '{}', `recent_items` text DEFAULT '[]', `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        'CREATE UNIQUE INDEX `profiles_name_idx` ON `profiles` (`name`);',
        "CREATE TABLE `assets` (`id` integer PRIMARY KEY NOT NULL, `project_id` integer NOT NULL, `name` text NOT NULL, `asset_type` text DEFAULT 'other' NOT NULL, `status` text DEFAULT 'todo' NOT NULL, `custom_fields` text, `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        "CREATE TABLE `versions` (`id` integer PRIMARY KEY NOT NULL, `asset_id` integer NOT NULL, `number` numeric, `thumbnail_id` integer, `description` text, `custom_fields` text, `review_status` text DEFAULT 'pending' NOT NULL, `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        "CREATE TABLE `milestones` (`id` integer PRIMARY KEY NOT NULL, `project_id` integer NOT NULL, `title` text NOT NULL, `title_key` text NOT NULL, `due_on` text, `state` text DEFAULT 'open' NOT NULL, `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        "CREATE TABLE `tasks` (`id` integer PRIMARY KEY NOT NULL, `project_id` integer NOT NULL, `title` text NOT NULL, `owner` text, `status` text DEFAULT 'todo' NOT NULL, `asset_id` integer, `version_id` integer, `custom_fields` text, `description` text, `description_text` text, `priority` text DEFAULT 'none' NOT NULL, `due_date` text, `milestone_id` integer, `ref` integer, `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        "CREATE VIRTUAL TABLE `tasks_fts` USING fts5(`title`, `description_text`, content = 'tasks', content_rowid = 'id', tokenize = 'trigram');",
        "CREATE TABLE `notes` (`id` integer PRIMARY KEY NOT NULL, `body` text NOT NULL, `parent_id` integer, `profile_id` integer, `deleted` integer DEFAULT false, `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        "CREATE TABLE `git_repos` (`id` integer PRIMARY KEY NOT NULL, `source_id` text NOT NULL, `root_rel_path` text, `default_branch` text, `head_oid` text, `refs_hash` text, `branches` text, `tags` text, `truncated` integer DEFAULT false, `last_scan_at` text, `github_repo` text, `origin_suggestion` text, `github_etag` text, `github_last_poll_at` text, `github_last_sha` text, `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        "CREATE TABLE `task_connections` (`id` integer PRIMARY KEY NOT NULL, `project_id` integer NOT NULL, `provider` text NOT NULL, `account_id` text NOT NULL, `account_user_id` numeric, `repos` text DEFAULT '[]', `mode` text DEFAULT 'read' NOT NULL, `poll_sec` numeric DEFAULT 300 NOT NULL, `login_map` text DEFAULT '[]', `cursor` text DEFAULT '{}', `state` text DEFAULT 'idle' NOT NULL, `last_polled_at` text, `last_error` text, `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        "CREATE TABLE `remote_items` (`id` integer PRIMARY KEY NOT NULL, `connection_id` integer NOT NULL, `remote_id` text NOT NULL, `repo` text NOT NULL, `number` numeric NOT NULL, `kind` text, `state` text, `state_reason` text, `title` text, `body_markdown` text, `labels` text, `assignees` text, `milestone` text, `url` text, `remote_updated_at` text, `missing` integer DEFAULT false, `last_seen_at` text, `body_doc` text, `updated_at` text DEFAULT 'now' NOT NULL, `created_at` text DEFAULT 'now' NOT NULL);",
        "CREATE TABLE `tasks_rels` (`id` integer PRIMARY KEY NOT NULL, `order` integer, `parent_id` integer NOT NULL, `path` text NOT NULL, `profiles_id` integer, `task_labels_id` integer, `files_id` integer);",
        "CREATE TABLE `payload_locked_documents_rels` (`id` integer PRIMARY KEY NOT NULL, `order` integer, `parent_id` integer NOT NULL, `path` text NOT NULL, `users_id` integer, `projects_id` integer, `files_id` integer, `file_events_id` integer, `folder_sources_id` integer, `assets_id` integer, `versions_id` integer, `tasks_id` integer, `notes_id` integer, `field_definitions_id` integer, `tags_id` integer, `tag_assignments_id` integer, `tag_overrides_id` integer, `file_metadata_id` integer, `profiles_id` integer, `git_repos_id` integer, `git_commits_id` integer, `version_reviews_id` integer, `publishes_id` integer, `audit_runs_id` integer, `audit_waivers_id` integer, `audit_run_chunks_id` integer, `milestones_id` integer, `task_labels_id` integer, `task_events_id` integer, `task_connections_id` integer, `remote_items_id` integer, `task_links_id` integer);",
        "INSERT INTO `profiles` (`id`, `name`) VALUES (1, 'Artist');",
        "INSERT INTO `projects` (`id`, `name`) VALUES (1, 'OldProj');",
        "INSERT INTO `assets` (`id`, `project_id`, `name`) VALUES (1, 1, 'OldSword');",
        "INSERT INTO `versions` (`id`, `asset_id`, `number`) VALUES (1, 1, 1), (2, 1, 2);",
        "INSERT INTO `task_connections` (`id`, `project_id`, `provider`, `account_id`) VALUES (1, 1, 'github', 'acct');",
        "INSERT INTO `remote_items` (`id`, `connection_id`, `remote_id`, `repo`, `number`) VALUES (1, 1, 'r1', 'o/r', 42);",
      ]
      for (const s of v100Statements) {
        await db.run(sql.raw(s))
      }

      await up({ db, payload, req: {} } as never)

      const tables = await db.all(
        sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('clip_links', 'file_references', 'file_keys', 'task_link_comments', 'playlists')`,
      )
      expect(tables.map((r) => r.name).sort()).toEqual([
        'clip_links',
        'file_keys',
        'file_references',
        'playlists',
        'task_link_comments',
      ])

      const indexes = await db.all(
        sql`SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('profiles_name_idx', 'profiles_name_in_use_idx', 'versions_step_idx', 'tasks_step_idx')`,
      )
      expect(indexes.map((r) => r.name).sort()).toEqual([
        'profiles_name_in_use_idx',
        'tasks_step_idx',
        'versions_step_idx',
      ])

      const assetRows = await db.all(sql`SELECT name, last_version_number FROM assets WHERE id = 1`)
      expect(assetRows[0]).toEqual({ name: 'OldSword', last_version_number: 2 })

      const remoteRows = await db.all(sql`SELECT remote_id, body_truncated FROM remote_items WHERE id = 1`)
      expect(remoteRows[0]).toEqual({ remote_id: 'r1', body_truncated: 1 })
    } finally {
      await payload.db.rollbackTransaction(txId)
    }
  })

  it('applies additive v1.5 perf indexes and supports idempotent down()/up() rollback', async () => {
    const db = (payload.db as unknown as { drizzle: Db }).drizzle
    const nameList = PERF_INDEX_NAMES.map((n) => `'${n}'`).join(', ')
    const initial = await db.all(
      sql.raw(`SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (${nameList}) ORDER BY name`),
    )
    expect(initial.map((r) => r.name)).toEqual([...PERF_INDEX_NAMES].sort())

    const txId = (await payload.db.beginTransaction())!
    const session = (payload.db as unknown as { sessions: Record<string, { db: Db }> }).sessions[String(txId)]
    try {
      await perfDown({ db: session.db, payload, req: {} } as never)
      const afterDown = await session.db.all(
        sql.raw(`SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (${nameList})`),
      )
      expect(afterDown).toEqual([])

      await perfUp({ db: session.db, payload, req: {} } as never)
      // Running up() a second time must be idempotent.
      await perfUp({ db: session.db, payload, req: {} } as never)
      const afterUp = await session.db.all(
        sql.raw(`SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (${nameList}) ORDER BY name`),
      )
      expect(afterUp.map((r) => r.name)).toEqual([...PERF_INDEX_NAMES].sort())
    } finally {
      await payload.db.rollbackTransaction(txId)
    }
  })
})
