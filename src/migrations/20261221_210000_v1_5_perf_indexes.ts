/**
 * Additive SQLite performance indexes for v1.5:
 * - `file_events (at, id)` for global `/history` descending cursor pagination
 * - `audit_waivers (file_id)` for per-file waiver cleanup and project ledger counts
 * - `tasks_rels (parent_id, path)` for recursive `blockedBy` CTE and relation hydration
 * - `audit_runs (project, status, finished_at)` for project audit status/stale scans
 */
import { type MigrateDownArgs, type MigrateUpArgs, sql } from '@payloadcms/db-sqlite'

export const PERF_INDEX_NAMES = [
  'file_events_at_id_idx',
  'audit_waivers_file_id_idx',
  'tasks_rels_parent_path_idx',
  'audit_runs_project_status_finished_idx',
] as const

const UP_STATEMENTS: readonly string[] = [
  'CREATE INDEX IF NOT EXISTS `file_events_at_id_idx` ON `file_events` (`at`, `id`);',
  'CREATE INDEX IF NOT EXISTS `audit_waivers_file_id_idx` ON `audit_waivers` (`file_id`);',
  'CREATE INDEX IF NOT EXISTS `tasks_rels_parent_path_idx` ON `tasks_rels` (`parent_id`, `path`);',
  'CREATE INDEX IF NOT EXISTS `audit_runs_project_status_finished_idx` ON `audit_runs` (`project`, `status`, `finished_at`);',
]

const DOWN_STATEMENTS: readonly string[] = [
  'DROP INDEX IF EXISTS `audit_runs_project_status_finished_idx`;',
  'DROP INDEX IF EXISTS `tasks_rels_parent_path_idx`;',
  'DROP INDEX IF EXISTS `audit_waivers_file_id_idx`;',
  'DROP INDEX IF EXISTS `file_events_at_id_idx`;',
]

export async function up({ db }: MigrateUpArgs): Promise<void> {
  for (const stmt of UP_STATEMENTS) {
    await db.run(sql.raw(stmt))
  }
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  for (const stmt of DOWN_STATEMENTS) {
    await db.run(sql.raw(stmt))
  }
}
