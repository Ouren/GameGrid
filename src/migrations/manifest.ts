/**
 * Ordered migration names expected by the current database schema. Kept as plain strings so warm
 * launches can verify `payload_migrations` without loading all migration modules into memory.
 */
export const EXPECTED_MIGRATIONS: readonly string[] = [
  '20261206_200000_v1_3_baseline',
  '20261221_210000_v1_5_perf_indexes',
]
