import * as migration_20261124_034436_initial from './20261124_034436_initial';
import * as migration_20261124_041644_files from './20261124_041644_files';

export const migrations = [
  {
    up: migration_20261124_034436_initial.up,
    down: migration_20261124_034436_initial.down,
    name: '20261124_034436_initial',
  },
  {
    up: migration_20261124_041644_files.up,
    down: migration_20261124_041644_files.down,
    name: '20261124_041644_files'
  },
];
