import * as migration_20261124_034436_initial from './20261124_034436_initial';
import * as migration_20261124_041644_files from './20261124_041644_files';
import * as migration_20261124_043741_model from './20261124_043741_model';
import * as migration_20261124_044919_analysis from './20261124_044919_analysis';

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
    name: '20261124_044919_analysis'
  },
];
