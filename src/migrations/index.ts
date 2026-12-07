import * as migration_20261206_200000_v1_3_baseline from './20261206_200000_v1_3_baseline'

export const migrations = [
  {
    up: migration_20261206_200000_v1_3_baseline.up,
    down: migration_20261206_200000_v1_3_baseline.down,
    name: '20261206_200000_v1_3_baseline',
  },
]
