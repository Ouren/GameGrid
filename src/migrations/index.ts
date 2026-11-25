import * as migration_20261124_034436_initial from './20261124_034436_initial';
import * as migration_20261124_041644_files from './20261124_041644_files';
import * as migration_20261124_043741_model from './20261124_043741_model';
import * as migration_20261124_044919_analysis from './20261124_044919_analysis';
import * as migration_20261124_080211_git_profiles from './20261124_080211_git_profiles';
import * as migration_20261124_165753_review_publish from './20261124_165753_review_publish';
import * as migration_20261124_183927_notes_author from './20261124_183927_notes_author';
import * as migration_20261124_190419_field_definitions_order from './20261124_190419_field_definitions_order';
import * as migration_20261125_025109_file_events_history from './20261125_025109_file_events_history';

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
    name: '20261125_025109_file_events_history'
  },
];
