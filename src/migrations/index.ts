import * as migration_20261206_200000_v1_3_baseline from './20261206_200000_v1_3_baseline'
import * as migration_20261221_210000_v1_5_perf_indexes from './20261221_210000_v1_5_perf_indexes'

export const migrations = [
  {
    up: migration_20261206_200000_v1_3_baseline.up,
    down: migration_20261206_200000_v1_3_baseline.down,
    name: '20261206_200000_v1_3_baseline',
  },
  {
    up: migration_20261221_210000_v1_5_perf_indexes.up,
    down: migration_20261221_210000_v1_5_perf_indexes.down,
    name: '20261221_210000_v1_5_perf_indexes',
  },
]
