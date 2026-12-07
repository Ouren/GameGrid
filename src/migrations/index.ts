import * as migration_20261124_034436_initial from './20261124_034436_initial';
import * as migration_20261124_041644_files from './20261124_041644_files';
import * as migration_20261124_043741_model from './20261124_043741_model';
import * as migration_20261124_044919_analysis from './20261124_044919_analysis';
import * as migration_20261124_080211_git_profiles from './20261124_080211_git_profiles';
import * as migration_20261124_165753_review_publish from './20261124_165753_review_publish';
import * as migration_20261124_183927_notes_author from './20261124_183927_notes_author';
import * as migration_20261124_190419_field_definitions_order from './20261124_190419_field_definitions_order';
import * as migration_20261125_025109_file_events_history from './20261125_025109_file_events_history';
import * as migration_20261125_034514_audits from './20261125_034514_audits';
import * as migration_20261125_041706_audit_run_stale from './20261125_041706_audit_run_stale';
import * as migration_20261125_043130_files_naming_columns from './20261125_043130_files_naming_columns';
import * as migration_20261125_045222_audit_runs_status_index from './20261125_045222_audit_runs_status_index';
import * as migration_20261125_045808_audit_run_chunks from './20261125_045808_audit_run_chunks';
import * as migration_20261125_050000_source_project_backfill from './20261125_050000_source_project_backfill';
import * as migration_20261125_061441_tasks_t1 from './20261125_061441_tasks_t1';
import * as migration_20261125_062447_task_ref from './20261125_062447_task_ref';
import * as migration_20261125_070000_task_assignees_from_owner from './20261125_070000_task_assignees_from_owner';
import * as migration_20261125_080000_task_search from './20261125_080000_task_search';
import * as migration_20261126_012229_tasks_t2 from './20261126_012229_tasks_t2';
import * as migration_20261126_012300_commit_refs_ggt from './20261126_012300_commit_refs_ggt';
import * as migration_20261126_025651_task_links_item_unique from './20261126_025651_task_links_item_unique';
import * as migration_20261126_053213_task_links_error_kind from './20261126_053213_task_links_error_kind';
import * as migration_20261126_065515_remote_items_body_doc from './20261126_065515_remote_items_body_doc';
import * as migration_20261130_183439_git_scan_failure from './20261130_183439_git_scan_failure';
import * as migration_20261201_065907_git_linked_repo_key from './20261201_065907_git_linked_repo_key';
import * as migration_20261201_120000_two_way_sync from './20261201_120000_two_way_sync';
import * as migration_20261202_054737_hybrid_tasks from './20261202_054737_hybrid_tasks';
import * as migration_20261202_150000_task_steps from './20261202_150000_task_steps';
import * as migration_20261202_160000_milestone_remote from './20261202_160000_milestone_remote';
import * as migration_20261202_230000_profiles_deleted from './20261202_230000_profiles_deleted';
import * as migration_20261203_002759_clip_links from './20261203_002759_clip_links';
import * as migration_20261203_120000_file_references from './20261203_120000_file_references';
import * as migration_20261203_190710_last_version_number from './20261203_190710_last_version_number';
import * as migration_20261204_140000_perf_indexes from './20261204_140000_perf_indexes';
import * as migration_20261204_150000_tracker_seam from './20261204_150000_tracker_seam';
import * as migration_20261205_040000_project_default_tracker from './20261205_040000_project_default_tracker';
import * as migration_20261205_150000_github_depth from './20261205_150000_github_depth';
import * as migration_20261205_220000_github_comments_history from './20261205_220000_github_comments_history';
import * as migration_20261206_120000_review_queues_annotations from './20261206_120000_review_queues_annotations';
import * as migration_20261206_180000_pipeline_steps from './20261206_180000_pipeline_steps';

