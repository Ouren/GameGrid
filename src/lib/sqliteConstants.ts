/**
 * Shared SQLite busy_timeout constant (ms). Kept free of Payload/database imports so server boot
 * prewarm and instrumentation can spawn the writer thread before loading Payload.
 */
export const SQLITE_BUSY_TIMEOUT_MS = 5000