export const migrations = [
  {
    up: migration_20261124_034436_initial.up,
    down: migration_20261124_034436_initial.down,
    name: '20261124_034436_initial',
  },
  {
    up: migration_20261124_041644_files.up,
    down: migration_20261124_041644_files.down,
    name: '20261124_041644_files',
  },
  {
    up: migration_20261124_043741_model.up,
    down: migration_20261124_043741_model.down,
    name: '20261124_043741_model',
  },
  {
    up: migration_20261124_044919_analysis.up,
    down: migration_20261124_044919_analysis.down,
    name: '20261124_044919_analysis',
  },
  {
    up: migration_20261124_080211_git_profiles.up,
    down: migration_20261124_080211_git_profiles.down,
    name: '20261124_080211_git_profiles',
  },
  {
    up: migration_20261124_165753_review_publish.up,
    down: migration_20261124_165753_review_publish.down,
    name: '20261124_165753_review_publish',
  },
  {
    up: migration_20261124_183927_notes_author.up,
    down: migration_20261124_183927_notes_author.down,
    name: '20261124_183927_notes_author',
  },
  {
    up: migration_20261124_190419_field_definitions_order.up,
    down: migration_20261124_190419_field_definitions_order.down,
    name: '20261124_190419_field_definitions_order',
  },
  {
    up: migration_20261125_025109_file_events_history.up,
    down: migration_20261125_025109_file_events_history.down,
    name: '20261125_025109_file_events_history',
  },
  {
    up: migration_20261125_034514_audits.up,
    down: migration_20261125_034514_audits.down,
    name: '20261125_034514_audits',
  },
  {
    up: migration_20261125_041706_audit_run_stale.up,
    down: migration_20261125_041706_audit_run_stale.down,
    name: '20261125_041706_audit_run_stale',
  },
  {
    up: migration_20261125_043130_files_naming_columns.up,
    down: migration_20261125_043130_files_naming_columns.down,
    name: '20261125_043130_files_naming_columns',
  },
  {
    up: migration_20261125_045222_audit_runs_status_index.up,
    down: migration_20261125_045222_audit_runs_status_index.down,
    name: '20261125_045222_audit_runs_status_index',
  },
  {
    up: migration_20261125_045808_audit_run_chunks.up,
    down: migration_20261125_045808_audit_run_chunks.down,
    name: '20261125_045808_audit_run_chunks',
  },
  {
    up: migration_20261125_050000_source_project_backfill.up,
    down: migration_20261125_050000_source_project_backfill.down,
    name: '20261125_050000_source_project_backfill',
  },
  {
    up: migration_20261125_061441_tasks_t1.up,
    down: migration_20261125_061441_tasks_t1.down,
    name: '20261125_061441_tasks_t1',
  },
  {
    up: migration_20261125_062447_task_ref.up,
    down: migration_20261125_062447_task_ref.down,
    name: '20261125_062447_task_ref',
  },
  {
    up: migration_20261125_070000_task_assignees_from_owner.up,
    down: migration_20261125_070000_task_assignees_from_owner.down,
    name: '20261125_070000_task_assignees_from_owner',
  },
  {
    up: migration_20261125_080000_task_search.up,
    down: migration_20261125_080000_task_search.down,
    name: '20261125_080000_task_search',
  },
  {
    up: migration_20261126_012229_tasks_t2.up,
    down: migration_20261126_012229_tasks_t2.down,
    name: '20261126_012229_tasks_t2',
  },
  {
    up: migration_20261126_012300_commit_refs_ggt.up,
    down: migration_20261126_012300_commit_refs_ggt.down,
    name: '20261126_012300_commit_refs_ggt',
  },
  {
    up: migration_20261126_025651_task_links_item_unique.up,
    down: migration_20261126_025651_task_links_item_unique.down,
    name: '20261126_025651_task_links_item_unique',
  },
  {
    up: migration_20261126_053213_task_links_error_kind.up,
    down: migration_20261126_053213_task_links_error_kind.down,
    name: '20261126_053213_task_links_error_kind',
  },
  {
    up: migration_20261126_065515_remote_items_body_doc.up,
    down: migration_20261126_065515_remote_items_body_doc.down,
    name: '20261126_065515_remote_items_body_doc',
  },
  {
    up: migration_20261130_183439_git_scan_failure.up,
    down: migration_20261130_183439_git_scan_failure.down,
    name: '20261130_183439_git_scan_failure',
  },
  {
    up: migration_20261201_065907_git_linked_repo_key.up,
    down: migration_20261201_065907_git_linked_repo_key.down,
    name: '20261201_065907_git_linked_repo_key',
  },
  {
    up: migration_20261201_120000_two_way_sync.up,
    down: migration_20261201_120000_two_way_sync.down,
    name: '20261201_120000_two_way_sync',
  },
  {
    up: migration_20261202_054737_hybrid_tasks.up,
    down: migration_20261202_054737_hybrid_tasks.down,
    name: '20261202_054737_hybrid_tasks',
  },
  {
    up: migration_20261202_150000_task_steps.up,
    down: migration_20261202_150000_task_steps.down,
    name: '20261202_150000_task_steps',
  },
  {
    up: migration_20261202_160000_milestone_remote.up,
    down: migration_20261202_160000_milestone_remote.down,
    name: '20261202_160000_milestone_remote',
  },
  {
    up: migration_20261202_230000_profiles_deleted.up,
    down: migration_20261202_230000_profiles_deleted.down,
    name: '20261202_230000_profiles_deleted',
  },
  {
    up: migration_20261203_002759_clip_links.up,
    down: migration_20261203_002759_clip_links.down,
    name: '20261203_002759_clip_links',
  },
  {
    up: migration_20261203_120000_file_references.up,
    down: migration_20261203_120000_file_references.down,
    name: '20261203_120000_file_references',
  },
  {
    up: migration_20261203_190710_last_version_number.up,
    down: migration_20261203_190710_last_version_number.down,
    name: '20261203_190710_last_version_number'
  },
  {
    up: migration_20261204_140000_perf_indexes.up,
    down: migration_20261204_140000_perf_indexes.down,
    name: '20261204_140000_perf_indexes'
  },
  {
    up: migration_20261204_150000_tracker_seam.up,
    down: migration_20261204_150000_tracker_seam.down,
    name: '20261204_150000_tracker_seam'
  },
  {
    up: migration_20261205_040000_project_default_tracker.up,
    down: migration_20261205_040000_project_default_tracker.down,
    name: '20261205_040000_project_default_tracker'
  },
  {
    up: migration_20261205_150000_github_depth.up,
    down: migration_20261205_150000_github_depth.down,
    name: '20261205_150000_github_depth'
  },
  {
    up: migration_20261205_220000_github_comments_history.up,
    down: migration_20261205_220000_github_comments_history.down,
    name: '20261205_220000_github_comments_history'
  },
  {
    up: migration_20261206_120000_review_queues_annotations.up,
    down: migration_20261206_120000_review_queues_annotations.down,
    name: '20261206_120000_review_queues_annotations'
  },
  {
    up: migration_20261206_180000_pipeline_steps.up,
    down: migration_20261206_180000_pipeline_steps.down,
    name: '20261206_180000_pipeline_steps'
  },
];
